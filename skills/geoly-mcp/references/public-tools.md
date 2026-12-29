# GEOly MCP — public / industry intelligence tools (13)

_Use this when doing cross-brand work (leaderboards, whitespace, momentum, AI-search demand, perception, shopping) or anything involving the locale convention._

The **cross-brand** surface: AI brand visibility at the category/topic level, not just the
customer's own monitoring. This is the competitive-intelligence layer — leaderboards,
whitespace, momentum, AI-search demand, perception, shopping.

> **0.7.0 (2026-09-29) — views, not separate tools.** Related public tools were merged into one
> tool each with a `view` parameter: `get_public_coverage` (locales / platforms / data window),
> `get_public_topic` (eight topic facets), `get_public_brand` (facets + `brand_ids` comparison +
> perception + AIO rank×citation) and `list_public_shopping_products` (category shelf + cross-category
> boards). Each view takes the **same arguments** and returns the **same response shape** as the tool
> it replaces, at the **same price**. The old names are no longer listed (they stay callable as
> hidden names until 2026-11-30 and are then removed — use the new ones) — old → new mapping in
> CHANGELOG 0.7.0. **Parameter errors are rejected before execution and never charged**: a parameter
> of a different view, a parameter the chosen view / mode never reads, a missing required parameter
> or an invalid explicit window fails schema validation with a message naming the views / modes
> that accept it. `brand_id` / `org_id` stay accepted-and-ignored where a view does not read them.

## Access & gating

- **Plan**: Grow tier and above — plan IDs `grow | advanced | plus | enterprise` (the gate
  `canAccessMcp`; "Grow" is $149/mo, the old "Growth+" label). **Multi-org connections get
  public tools too**, as long as any accessible org qualifies (writes stay clamped read-only).
  If a public tool is missing, no accessible org has the tier or an active entitlement.
- Public tools read the **`public_*` canonical model** — a *separate collection pipeline*
  from the project's own monitoring. The same brand's numbers can differ between the self
  surface and the public surface; never reconcile one against the other.

## Locale convention (read this first)

Most public responses are wrapped as:

```jsonc
{ "localeUsed": {"country":"US","language":"en"},
  "defaulted": true,          // true = your requested locale fell back to US/en
  "data": { ... },
  "availableLocales": [ ... ] // present on resolve/list calls
}
```

- `country` / `language` params are usually **optional** and default to `US` / `en` — except
  `get_public_brand` with `brand_ids` (comparison), where `country` **and** `language` are
  **required** (comparisons must share one locale to be valid).
- If `defaulted=true`, tell the user the data is the fallback locale, then offer to re-run with
  a locale from `availableLocales`.

## Platform convention (read this too)

Public facts are sliced by AI **platform** (`chatgpt`, `google_ai`, …). Almost every
data-returning public tool takes an **optional `platform`** param that **defaults to
`chatgpt`** — so if you omit it you see ChatGPT-only numbers, which under-reports total AI
visibility once other platforms have data.

- **Discover first**: call `get_public_coverage` view=`platforms` for the scope you're about to
  query (brand / topic / category / global / shopping / product). It returns platforms ordered by
  data volume. If only `[chatgpt]` comes back, that scope has no other-platform data yet —
  **omit `platform`**. Before the shopping tools use `scope=shopping` (shelf rows, not answer
  records) and before a product detail `scope=product`.
- Only pass a non-`chatgpt` `platform` (e.g. `google_ai`) when view=`platforms` actually lists
  it; passing a platform with no data yields an empty result (no graceful fallback on the MCP
  path — except `list_public_shopping_products` view=`boards`, which resolves the platform like
  the /shopping page and tells you via `data.platformUsed`).
- **Exceptions** (no `platform` param): `get_public_coverage` view=`locales` and the four entity
  groups of `search_public_entities` (platform-agnostic discovery), `get_public_topic`
  view=`difficulty` (difficulty is a cross-platform concentration metric), `get_public_brand`
  view=`rank_citation*` (fixed to google_ai_overview), `get_public_topic_record_detail` (a single
  record already belongs to exactly one platform). `get_public_topic` view=`brand_leaderboard`
  also accepts a legacy `platform_id` alias — prefer `platform`.

## Time window convention (since 2026-09 — read this before quoting any number)

Public collection is a **weekly batch**, not daily. Every GEOly public page (`/brand/[id]`,
`/category/[slug]`, `/topic/[slug]`, explore) windows its figures as **"the latest PUBLISHED
complete batch day, back 30 / 60 / 90 days"** — never `max(record_date)` (a partial
re-collection would push the anchor) and never today (the window would slide daily).

- **Default changed on 2026-09**: the windowed public views now default to that **30d batch
  window** (was: all history). Affected: `get_public_brand` (visibility+trend / footprint /
  competitors / citations / category_ranking / citation_totals, single brand and `brand_ids`
  comparison alike — only `overview` stays all-history like the page hero unless you pass
  `range`, compared or not; check the returned `window`),
  `get_public_category` (overview / brand_leaderboard / som_trend / topics / citation_domains),
  `get_public_topic` (brand_leaderboard / som_trend / prompt_matrix / prompts / citation_domains);
  `get_public_source_domain_detail.topUrls` and `.categoryStanding.trend` follow the page's
  `period` (30d default). Old all-history numbers **will not reconcile** with fresh pulls.
- **Controls** (same on every windowed view): `range: 30d | 60d | 90d | all` (`all` = the
  pre-2026-09 all-history caliber; `90d` needs Advanced+ on the **organization the call runs
  for** — the billed org on MCP, the current project's org in-app — otherwise clamped to 60d, the same
  clamp on MCP, Sidekick and the agent API since 2026-09) or an explicit `date_from` + `date_to`
  (both required; overrides `range`). An explicit window longer than 60 days is clamped the same
  way (end date kept, start pulled in). Two exceptions to the `window` echo below: the `days`
  lookback of `get_public_shopping_product_detail` (both modes) is also capped at 60 and reported
  as a top-level `rangeDenied {requested, applied, note}` (it has no `window`), while `days` on
  `get_public_brand` is the visibility-trend **point cap**, not a window — capped too, but the
  `window` it reports is unaffected.
- **Echo**: every windowed response carries `window` = `{ source: batch|explicit|all, range,
  from, to, days, batchDates, latestPublishedBatch, applied, crossesBreakpoint, deniedRange,
  note }`. Quote `from`/`to` as the "as of" range; **`deniedRange` non-null = the plan gate
  clamped your request** (e.g. you asked `90d`, you got 60d) — never label those figures with the
  span you asked for; `applied=false` means that facet never windows (revenue is a
  modeled monthly stock; shopping is a rolling N days from today; recent_mentions is "latest").
  `crossesBreakpoint=true` = the window spans a collection-scale change — no period-over-period
  claims inside it; `get_public_brand` view=`visibility` then **truncates the trend** to the
  surviving generation (`trend.truncatedFrom`, `netChangePp=null`), exactly like the page chart.
  `fallback="no_published_batch"` = the platform has no published batch at all and the figures
  fell back to all history — that is NOT the same as asking for `range="all"`, and batch-anchored
  charts (the visibility trend) are withheld in that state, as on the page.
- **Get the anchor first**: `get_public_coverage` view=`data_window` (free) returns
  `latestPublishedBatch`, the published batch days and the resolved 30/60/90d windows per
  platform (plus a locale's batch days or a category's available locales/platforms) — call it at
  the start of any cross-brand task so all numbers share one "as of" date and reconcile with the
  web pages. Passing `brand_id` (+`country`/`language`) adds `reportAnchor`: the window
  `/brand/[id]/report` uses, which anchors on **that brand's own high-water mark**
  (`max(record_date)` for the locale+platform) rolled back `report_days` (default 30) with
  `observedDates`. It is a DIFFERENT anchor from the page/tool batch window — quote one or the
  other, never reconcile across them.
- **Intentional exceptions**: `get_public_brand` view=`perception` / `perception_mentions` stays
  **all-history by default** (perception signal accrues slowly; a 30-day sample usually fails
  the aspect threshold) — that default mirrors the `/brand/[id]/report` perception chapter; pass
  `range=30d` explicitly for the /brand page card caliber, and use the SAME window for
  `perception_mentions` or the drill-down will not add up to the profile it drills into.
  `get_public_topic` view=`commerce` / `difficulty`, `get_public_topic_prompt_detail` and the
  AIO `get_public_brand` view=`rank_citation*` keep their own calibers (documented per view).

## IDs: how to get them

Start from a name/domain, not an ID. `search_public_entities` resolves free text → brand /
category / topic IDs and slugs. Then use the typed tool. `list_public_topics` and
`get_public_coverage` (view=`locales` / `platforms`) help enumerate; view=`data_window` gives the
time anchor.

---

## 1. Resolve & browse (3)

| Tool | Purpose | Key params |
|---|---|---|
| `get_public_coverage` | **Free** discovery metadata, three views (`view` is required). **`locales`**: the valid `{country, language}` pairs for an entity. **`platforms`**: which AI platforms have data for a scope (call before passing `platform`) — topic / category / global: ordered by volume with `recordCount`, `[0]` = default; **`scope=brand`**: same existence probe as the public brand page — identical set, but `recordCount` is `null` and order is display priority (chatgpt, google_ai, google_ai_overview, …); **`scope=shopping`**: the /shopping page switcher — platforms with AI **shelf rows** in that locale (`recordCount` null); the only right probe before the shopping tools, because global / category count answer records and a platform can have answers but an empty shelf; **`scope=product`**: the /product page switcher — platforms where that product appeared in the 90 days up to `to`, `recordCount` = its distinct answers there (merged ids follow the survivor, echoed as `resolvedProductId` / `mergedFrom`). **`data_window`**: the **time anchor** the *windowed* public pages use (`/brand`, `/category`, `/topic`, and the `/shopping` boards via `countryBatchDates`): `latestPublishedBatch`, `observedFrom`, published batch days, and the resolved `30d` / `60d` / `90d` windows (`from`, `to`, `batchDates`, `crossesBreakpoint`) for one platform. `country` adds `locale.countryBatchDates` = **the latest ≤2** published batch days with rows for that country (`[previous, latest]`, the shopping-board anchor) — **not** that country's batch history; use `publishedBatchDates` for the platform history. ⚠️ `/explore` and `search_public_entities` are **not** windowed (estimate columns + all-history mention totals) — do not reconcile those against this anchor. Optional `brand_id` → `reportAnchor`, the **brand-high-water-mark** window `/brand/[id]/report` uses (not the batch window). With `product_space_id` it also returns `productSpace.reportWindow` — the **printable category report's** different anchor (that category's own latest `record_date` for the platform+locale, back 30 days); pass its `from`/`to` as `date_from`/`date_to` to `get_public_category` to reproduce the report | `view: locales\|platforms\|data_window (required)`; locales: `entity_kind: content\|brand\|topic_slug\|product_space, entity_id`; platforms: `scope: brand\|topic\|category\|global\|shopping\|product (default global), brand_id, topic_id, product_space_id, product_id (ptsp_*), to (YYYY-MM-DD, product scope), country, language`; data_window: `platform (default chatgpt), country, language, product_space_id, brand_id, report_days (7–90, default 30 — only used with brand_id, silently ignored without it)` |
| `search_public_entities` | Free-text resolver: brand / category / topic / product name or domain → public IDs + slugs. Returns categories, topics, brands **and citation source domains**; set `include_products=true` to also search shopping products (each hit carries `productId` → `get_public_shopping_product_detail`, `stale`/`latestSeen` freshness flags, and `productSpaceId` (for `mode="card"`) when you also pass `country`+`language`). The products group is **cross-platform by default**; pass `platform` to get the /shopping page search caliber (appearances / latestSeen / price / productSpaceId for that platform only — products that only appear elsewhere drop out); the response echoes `productsPlatform` (`all` or the code). `platform` never touches the four entity groups. **Min-length guard = the in-app search box**: the query needs a word of ≥3 chars *after punctuation is split into word breaks* (`"hp-x"` → `"hp x"` = two short words ⇒ no search); under 3 chars the schema rejects, otherwise you get empty groups + a `note`, never an error. **No time window** — all history (brand rank = cumulative `public_brand.total_mentions`); `categories[].topicCount` / `brandCount` are **always `null` by design** (counts live in `get_public_category(view="overview")`) | `query (3–120 chars), limit (1–30: entity groups clamp at 20, products at 30), include_products (bool), country, language, platform (products group only)` |
| `list_public_topics` | Browse/paginate public topics, optional status/search filter | `page, page_size (1–100), country, language, status: draft\|active\|rejected\|archived, search, platform` |

---

## 2. Topic tools (3)

`get_public_topic` takes `view` (default `overview`); the two drill-downs stay separate tools.

| Tool / view | Purpose | Key params |
|---|---|---|
| `get_public_topic` view=`overview` | Overview of one public topic. `kpi.aiTrafficMonthly` (+ `aiTrafficSource`) = the page's AI-traffic KPI chain (effective → default → mid). **`records.*` and `brands.mentions` count `latestCompletedRecordDate` only** (one batch day, not a window) — window totals live on view=`brand_leaderboard` `completedRecords` | `topic_id \| slug, country, language, platform` |
| view=`brand_leaderboard` | Brand leaderboard ranked by Share of Mention (absolute 1-based rank). Windowed (30d batch default). Echoes the resolved `platform` (legacy `platformId` only echoes the deprecated `platform_id` input) | `topic_id, platform (legacy alias: platform_id), range (30d\|60d\|90d\|all), date_from, date_to, page, page_size (1–100)` |
| view=`som_trend` | SoM trend, one point per collection batch (tracks #1 leader by default, or a specific `brand_known_id`). Windowed; `max_points` defaults to the window length | `topic_id, brand_known_id, range, date_from, date_to, max_points (2–90)` |
| view=`prompt_matrix` | Prompt × brand heatmap (per-prompt SoM %). **Rows are limited to prompts covering the top-N brands** — a prompt whose only mentions fall outside those columns is omitted, so this can return fewer rows than the topic has prompts. Raise `top_brands` or use view=`prompts` for the full list. **Columns:** `brands[].shareAmongColumns` (= the legacy, misleadingly named `shareOfMention`, kept one release) is the share of the top-N columns ONLY, a fraction — NOT the leaderboard SoM; `rows[].values` / `leaderShare` are percentages. Windowed (30d batch default) | `topic_id, top_brands (1–20), max_prompts (1–200), range, date_from, date_to` |
| view=`prompts` | **Enumerate EVERY prompt** under a topic (not brand-filtered, unlike the matrix), sorted by total mentions. Each item: text + intent + total mentions + leader brand & share. Use to get the complete prompt list or a `prompt_id` for `get_public_topic_prompt_detail`. Windowed (30d batch default) | `topic_id, platform, range, date_from, date_to` |
| view=`citation_domains` | Citation-domain leaderboard for the topic: per root domain `citations` / `recordsWithCitation` / `promptsWithCitation` / `share` / `lastRecordDate` (no per-domain cited-rate), plus `totalCitations`, `concentration` (domainCount / cr3 / cr10 / hhi over ALL usable domains) and `topUrls` (15). Windowed (30d batch default) | `topic_id, limit (1–200), range, date_from, date_to` |
| view=`commerce` | Commerce aggregate: activation rate, price stats, retail channels, price bands, products (each with `productId` → `get_public_shopping_product_detail`), plus `revenueEstimate` = the page's **modeled** AI-revenue KPI (AI traffic × inverse-priced CVR × median-price AOV, `monthlyRevenueUsd` raw/unrounded; `isPlaceholder` = no collected price, null = no modeled traffic **or** that auxiliary traffic read was unavailable — it never blocks the commerce aggregates) | `topic_id, platform` |
| view=`difficulty` | AI-visibility **difficulty 0–100** (like SEO keyword difficulty) — percentile of CR3 within category. **Fixed 28-day, global-anchored, cross-platform caliber** (echoed as `window{days:28,to:asOfDate,anchor:'global-latest-record-date',platformScoped:false}`): it does NOT follow range/platform/topic filters and is not comparable with windowed SoM. This is the Difficulty column on /category and /topic. `product_space_id` = the whole category (all topics AND prompts ranked) | `topic_id \| prompt_id \| product_space_id, country (default US), language (default en)` |
| `get_public_topic_prompt_detail` | One prompt: metadata, per-brand breakdown, recent records w/ snippets, top citation domains, `totals{completedRecords,totalMentions}` (the share denominator). **ALL-HISTORY, never windowed** (like the page sheet) — do not reconcile its shares with the windowed prompt list / matrix / leaderboard views. `include_fanout=true` adds the page's Query fan-out block (`fanout{recordsWithQueries, expansionQueries[≤100], echoQueryCount}`, chatgpt-only, `null` if that lookup fails) | `prompt_id, record_limit (1–50), citation_limit (1–50), include_fanout (bool), platform` |
| `get_public_topic_record_detail` | One public record (AI answer): metadata; answer body truncated to 8k unless `include_answer_text=true` (`_truncated.answerSnippet` + `_truncated.answerChars` say whether it was cut; a very long body can push the whole response past the output cap); `scope` (pass `scope.productSpaceId` with a `shoppingItems[].productId` to `get_public_shopping_product_detail mode="card"`); citations ≤30 with `markerPositions` (the inline `[N]` footnotes); searchSources ≤30; shoppingItems ≤20 with `productId`; brandsMentioned ≤50; ads ≤10; `serp` (google_ai_overview records ONLY — organic / PAA / related searches, 10 each; null elsewhere) | `record_id, include_answer_text (bool)` |

Per-view price (unchanged from the former tools): overview 1 · brand_leaderboard 3/row ·
som_trend 3/point · prompt_matrix 10/row · prompts 1/row · citation_domains 3/row · commerce 1 ·
difficulty topic 3 / prompt 1 / category 10.

---

## 3. Brand (1)

`get_public_brand` — pick with `view` (default `overview`):

| View | Purpose | Key params |
|---|---|---|
| facets: `overview` · `visibility` · `footprint` · `competitors` · `citations` · `category_ranking` · `revenue` · `shopping` · `citation_totals` | One public brand across topics. Windowed (30d batch default) on visibility+trend / footprint / competitors / citations / category_ranking / citation_totals; overview = identity + an all-history `topicCount` **that no page displays** (the "covers N topics" line is `competitors.brandTopicCount`); shopping = rolling N days from today; revenue never windows and is `{notApplicable:true}` on `google_ai_overview`. `competitors` also returns `subjectVisibility` + per-row `isThreat` (`peerVisibility` > `subjectVisibility`, both AI Share); the visibility trend is truncated at a collection-scale breakpoint (range presets **and** explicit `date_from`/`date_to` windows alike) and withheld entirely when the platform has no published batch. Empty / all-zero payloads come back with `availablePlatforms` and (merged ids) `redirectToBrandId`. `citation_totals` = the true usable-citation total inside the window — the denominator the capped `citations` rows understate | `brand_id, view, country, language, limit (1–200), include_trend (bool), days (2–90, legacy), product_space_id (footprint; "uncategorized" = no product space), range (30d\|60d\|90d\|all), date_from, date_to, platform` |
| same facets **with `brand_ids`** (comparison) | Side-by-side of **2–4** brands on one facet, **shared locale required**, all brands on the SAME window (30d batch default; `overview` all-history), returned aligned under `data.brands`. `view="visibility"` returns each brand's `visibilityScore` = **AI Share (M2: category-relative, traffic-weighted answer share) 0–100, the same number the /brand KPI ring shows** — `visibility` / `visibilityScore` are historical names; this is **not** Peec-style Visibility (the share of answers that mention the brand), so name it in the reply language: "AI Share" in English, 「AI 份额」 in Chinese (gated ⇒ null = insufficient sample, never zero). Omitting `view` with `brand_ids` means `visibility` (the former compare tool's default); a single `brand_id` defaults to `overview`. Every facet keeps the single-brand caliber and guards, with one gap: no `product_space_id`, so `footprint` compares the **unscoped** footprint (call once per brand with `brand_id` for the category-drawer caliber). Priced per brand | `brand_ids[] (2–4), view, country (required), language (required), limit (1–200), include_trend (bool), days (2–90, legacy), range, date_from, date_to, platform` |
| `perception` · `perception_mentions` | AI perception profile: `perception` = canonical aspects + polarity + evidence + `hasEnoughSignal` + the page's own `bucket` per aspect (strength / mixed / weakness / null) and `strengths`/`mixed`/`weaknesses` label lists — **all-history by default (intentional; that is the /report caliber, the /brand card uses `range=30d`)**; `perception_mentions` = drill-down, the source mentions behind one aspect (`aspect` = its `normalized_label` from a perception call). **Both take the window** — use the SAME one for a profile and the drill-down into it | `brand_id, aspect (perception_mentions), country, language, limit (perception 1–100 / perception_mentions 1–200, default 50), min_mentions_per_aspect, range (all default \| 30d \| 60d \| 90d), date_from, date_to, platform` |
| `rank_citation` · `rank_citation_rows` | **AIO-only** Rankings × AI Citations: coverage + four quadrants (searches) + displacers (`rank_citation`), or per-search detail with per-round stability (`rank_citation_rows`, `snapshot_key` pins consistency). No window, no platform | `rank_citation`: `brand_id, country, language` only (the rows parameters are rejected there); `rank_citation_rows`: `brand_id, country, language, quadrant, page, page_size (1–20), snapshot_key` |

Per-view price (unchanged): overview 1 · visibility 10 · footprint / competitors / citations /
category_ranking / shopping 3 per row · revenue 10 · citation_totals 10 · perception 3 per aspect ·
perception_mentions 3 per mention · rank_citation 3 · rank_citation_rows 3 per row; with `brand_ids`
each brand is charged its view price. (`citation_totals` was always charged 10 — it is now also
listed in the Cost line.)

**Removed 2026-09 (the enum now rejects them)**: `exposure_quality` · `segments` ·
`topic_flow` · `presence_trend` — use `visibility` (+`include_trend`), `competitors` and
`footprint` on the same window, and diff two windows yourself for movement.

> There is **no `platform="all"`**. The /brand compare mode resolves a batch window PER
> platform and merges; to reproduce it call `get_public_coverage(view="platforms", scope="brand")`
> and then `get_public_brand` once per platform — each call re-anchors on that platform's own
> latest published batch, so the windows genuinely differ. Never present them as one window.

> `view=competitors` returns head-to-head **wins/losses/ties totals** + `sharedTopicCount` per
> peer — the per-topic battle-cell detail shown in the app is omitted over MCP (payload size).

---

## 4. Category / product-space (3)

| Tool | Purpose | Key params |
|---|---|---|
| `get_public_category` | One product-space category, **faceted**. Windowed (30d batch default) on overview / brand_leaderboard / som_trend / topics / citation_domains — keep overview + leaderboard on one window (SoM denominator); recent_mentions is "latest", never windowed. `brand_leaderboard` now returns `categoryMentionCount` + per-row `som` (records-based SoM%, no need to pair it with overview yourself) and takes `offset` for paging past the 200-row cap (past the last row you get zero rows plus an `endOfList` marker and `categoryMentionCount` 0 — that is not a locale/platform miss); a merged slug returns `{ error:"slug merged", canonicalSlug }`; empty results also list `availablePlatforms`, and `platformUsed` is always echoed. The `window` echo **adds** its per-view caliber note to the window-resolution note rather than replacing it, so the "all-history", "this platform has no published batch yet" and "window crosses a collection breakpoint" warnings always survive | `view (default overview), slug (required for overview), product_space_id (required for other views; optional on overview — an empty overview then lists availableLocales + availablePlatforms), country (default US), language (default en), limit (1–200), offset (brand_leaderboard only, 0–5000 — rejected on the other views, which do not page), topic_ids[] (≤500), public_brand_id, range (30d\|60d\|90d\|all), date_from, date_to, max_points (2–90, default = window length)` |
| `get_category_whitespace` | Opportunity map for a subject brand: classifies topics into strengths (covered/leading/close/defend) vs opportunities (prioritize/gap/watch). **ALL-TIME — takes no window at all** (matches the report chapter, which is labelled all-time); response echoes `caliber{windowed:false}`. Never net its share / leaderShare against windowed leaderboard figures | `product_space_id, public_brand_id, country (default US), language (default en), topic_ids[] (≤500), limit (1–50)` |
| `get_category_brand_momentum` | Period-over-period SoM change ranking: risers vs fallers, with window bounds. Both windows are anchored on **this category's latest record_date**, not the published-batch anchor — a different span from `view=brand_leaderboard`, don't net the two | `product_space_id, country (default US), language (default en), days (2–45, default 30 = the report caliber), date_to, public_brand_id, topic_ids[] (≤500), limit (1–50, default 8)` |

`get_public_category` `view` facets: `overview` · `brand_leaderboard` · `som_trend` ·
`topics` · `citation_domains` · `recent_mentions`.

> `view=citation_domains` returns top domains plus `totalCitations` / `totalDomains` that are
> **category-wide totals** (not just the returned rows) — safe as a share denominator. Since
> 2026-09 it counts **usable** citations only (aligned with `get_public_brand` view=citations
> and `get_public_topic` view=citation_domains; the /category page changed with it).

---

## 5. AI-search query intelligence (1)

| Tool | Purpose | Key params |
|---|---|---|
| `get_public_search_queries` | AI-search demand for a product-space, **faceted** — includes the two drill-downs: `query_detail` (one query: brands + prompts + top sources) and `theme_detail` (one topic) | `mode (required, no default), product_space_id (required except `product_spaces` / `theme_detail`), query (query_detail mode), topic_id (theme_detail mode), country (default US), language (default en), search (product_spaces mode)` |

`get_public_search_queries` `mode` facets (required, no default): `territories` · `product_spaces` ·
`query_detail` · `theme_detail`. The retired modes `queries` · `themes` · `brand_landscape` ·
`prompt_map` (and their `page` / `page_size` / `coverage` / `sort` parameters) were **removed on
2026-10-08** — the /explore/search page moved to a global batch-anchored model on 2026-07-23 and
those all-history readers had no page equivalent; the schema now rejects them (never charged). Use
`territories` + mode=`query_detail`. Price per call: `territories` / `query_detail` /
`theme_detail` 3 (one KPI object each), `product_spaces` free.

> `mode=territories` — the demand-territory map: which brand OWNS each cross-topic demand root
> (category leader's territory + challenger territories; each root has `span` = topics covered
> and `share` = the leader's record share; `truncated=true` means the category was too large to
> compute exactly and results were withheld). Territories only counts `web_search_query`
> rewrites. It is also
> **ALL-HISTORY: no window applies** (same as the /category demand-territory section, which the
> page's range note excludes) — the response echoes `caliber{windowed:false}`; never net its
> record counts against windowed `get_public_category` figures.
>
> **Echo exclusion (all modes)**: rewrites that are just the user prompt bounced back verbatim
> are excluded from every facet. Query counts pulled before 2026-07-23 ran higher — old numbers
> will not reconcile with fresh pulls; the fresh ones are correct.

---

## 6. Shopping (2)

| Tool / view | Purpose | Key params |
|---|---|---|
| `list_public_shopping_products` view=`products` (default) — ⚠️ `page` is **1-based** here, **0-based** for view=`boards` | **One category's AI shelf** (the /category page shelf section, since 2026-09 — was a rolling-days grid with no page equivalent): latest published batch vs previous batch, paginated `cards` over the top-100 ranking (rank/rankPrev, appearances/appearancesPrev, brand, image, rating, reviews, price median, topic coverage, `productId`) with `page`/`pageSize`/`total`/`totalPages`/`hasMore`, `channels`, price quartiles, per-tier leaders; `batchDate`/`prevBatchDate`/`comparable`. Per card, rank / appearances / price / topic fields are strictly this batch while `image` / `rating` / `reviews` come from the 30 days up to the batch day (identity fields — the page shows the same split). With `search` (≥2 chars; shorter is ignored and flagged in `searchNote`) the hit set (≤12 best title matches, the page's cap) replaces the ranking and is paged by the same `page`/`page_size` — `total` then counts hits. With `channel_domain` (a domain from `channels`) the cards are the page's channel drill-down: the ≤12 products routed through that retailer this batch, rank back-filled (0 = off the shelf); their `appearances` count answers via that channel only (`searchNote` says so). `search` wins when both are given. A product needs ≥3 appearances **in that single batch** to be ranked, so a narrow scope (typically one `topic_ids` entry) often has products but an empty ranking: you get the batch aggregates, `cards: []`, `shelfDepth: 0` and a `shelfNote` (the page hides the shelf in that state; `search` / `channel_domain` still work) — `data` is `null` only when the batch has no products at all | `product_space_id (required), country (default US), language (default en), topic_ids[] (≤50), search (≥2 chars, in-batch title match), channel_domain, page (1-based, 1–100), page_size (1–100, default 12), platform` |
| view=`boards` | **Cross-category AI shelf leaderboard** (the /shopping page): which products AI recommends most across ALL categories, latest collection batch. Three boards, ≤200 deep each: `hot` (most answer appearances; candidates need ≥5), `climbers` (ordered by **relative** growth `appearances / appearancesPrev`, not rank gain; needs ≥20 now and ≥10 in the previous batch), `entrants` (top-100 now, absent or outside top-100 before). Items carry `rank`/`rankPrev`, `appearances`/`appearancesPrev` (batch-counted), `productId`, `productSpaceId`. `comparable=false` → climbers/entrants empty and `rankPrev` null: no previous batch (`prevBatchDate` null), **or** `prevBatchDate` set but the topic pool grew >2% (collection expansion), or the previous batch is empty for this locale; `batchSuspect=true` → batch looks under-collected, treat ranks with caution. **Paging** = the page's "load more": `page` (**0-based** here) × `limit` is the offset into each board; response echoes `page`, `pageSize`, per-board `hasMore`, `totals` (full depth). A deep page the server cannot serve comes back short and names that board in `pagingDegraded` (`unsigned` = never signed, fail-closed; `rejected` = signature verification failed). **Scope echo**: locale/platform resolve exactly like the page (unknown locale → US/en with `defaulted=true` + `availableLocales`; a platform with no shelf rows → chatgpt, or the first platform that does have rows when chatgpt has none either) — label numbers with `data.platformUsed`; `data.availablePlatforms` is the /shopping switcher's **platform ids** (same set as `get_public_coverage` view=`platforms` scope=`shopping`, which returns them with `recordCount`). Cold cache for a new locale/platform can exceed 20s; a call that **completes** is cached 24h (the next identical call is instant), but a call that **times out** cached nothing — it was either cancelled server-side at 45s or **never started** (still queued when the caller's budget ran out), so repeating it identically just times out again. The three boards are **one** ranking statement scoped only by `country`/`language`/`platform` — `board`/`limit`/`page` slice the finished ranking and do **not** make it cheaper; pin a locale+platform that has rows, or ask for one category's shelf via view=`products`. **Batch semantics ≠ a rolling-window grid — counts will not match `get_public_topic` view=`commerce`** | `board: hot\|climbers\|entrants\|all (default all), limit (1–50, default 10, per board per page), page (0–199, default 0), country, language, platform` |
| `get_public_shopping_product_detail` | **One product's FULL analysis** (the /product page, `mode=full`, default): identity + KPI counts (topicCount, recordsAppeared, shelfScore 0–1), per-topic shelves, weekly position-band trend, rivals (co-occurring competitors head-to-head), top-5-shelves × top-8-products competition grid, attributes/purchase observations, channel classification (official/marketplace/aggregator). `mode=card` = the cheap entity-level **preview** instead (header, brand, evidence, top topics, retail offers; needs `product_space_id`; `data` is null when the product has no rows in the window). Both modes follow a **merged** `product_id` to its survivor like the page (`resolvedProductId` + `mergedFrom` echoed); an unknown id is an `error`, not empty data. `mode=full` also returns `platformUsed` + `availablePlatforms [{platformId, records}]` (the page's platform switcher: platforms with data in the 90 days up to `to`) — and the no-data `error` still carries them, so pick one of those before widening `days`. That switcher lookup is **auxiliary**: if it fails or times out the analysis is still returned, with `availablePlatforms: null` + a `platformsNote` (null = "unknown this call", never "no platforms have data") — re-call, or use `get_public_coverage(view="platforms", scope="product")`. Response is large — narrow with `days` if truncated | `product_id (ptsp_*), mode (full\|card), product_space_id (card mode), country, language, days (default 30; 1–90 for full, 1–180 for card — over 90 costs 2x), to (YYYY-MM-DD — pin a historical window end, inclusive; honored by both modes, omit = rolling latest), platform` |

Per-view price (unchanged): products 10 per card · boards 1 per row (held for all three boards) ·
product detail full 3 / card 1.

---

## Competitive-intelligence playbook (question → tool chain)

- **"How do we rank in <category> and who leads?"**
  `search_public_entities` (resolve category + my brand) → `get_public_category` view=`brand_leaderboard`
  → `get_public_brand` view=`category_ranking`.

- **"Where should we invest — what topics can we win?"**
  `get_category_whitespace` (subject = my `public_brand_id`). Act on the `prioritize` / `gap`
  buckets; `defend` = leads at risk.

- **"Who's gaining/losing share lately?"**
  `get_category_brand_momentum` (risers vs fallers over `days`). Drill a riser with
  `get_public_topic` view=`som_trend`.

- **"What is AI actually being asked in our space, and who wins those answers?"**
  `get_public_search_queries` mode=`territories` (demand roots + who owns them) → same tool
  mode=`query_detail` for the winners + sources of one query.

- **"How does AI describe us vs a rival?"**
  `get_public_brand` with `brand_ids` + view=`visibility` (or `competitors`), **country+language
  required** → `get_public_brand` view=`perception` per brand → view=`perception_mentions` for
  evidence.

- **"Is this topic worth targeting?"**
  `get_public_topic` view=`difficulty` (0–100; higher = more concentrated/harder) + view=
  `brand_leaderboard` to see who holds it.

- **"What's trending on the AI shopping shelf?"**
  `list_public_shopping_products` view=`boards` (hot / climbers / entrants) → drill any
  `productId` with `get_public_shopping_product_detail` (shelves, weekly trend, rivals, channels).

- **"Which demand roots does each brand own in our category?"**
  `get_public_search_queries` mode=`territories` — leader vs challenger territories; drill a
  root's queries via mode=`query_detail`.

- **"In which contexts does a source domain push AI toward a competitor?"**
  `get_public_sources_overview` / `get_public_source_domain_detail` (co-occurring brands, no
  plan gate) → `get_public_source_brand_conduit` (domain × brand → the exact topics).

## Caveats specific to public tools

- **Window first**: start cross-brand work with `get_public_coverage` view=`data_window` (free)
  and keep every tool on the same `range`; quote the echoed `window.from`–`window.to` as the
  "as of" range. A public number without its window is not reportable.
- **Separate pipeline**: do not reconcile public numbers against the self-surface
  (`get_brand_overview`) — different collection, possibly different cadence.
- **Platform defaulting**: every data tool defaults to `platform=chatgpt`. Numbers are
  ChatGPT-only unless you discover other platforms via `get_public_coverage` view=`platforms`
  and pass `platform` explicitly. When a scope has multiple platforms, say which platform a
  figure is for; don't imply it's all of AI.
- **Locale defaulting**: always check `defaulted`; surface it.
- **Truncation**: public responses cap at ~120k chars; an over-cap response comes back as a
  JSON envelope `{ "_truncated": true, "_message": …, "preview": … }` (the preview is the
  beginning of the original JSON, NOT complete). Narrow by topic/locale/date or paginate.
- **Ranks are absolute** (1-based leaderboard position), not relative to the returned page.
