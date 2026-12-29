// node --import tsx scripts/verify-oauth-registration.mts
// Run the real CLI with an isolated home and a local OAuth server. No browser or account needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const home = mkdtempSync(join(tmpdir(), 'geoly-auth-test-'));
let lookup: boolean | number | string = true;
let registrations = 0;
let checks = 0;
let rateLimited = false;
let challenge = '';
let id = '';
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const json = (data: unknown, status = 200) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  switch (req.url) {
    case '/api/mcp/v1':
      return json({}, 401);
    case '/.well-known/oauth-protected-resource':
      return json({ authorization_servers: [origin] });
    case '/.well-known/oauth-authorization-server':
      return json({
        authorization_endpoint: origin + '/authorize',
        registration_endpoint: origin + '/register',
        token_endpoint: origin + '/token',
      });
    case '/api/auth/mcp/cli-registration':
      checks++;
      assert.equal(req.method, 'POST');
      assert.deepEqual(JSON.parse(body), { client_id: id });
      if (typeof lookup === 'number') return json({ registered: false }, lookup);
      return json({ registered: lookup });
    case '/register':
      if (rateLimited) return json({}, 429);
      id = String.fromCharCode(65 + registrations++).repeat(32);
      return json({ client_id: id });
    case '/token': {
      const form = new URLSearchParams(body);
      assert.equal(form.get('client_id'), id);
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), challenge);
      return json({ access_token: 'local-fixture', expires_in: 3600 });
    }
    default:
      return json({}, 404);
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const addr = server.address();
assert(addr && typeof addr === 'object');
const origin = 'http://127.0.0.1:' + addr.port;

async function run(args: string[], expectedExit = 0) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/bin.ts', ...(args[0] === 'whoami' ? [] : ['auth']), ...args], {
    env: {
      ...process.env, CI: 'false', SSH_CONNECTION: 'local-fixture', GEOLY_NO_AUTO_AUTH: '', HOME: home, USERPROFILE: home, GEOLY_TOKEN: '', GEOLY_NO_AUTO_UPDATE: '1',
      GEOLY_MCP_ENDPOINT: origin + '/api/mcp/v1',
    },
    timeout: 15_000,
  });
  let out = '';
  let err = '';
  let callback: Promise<Response> | undefined;
  child.stdout.on('data', (data) => { out += data; });
  child.stderr.on('data', (data) => {
    err += data;
    const link = err.split('\n').find(line => line.trim().startsWith(origin + '/authorize?'));
    if (!callback && args.includes('--no-browser') && link && err.endsWith('\n')) {
      const params = new URL(link.trim()).searchParams;
      assert.equal(params.get('client_id'), id);
      challenge = params.get('code_challenge')!;
      const target = new URL(params.get('redirect_uri')!);
      assert.equal(target.hostname, '127.0.0.1');
      target.searchParams.set('state', params.get('state')!);
      target.searchParams.set('code', 'local-code');
      callback = fetch(target);
    }
  });
  const [code] = await once(child, 'close');
  assert.equal(code, expectedExit, 'unexpected CLI exit');
  if (args.includes('--no-browser')) assert(callback);
  if (callback) assert.equal((await callback).status, 200);
  if (args[0] === 'token') return out.trim();
  return out ? JSON.parse(out) : null;
}

try {
  const remote = async () => new URL((await run(['login', '--remote'])).url);
  const [original, concurrent] = await Promise.all([remote(), remote()]);
  assert.equal(concurrent.href, original.href);
  assert.equal(checks, 1);
  assert.equal(registrations, 1);
  for (lookup of [true, 404, 429, 503, 'false']) {
    assert.equal((await remote()).href, original.href);
    assert.equal(registrations, 1);
  }
  lookup = false;
  rateLimited = true;
  await run(['login', '--remote'], 4);
  rateLimited = false;
  const replacement = await remote();
  assert.equal(registrations, 2);
  assert.equal(replacement.searchParams.get('client_id'), id);
  assert.notEqual(replacement.searchParams.get('state'), original.searchParams.get('state'));
  challenge = replacement.searchParams.get('code_challenge')!;
  assert.equal((await run(['login', '--code', 'local-code'])).authorized, true);
  const before = checks;
  assert.equal(await run(['token']), 'local-fixture');
  assert.equal(checks, before);
  assert.equal((await run(['login', '--no-browser'])).authorized, true);
  assert.equal(registrations, 3);
  lookup = true;
  assert.equal((await run(['login', '--no-browser'])).authorized, true);
  assert.equal(registrations, 3);
  // The mock MCP endpoint returns 401 even for an unexpired local token.
  // The two parallel whoami calls must share a single new remote authorization.
  lookup = false;
  await run(['whoami'], 3);
  assert.equal(registrations, 4);
  console.log('PASS: stale registrations, pending links, server errors, PKCE, loopback and cached token');
} finally {
  server.close();
}
