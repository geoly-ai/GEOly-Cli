/**
 * OAuth for the GEOly MCP endpoint — the "lazy auth" engine.
 *
 * Discovery-driven OAuth with an optional GEOly registration check:
 *   1. Unauthenticated probe of the MCP endpoint → 401 with an RFC 9728
 *      WWW-Authenticate challenge pointing at the protected-resource metadata.
 *   2. PRM → authorization server metadata (authorize/token/registration).
 *   3. Reuse the registration for this origin unless it is missing on the server
 *      or the requested redirect was never registered.
 *   4. Authorization-code + PKCE (S256) with a 127.0.0.1 loopback listener;
 *      the browser opens automatically and the URL is also printed to stderr.
 *
 * Concurrency: agents run commands in parallel. A file lock ensures only the
 * first process runs the browser flow; the others wait for credentials.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import {
  CredentialsFile,
  LOCK_PATH,
  PendingAuthFile,
  StoredClient,
  StoredTokens,
  credentialsPath,
  ensureDir,
  pendingAuthPath,
  readJson,
  removeFile,
  writeJson,
} from './config.js';
import { Ctx, autoAuthAllowed } from './context.js';
import { GeolyError } from './errors.js';
import { warn } from './output.js';
import { VERSION } from './version.js';

/** Fixed loopback ports registered as redirect URIs (contract §3). */
const LOOPBACK_PORTS = [8760, 8761, 8762, 8763, 8764, 8765, 8766, 8767, 8768, 8769];
/** Hosted landing page that shows the code for the paste-back flow (served by the app itself). */
const REMOTE_REDIRECT_PATH = '/api/mcp/cli/code';
const AUTH_TIMEOUT_MS = 180_000;
/** A started-but-unfinished remote sign-in is only worth completing for this long. */
const PENDING_AUTH_TTL_MS = 10 * 60_000;
const LOCK_STALE_MS = 190_000;
const TOKEN_SKEW_MS = 60_000;

interface AsMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
}

// ---- Credentials access ---------------------------------------------------

function endpointOrigin(ctx: Ctx): string {
  return new URL(ctx.endpoint).origin;
}

/** Load credentials for this profile if they match the current endpoint origin. */
export function loadCredentials(ctx: Ctx): CredentialsFile | undefined {
  const creds = readJson<CredentialsFile>(credentialsPath(ctx.profile));
  if (!creds || creds.origin !== endpointOrigin(ctx)) return undefined;
  return creds;
}

function saveCredentials(ctx: Ctx, creds: CredentialsFile): void {
  writeJson(credentialsPath(ctx.profile), creds);
}

export function clearCredentials(ctx: Ctx): void {
  removeFile(credentialsPath(ctx.profile));
  // A parked remote sign-in belongs to the client registration that just went away with the
  // credentials file; keeping it would send the user through a login whose code can't be
  // exchanged (review #8).
  removeFile(pendingAuthPath(ctx.profile));
}

function tokenFresh(tokens: StoredTokens | undefined): tokens is StoredTokens {
  return !!tokens && tokens.expiresAt - TOKEN_SKEW_MS > Date.now();
}

// ---- Public entry points --------------------------------------------------

/**
 * Return a bearer token, running the lazy-auth browser flow if needed.
 * After a 401, a concurrent login may have saved a replacement. Never retry the rejected token.
 */
export async function ensureAccessToken(ctx: Ctx, rejectedToken?: string): Promise<string> {
  if (ctx.staticToken) return ctx.staticToken;

  const peek = (): string | undefined => {
    const tokens = loadCredentials(ctx)?.tokens;
    if (tokenFresh(tokens) && tokens.accessToken !== rejectedToken) return tokens.accessToken;
  };
  const cached = peek();
  if (cached) return cached;

  if (!autoAuthAllowed(ctx)) {
    throw new GeolyError('auth_expired', 'No valid credentials and automatic authorization is disabled', {
      hint: 'Run `geoly auth login` once (add --remote on machines without a browser). GEOLY_TOKEN is also accepted.',
      next: 'geoly auth login',
    });
  }

  // No browser on this machine: the loopback flow cannot complete here. Start the remote
  // flow (prints the URL, parks the PKCE state) and stop with the exact command that
  // finishes it — an agent relays the URL to the user and runs `--code` afterwards.
  if (shouldUseRemoteFlow(ctx)) {
    const started = await startRemoteLoginOnce(ctx);
    throw new GeolyError('auth_expired', 'Sign-in required: open the URL above in any browser, then paste the code back.', {
      hint: 'This machine has no local browser, so the sign-in completes in two steps.',
      next: `geoly auth login --code <code>  # code is shown at ${started.redirectUri} after sign-in`,
    });
  }

  return withAuthLock(LOCK_PATH, async () => {
    // Another process may have finished the flow while we waited for the lock.
    const existing = peek();
    if (existing) return existing;
    const tokens = await runAuthorizationFlow(ctx);
    return tokens.accessToken;
  }, peek);
}

/** Explicit login used by `geoly auth login`. A concurrent peer's fresh login counts. */
export async function login(ctx: Ctx): Promise<StoredTokens> {
  const peek = (): StoredTokens | undefined => {
    const creds = loadCredentials(ctx);
    return tokenFresh(creds?.tokens) ? creds!.tokens : undefined;
  };
  return withAuthLock(LOCK_PATH, () => runAuthorizationFlow(ctx), peek);
}

/**
 * Should sign-in avoid the loopback listener? True when there is plainly no browser on this
 * machine: an SSH session, a Linux box without a display, or CI. Explicit `--remote` wins;
 * `--no-browser` keeps the old meaning (print the URL, still listen on loopback — for WSL and
 * friends where the browser lives on the same host).
 */
export function shouldUseRemoteFlow(ctx: Ctx): boolean {
  if (ctx.remote) return true;
  if (ctx.noBrowser) return false;
  const env = process.env;
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return true;
  if (env.CI && env.CI !== 'false' && env.CI !== '0') return true;
  if (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return true;
  return false;
}

export interface RemoteLoginStart {
  authorizeUrl: string;
  redirectUri: string;
}

/**
 * Step 1 of the paste-code flow: register the hosted redirect if the stored client lacks it,
 * build the authorization URL with fresh PKCE, park the verifier in the pending file, and
 * print the URL. Nothing waits — step 2 is `completeRemoteLogin`.
 */
export async function startRemoteLogin(ctx: Ctx): Promise<RemoteLoginStart> {
  // A browser flow may be waiting for a callback. It must not block a switch to paste-code.
  return withAuthLock(pendingAuthPath(ctx.profile) + '.lock', () => prepareRemoteLogin(ctx), () => undefined);
}

async function prepareRemoteLogin(ctx: Ctx): Promise<RemoteLoginStart> {
  // A sign-in started minutes ago by another command is still perfectly good: show its URL
  // again rather than registering a fresh client and orphaning the first pending state.
  const existing = readJson<PendingAuthFile>(pendingAuthPath(ctx.profile));
  const redirectUri = `${endpointOrigin(ctx)}${REMOTE_REDIRECT_PATH}`;
  const cached = await reusableClient(ctx, redirectUri);
  if (
    existing &&
    existing.origin === endpointOrigin(ctx) &&
    existing.expiresAt > Date.now() &&
    existing.authorizeUrl &&
    cached &&
    existing.clientId === cached.clientId // a pending for a client we no longer hold can't be completed
  ) {
    printRemoteInstructions(existing.authorizeUrl);
    return { authorizeUrl: existing.authorizeUrl, redirectUri: existing.redirectUri };
  }
  const meta = await discover(ctx);
  const client = cached ?? (await registerClient(ctx, meta, redirectUri));

  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));

  const authorizeUrl = new URL(meta.authorization_endpoint);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', client.clientId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('scope', 'openid profile');
  authorizeUrl.searchParams.set('state', state);
  authorizeUrl.searchParams.set('code_challenge', challenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('resource', ctx.endpoint);

  const pending: PendingAuthFile = {
    origin: endpointOrigin(ctx),
    clientId: client.clientId,
    redirectUri,
    state,
    verifier,
    tokenEndpoint: meta.token_endpoint,
    authorizeUrl: authorizeUrl.toString(),
    expiresAt: Date.now() + PENDING_AUTH_TTL_MS,
  };
  writeJson(pendingAuthPath(ctx.profile), pending);
  printRemoteInstructions(pending.authorizeUrl);
  return { authorizeUrl: pending.authorizeUrl, redirectUri };
}

function printRemoteInstructions(url: string): void {
  warn('geoly: open this URL in any browser and sign in:');
  warn(`  ${url}`);
  warn('geoly: then run:  geoly auth login --code <code shown on the page>');
}

/**
 * Commands fire requests in parallel (whoami = initialize + tools/list); every one of them
 * would otherwise start its own remote sign-in and register its own client. One start per
 * process, shared by all callers.
 */
let remoteStartInFlight: Promise<RemoteLoginStart> | undefined;
async function startRemoteLoginOnce(ctx: Ctx): Promise<RemoteLoginStart> {
  if (!remoteStartInFlight) {
    remoteStartInFlight = startRemoteLogin(ctx).finally(() => {
      remoteStartInFlight = undefined;
    });
  }
  return remoteStartInFlight;
}

/** Step 2 of the paste-code flow: exchange the pasted code with the parked PKCE verifier. */
export async function completeRemoteLogin(ctx: Ctx, code: string): Promise<StoredTokens> {
  const file = pendingAuthPath(ctx.profile);
  const pending = readJson<PendingAuthFile>(file);
  if (!pending || pending.origin !== endpointOrigin(ctx)) {
    throw new GeolyError('usage_error', 'No remote sign-in is pending for this profile', {
      hint: 'Start one with `geoly auth login --remote`, then paste the code it leads to.',
      next: 'geoly auth login --remote',
    });
  }
  if (pending.expiresAt < Date.now()) {
    removeFile(file);
    throw new GeolyError('auth_expired', 'The pending sign-in expired — start again', {
      next: 'geoly auth login --remote',
    });
  }
  const client = loadCredentials(ctx)?.client;
  if (!client || client.clientId !== pending.clientId) {
    removeFile(file);
    throw new GeolyError('auth_expired', 'The client registration changed since the sign-in started — start again', {
      next: 'geoly auth login --remote',
    });
  }
  const meta: AsMetadata = { authorization_endpoint: '', token_endpoint: pending.tokenEndpoint };
  assertTrustedAuthUrl(meta.token_endpoint, ctx, 'token endpoint');
  const tokens = await exchangeCode(ctx, meta, client, code.trim(), pending.verifier, pending.redirectUri);
  const creds: CredentialsFile = { origin: endpointOrigin(ctx), client, tokens };
  saveCredentials(ctx, creds);
  removeFile(file);
  warn('geoly: authorized ✓');
  return tokens;
}

// ---- Lock -----------------------------------------------------------------

/**
 * Cross-process lock around the browser flow. If another fresh process holds
 * the lock we poll (via `peek`) for its result instead of opening a second
 * browser window; if the holder dies we take over.
 */
async function withAuthLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  peek: () => T | undefined,
): Promise<T> {
  ensureDir();
  let acquired = tryAcquireLock(lockPath);
  if (!acquired) {
    warn('geoly: another command is completing authorization — waiting for it…');
    const deadline = Date.now() + AUTH_TIMEOUT_MS;
    while (Date.now() < deadline && !acquired) {
      await sleep(1000);
      const peeked = peek();
      if (peeked !== undefined) return peeked;
      acquired = tryAcquireLock(lockPath); // holder died or finished without tokens — take over
    }
    if (!acquired) {
      throw new GeolyError('auth_expired', 'Timed out waiting for another process to finish authorization');
    }
  }
  // Ctrl+C during the browser wait must not leave a stale lock behind
  // (otherwise an immediate retry waits for the 190s stale takeover).
  const onSignal = (): void => {
    removeFile(lockPath);
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    removeFile(lockPath);
  }
}

function tryAcquireLock(lockPath: string): boolean {
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
    return true;
  } catch {
    const held = readJson<{ at?: number }>(lockPath);
    if (!held?.at || Date.now() - held.at > LOCK_STALE_MS) {
      removeFile(lockPath); // stale lock from a dead process
      try {
        fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

// ---- The flow itself ------------------------------------------------------

/** Full authorization-code + PKCE flow. Returns and persists fresh tokens. */
async function runAuthorizationFlow(ctx: Ctx): Promise<StoredTokens> {
  const meta = await discover(ctx);
  const client = (await reusableClient(ctx)) ?? (await registerClient(ctx, meta));

  const verifier = base64url(crypto.randomBytes(32));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));

  const { server, port, waitForCode } = await startLoopback(client.redirectUris, state);
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  const authorizeUrl = new URL(meta.authorization_endpoint);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', client.clientId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('scope', 'openid profile');
  authorizeUrl.searchParams.set('state', state);
  authorizeUrl.searchParams.set('code_challenge', challenge);
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  authorizeUrl.searchParams.set('resource', ctx.endpoint);

  warn(`geoly: authorize in your browser (waiting up to ${AUTH_TIMEOUT_MS / 1000}s):`);
  warn(`  ${authorizeUrl.toString()}`);
  if (!ctx.noBrowser) openBrowser(authorizeUrl.toString());

  let code: string;
  try {
    code = (await waitForCode(AUTH_TIMEOUT_MS)).code;
  } finally {
    server.close();
  }

  const tokens = await exchangeCode(ctx, meta, client, code, verifier, redirectUri);
  const creds: CredentialsFile = { origin: endpointOrigin(ctx), client, tokens };
  saveCredentials(ctx, creds);
  warn('geoly: authorized ✓');
  return tokens;
}

/**
 * Defense in depth for the discovery chain: every URL we learned from
 * headers/metadata must be https on the endpoint's own origin or *.geoly.ai
 * (plain http only for localhost dev endpoints). Otherwise a compromised
 * response could redirect the browser/token exchange to an attacker host.
 */
function assertTrustedAuthUrl(url: string | undefined, ctx: Ctx, what: string): string {
  if (!url) throw new GeolyError('upstream_unavailable', `OAuth discovery returned no ${what}`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new GeolyError('upstream_unavailable', `OAuth discovery returned an invalid ${what}: ${url}`);
  }
  const endpoint = new URL(ctx.endpoint);
  const localDev = ['localhost', '127.0.0.1', '::1'].includes(endpoint.hostname);
  const sameOrigin = u.origin === endpoint.origin;
  const geolyHost = u.protocol === 'https:' && (u.hostname === 'geoly.ai' || u.hostname.endsWith('.geoly.ai'));
  const httpsOk = u.protocol === 'https:' || (localDev && sameOrigin);
  if (!httpsOk || !(sameOrigin || geolyHost)) {
    throw new GeolyError('upstream_unavailable', `Refusing untrusted ${what}: ${u.origin}`, {
      hint: 'OAuth endpoints must be https on the GEOly origin.',
    });
  }
  return url;
}

/** RFC 9728 → RFC 8414 discovery starting from the MCP endpoint itself. */
async function discover(ctx: Ctx): Promise<AsMetadata> {
  const origin = endpointOrigin(ctx);
  // Probe the endpoint to pick up the resource_metadata challenge; fall back
  // to the conventional root path if the header is missing.
  let prmUrl = `${origin}/.well-known/oauth-protected-resource`;
  try {
    const probe = await fetch(ctx.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }),
      signal: AbortSignal.timeout(10_000),
    });
    const challenge = probe.headers.get('www-authenticate') ?? '';
    const m = challenge.match(/resource_metadata="([^"]+)"/);
    if (m?.[1]) prmUrl = assertTrustedAuthUrl(m[1], ctx, 'resource metadata URL');
    // Drain the probe body; we only wanted the headers.
    await probe.arrayBuffer().catch(() => undefined);
  } catch (err) {
    if (err instanceof GeolyError) throw err;
    /* endpoint unreachable — surfaced below when metadata fetch fails */
  }

  const prm = await fetchJson<{ authorization_servers?: string[] }>(prmUrl);
  const asBase = assertTrustedAuthUrl(prm?.authorization_servers?.[0] ?? origin, ctx, 'authorization server').replace(/\/$/, '');
  const asMeta =
    (await fetchJson<AsMetadata>(`${asBase}/.well-known/oauth-authorization-server`)) ??
    (await fetchJson<AsMetadata>(`${origin}/.well-known/oauth-authorization-server`));
  if (!asMeta?.authorization_endpoint || !asMeta.token_endpoint) {
    throw new GeolyError('upstream_unavailable', 'Could not discover the OAuth authorization server', {
      hint: `Checked ${prmUrl} — is ${origin} reachable?`,
    });
  }
  // Every endpoint we will send the browser / auth code to must be trusted.
  assertTrustedAuthUrl(asMeta.authorization_endpoint, ctx, 'authorization endpoint');
  assertTrustedAuthUrl(asMeta.token_endpoint, ctx, 'token endpoint');
  if (asMeta.registration_endpoint) assertTrustedAuthUrl(asMeta.registration_endpoint, ctx, 'registration endpoint');
  return asMeta;
}

/**
 * Registration is cached before the browser opens. If consent never completed, the
 * server may have removed it. An invalid_client page cannot notify the waiting CLI.
 * Only a definitive negative lookup warrants spending a registration attempt.
 */
async function reusableClient(ctx: Ctx, extraRedirectUri?: string): Promise<StoredClient | undefined> {
  const client = loadCredentials(ctx)?.client;
  if (!client?.clientId || (extraRedirectUri && !client.redirectUris.includes(extraRedirectUri))) return;
  try {
    const res = await fetch(`${endpointOrigin(ctx)}/api/auth/mcp/cli-registration`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: client.clientId }),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const result = (await res.json()) as { registered?: boolean };
      if (result?.registered === false) return;
    } else {
      await res.body?.cancel();
    }
  } catch {
    // Older servers and transient failures keep the original authorization flow.
  }
  return client;
}

async function registerClient(ctx: Ctx, meta: AsMetadata, extraRedirectUri?: string): Promise<StoredClient> {
  if (!meta.registration_endpoint) {
    throw new GeolyError('upstream_unavailable', 'Authorization server does not support dynamic client registration');
  }
  const redirectUris = LOOPBACK_PORTS.map((p) => `http://127.0.0.1:${p}/callback`);
  if (extraRedirectUri) redirectUris.push(extraRedirectUri);
  const res = await fetch(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'GEOly CLI',
      client_uri: 'https://www.geoly.ai',
      software_id: 'geoly-cli',
      software_version: VERSION,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429) {
    throw new GeolyError('rate_limited', 'Client registration is rate limited — try again in a minute', {
      status: 429,
      retryAfter: parseRetryAfter(res.headers.get('retry-after')) ?? 60,
    });
  }
  if (!res.ok) {
    throw new GeolyError('upstream_unavailable', `Client registration failed (HTTP ${res.status})`, {
      status: res.status,
    });
  }
  const body = (await res.json()) as { client_id?: string; client_secret?: string };
  if (!body.client_id) {
    throw new GeolyError('upstream_unavailable', 'Client registration returned no client_id');
  }
  const client: StoredClient = { clientId: body.client_id, redirectUris };
  if (body.client_secret) client.clientSecret = body.client_secret;
  const creds: CredentialsFile = { origin: endpointOrigin(ctx), ...loadCredentials(ctx), client };
  saveCredentials(ctx, creds);
  return client;
}

/** Exchange the authorization code for tokens and normalize the shape. */
async function exchangeCode(
  ctx: Ctx,
  meta: AsMetadata,
  client: StoredClient,
  code: string,
  verifier: string,
  redirectUri: string,
): Promise<StoredTokens> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    code_verifier: verifier,
    resource: ctx.endpoint,
  });
  if (client.clientSecret) form.set('client_secret', client.clientSecret);
  const res = await fetch(meta.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !body.access_token) {
    const detail = body.error_description ?? body.error ?? `HTTP ${res.status}`;
    throw new GeolyError('auth_expired', `Token exchange failed: ${detail}`, { status: res.status });
  }
  const expiresInMs = (body.expires_in ?? 14 * 24 * 3600) * 1000;
  return {
    accessToken: body.access_token,
    tokenType: body.token_type ?? 'Bearer',
    scope: body.scope,
    expiresAt: Date.now() + expiresInMs,
  };
}

// ---- Loopback listener ----------------------------------------------------

interface LoopbackHandle {
  server: http.Server;
  port: number;
  waitForCode: (timeoutMs: number) => Promise<{ code: string }>;
}

/**
 * Bind the first free port from the registered set and wait for /callback.
 * Requests whose state does not match are ignored (400) and we keep waiting —
 * a local process spamming the well-known port must not be able to abort the
 * real authorization (it cannot forge the state, so it cannot inject a code).
 */
async function startLoopback(registered: string[], expectedState: string): Promise<LoopbackHandle> {
  const ports = registered
    .map((u) => Number(new URL(u).port))
    .filter((p) => Number.isFinite(p) && p > 0);
  let resolveCode: (v: { code: string }) => void;
  let rejectCode: (e: Error) => void;
  const codePromise = new Promise<{ code: string }>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const err = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state') ?? '';
    if (state !== expectedState) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('state mismatch — ignored');
      return; // keep listening for the genuine callback
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<html><body style="font-family:system-ui;text-align:center;padding-top:4rem">` +
        `<h2>${err ? 'Authorization failed' : 'GEOly CLI authorized'}</h2>` +
        `<p>You can close this window and return to your terminal.</p></body></html>`,
    );
    if (err) rejectCode(new GeolyError('auth_expired', `Authorization was denied: ${err}`));
    else if (code) resolveCode({ code });
  });

  const port = await bindFirstFree(server, ports);
  return {
    server,
    port,
    waitForCode: (timeoutMs) => {
      const timer = setTimeout(() => {
        rejectCode(new GeolyError('auth_expired', 'Timed out waiting for browser authorization', {
          hint: 'Re-run the command, or use --no-browser and open the printed URL manually.',
        }));
      }, timeoutMs);
      return codePromise.finally(() => clearTimeout(timer));
    },
  };
}

/** Try each registered port in order; exact redirect_uri match is required server-side. */
function bindFirstFree(server: http.Server, ports: number[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (i: number): void => {
      if (i >= ports.length) {
        reject(
          new GeolyError('auth_expired', 'All registered callback ports are busy', {
            hint: `Free one of ports ${ports.join(', ')} and retry.`,
          }),
        );
        return;
      }
      const onError = (err: NodeJS.ErrnoException): void => {
        server.removeListener('error', onError);
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') tryPort(i + 1);
        else reject(err);
      };
      server.once('error', onError);
      server.listen(ports[i], '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolve((server.address() as AddressInfo).port);
      });
    };
    tryPort(0);
  });
}

// ---- Small helpers ----------------------------------------------------------

/** Open the system browser, best-effort; the URL is always printed as fallback. */
function openBrowser(url: string): void {
  // Never hand a non-web scheme to the OS opener (file:, javascript:, custom
  // handlers) — the URL is derived from server metadata, keep the blast radius.
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (process.platform === 'win32') {
      // rundll32 opens the default browser without a cmd.exe hop, so cmd
      // metacharacter escaping is not a concern at all.
      spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* fallback: user opens the printed URL */
  }
}

async function fetchJson<T>(url: string): Promise<T | undefined> {
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return undefined;
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return undefined;
}

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
