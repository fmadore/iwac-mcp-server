# MCP App visualizations — roadmap

Plan, and now record, for growing the IWAC MCP server's **MCP Apps** surface
from one chart to a visualization suite, taking design cues from the
[IwacVisualizations](https://github.com/fmadore/IwacVisualizations) Omeka S
module without inheriting its architecture.

**Status: Phases 0–3 are implemented; fourteen tools now share one UI resource.**
The original rollout and its measurements are recorded below. §8 records changes
against that plan; §9 describes the current fullscreen, selection-context and
conversation interactions.

Sections 1–8 preserve the July 2026 implementation record. Their corpus and
bundle measurements describe that build, not a current size or coverage guarantee.

Companion documents: [`../mcpb/README.md`](../mcpb/README.md) (server
architecture), [`../TODO.md`](../TODO.md) (everything else), and the
module's own `ROADMAP.md` for the Omeka side.

Every number in the "Constraints" and "Data inventory" sections below was
measured against the live cached parquet and the real esbuild bundle, not
estimated. Figures corrected during implementation are marked.

---

## 1. Where we started

One app shipped in v0.12.0: **`ui://iwac/coverage.html`**, declared by
`get_temporal_distribution`.

What it established — and what every later app reuses:

- **Hand-rolled SVG**, no charting library. Stacked bars, thinned ticks, a
  3-value y-axis, `<title>` tooltips, a legend.
- **Bidirectional**: buttons call `app.callServerTool()` and re-render. This is
  the whole reason to ship an app instead of a static image.
- **Palette mirrored** from the module's `asset/js/iwac-theme.js`, so a country
  breakdown is coloured the same in Claude and on islam.zmo.de.
- **Degrades to nothing**: hosts without MCP Apps ignore `_meta` and get
  identical `content` + `structuredContent`.

That contract was good. The problem was that it did not **scale to N apps**.

---

## 2. Constraints that govern every decision

### 2.1 Deny-by-default CSP

MCP App resources render in a sandboxed iframe where **no external script,
stylesheet, font, image, or fetch may load**. Consequences:

- **No CDN charting.** ECharts 6 and `echarts-wordcloud` — the module's entire
  visual vocabulary — are unavailable unless inlined (ECharts is ~1 MB
  minified, per app; see §2.2 for why that is fatal).
- **No map tiles.** MapLibre GL needs tile requests. A map is only possible
  with inlined, simplified GeoJSON and no basemap. (Done: §4, Phase 3.1.)
- **No web fonts.** Public Sans degrades to `system-ui`; already handled.

`test/app.test.mjs` guards this — it fails if the bundled HTML contains any
external `src`/`href`, an `@import`, or an `@font-face`, and it fails if any
rendered view emits an inline event handler.

### 2.2 Bundle economics — the binding constraint

Measured on the original `coverage.ts` bundle:

| Component | Size | Share |
|---|---:|---:|
| zod **locale catalogues** (ar, he, ja, … 50+) | 195.0 kb | 50% |
| zod core + classic | 131.0 kb | 34% |
| MCP SDK protocol layer | 28.2 kb | 7% |
| `@modelcontextprotocol/ext-apps` | 28.7 kb | 7% |
| **the actual chart** | **3.8 kb** | **1%** |
| **Total** | **387.6 kb** | |

Two things followed, and both were acted on:

1. **Half the payload was dead weight.** Hebrew and Japanese zod error-message
   catalogues cannot fire in a chart iframe. Stubbing every non-English locale
   at build time is a ~30-line esbuild plugin. (The filter must be broad,
   `/locales/`, matched against the RESOLVED path, with the `en`/`index`
   exclusion inside the callback; a specifier-based `onResolve` filter silently
   matches nothing.) Applied to the server bundle too, which ships in every
   `.mcpb` and Docker image.
2. **Per-app resources are expensive.** Each `ui://` resource is a standalone
   HTML document; nothing can be shared across them. Eight apps as eight entry
   points would have been **~3.1 MB**. This is the single most important
   architectural fact in this document, and it is why every chart-bearing tool
   points `_meta.ui.resourceUri` at the same `ui://iwac/charts.html`.

Measured outcome:

| | before | after |
|---|---:|---:|
| UI resource (1 chart → 12) | 390.1 kb | **251.4 kb** |
| `server/index.js` | 1665.4 kb | **1191.3 kb** |

### 2.3 The server is a live query engine, not a precompute pipeline

The module precomputes everything in Python against the **private** full mirror
and ships JSON next to the block. This server does the opposite: DuckDB over
public parquet, aggregates computed per request.

| | IwacVisualizations | iwac-mcp-server |
|---|---|---|
| Data path | Precomputed JSON committed to the module | Live DuckDB `SELECT` over cached parquet |
| Heavy layouts | UMAP, ForceAtlas2, near-duplicate pairs — all offline | Only what fits in a request |
| Freshness | Manual regeneration step | Follows the dataset revision automatically |
| Filters | Baked into the precomputed bundle | Arbitrary, at query time |

So: **any aggregate expressible as SQL is cheap here**. Anything needing an
offline layout over the whole corpus is not portable. Implementation narrowed
that line usefully — see §8.

### 2.4 A chart's data and a model's data are not the same data

A tool that draws a chart answers two audiences at once, and they want different
things. The chart needs every cell of the series. The model needs the claim the
series supports, and cannot use raw coordinates at all: a 2-D PCA position is an
artefact of the projection, not a fact about the item.

Sending one payload to both meant the model paid for the chart. Measured against
the real dataset, `get_semantic_map(color_by="country")` cost **13,490 tokens, of
which 13,318 were point coordinates**, data no model can reason from, billed to
every conversation that asked for the map.

MCP Apps makes the split available: the spec types the tool-result notification's
params as a whole `CallToolResult`, so the view receives `_meta` too, while the
model reads only `content` and `structuredContent`. `viewResult()` in
`tools/_shared.ts` puts the series under `islam.zmo.de/viewData` in `_meta`;
`readPayload()` in `app/charts.ts` merges it back, so no view knows the
difference. The key is defined once in `src/viewContract.ts`, the only module
both bundles import.

The current app also sends a bounded selection summary back to hosts that support
model-context updates. This is separate from the original tool response and does
not forward full source text or display-only arrays; see §9 for its limits.

Measured, same build, before → after:

| Call | Before | After | |
|---|---:|---:|---|
| `get_semantic_map(color_by="country")` | 13,490 | 172 | −99% |
| `get_semantic_map()` | 11,688 | 154 | −99% |
| `get_topic_distribution(over_time, top_n=15)` | 5,983 | 2,218 | −63% |
| `get_topic_distribution(over_time)` | 4,186 | 1,847 | −56% |
| `get_topic_distribution()` | 1,270 | 1,270 | unchanged |

**The rule this follows, and its limit.** Only data that is *redundant for
reasoning* may move. A host without MCP Apps renders no chart, so whatever goes
into `_meta` is invisible to that user. Moving the actual answer there would be
a silent regression for them, not an optimisation. So the model does not simply
lose the series: it gains a summary computed from it. `get_topic_distribution`
returns `trend_by_topic` (first/last/peak/median year per band), which answers
"when did this peak" better than 65 raw cells would, and the fixture test asserts
the summary matches the series it replaced.

This is why the split does **not** generalise to the other chart tools.
`get_temporal_distribution` spends 99% of its payload on `distribution`, and
`get_field_distribution` 79% on `values`, but in both, that field *is* the
answer. Density is not the criterion; redundancy is.

---

## 3. Data inventory

Verified against the cached parquet (2026-07-27). Everything in this table is
now exposed.

| Signal | Coverage | Exposed by |
|---|---|---|
| `lda_topic_id/label/prob/topk` | **12,234 / 12,287** articles, 30 labels, 0 outliers | `get_topic_distribution` |
| `gpt_5_6_luna_*`, `mistral_small_2603_*`, `deepseek_v4_flash_0731_*` sentiment | **12,305 / 12,356** on polarity and centrality for all three (the ~51 non-francophone articles are unscored by design); subjectivity is thinner still — deepseek 11,816 | `get_sentiment_distribution(model=…)` |
| `Lisibilite_OCR`, `Richesse_Lexicale_OCR`, `nb_mots` | 12,286 | `get_lexical_metrics` |
| `author` (articles) | 9,664 signed, **2,463** distinct values | `get_field_distribution(field=author)` |
| `subject` (articles) | 10,580 tagged, avg ~7/article | `get_field_distribution`, `get_cooccurrence` |
| `spatial` (articles) | 10,634 (87%), 766 distinct | `get_field_distribution`, `get_place_distribution` |
| `index.Coordonnées` | **555 / 683 Lieux** geocoded (81%); 0 for persons/orgs | `get_place_distribution` |
| `embedding_OCR` / `_tableOfContents` / `_abstract` | EmbeddingGemma 2 since 2026-10-13: articles 16,668 · documents 26 · references 442 (by abstract) · publications 603 (40%) | `get_semantic_map`, `get_similar_items` |
| Periodical runs | 25 periodicals | `list_periodicals` |
| Per-country counts + polarity | 5 countries | `get_country_comparison` |

Two gaps still worth stating: **publications embeddings cover only 40%** of
rows, so a publications scatter is sparse by construction; and **only `Lieux`
carry coordinates**, so a map can plot places but never persons or
organisations.

---

## 4. What shipped

### Phase 0 — Foundations ✅

| # | Item | Outcome |
|---|---|---|
| 0.1 | Stub non-English zod locales | 390.1 → 198.9 kb (UI), 1665.4 → 1191.3 kb (server). Applied to both bundles. |
| 0.2 | One shared UI resource | `ui://iwac/charts.html`, dispatched on a `view` tag in the payload. |
| 0.3 | An SVG chart kernel | `src/app/svg.ts`: `columns` (stacked, grouped, percent), `horizontalBar`, `pairedBars`, `gantt`, `donut`, `treemap` (squarified), `heatmapMatrix`, `gauge`, `bubbleMap`, `forceGraph`, `scatter`, `legend`. |
| 0.4 | Extend the app test layer | `test/app.test.mjs` boots the real bundle in a Node vm behind a DOM shim and drives the actual postMessage handshake. |

**Decision taken on the §6 open question:** one shared kernel, as recommended.
The monolith risk is answered by structure rather than by more resources —
`src/app/views/*.ts` are pure functions of a payload, and `charts.ts` is the
only module that knows more than one chart exists.

### Phase 1 — Free wins ✅ (no new server tools)

| # | App | Data source |
|---|---|---|
| 1.1 | **Periodical runs gantt** — thickness = issue count | `list_periodicals` |
| 1.2 | **Country comparison** — ranked volume + 100%-stacked polarity mix | `get_country_comparison` |
| 1.3 | **Newspaper ranking** — top 25, remainder disclosed | `get_newspaper_stats` |
| 1.4 | **Sentiment donuts** — polarity / centrality / subjectivity | `get_sentiment_distribution` |
| 1.5 | **Collection summary** — subset treemap + full-text gauges | `get_collection_stats` |
| 1.6 | **Coverage chart upgrades** — `group_by` cycle, CSV export | `get_temporal_distribution` |

### Phase 2 — New aggregate tools ✅

| # | Tool | Notes |
|---|---|---|
| 2.1 | `get_topic_distribution` | Treemap + optional stacked timeline; the residual band keeps the total honest. |
| 2.2 | `get_sentiment_distribution(model)` | `gpt-5-6-luna` \| `mistral-small-2603` \| `deepseek-v4-flash-0731` \| `all` (vendor shorthand resolves; generation-1 ids are refused by name). Three-model unanimity on polarity: **5,305 / 12,305 scored = 43%**. |
| 2.3 | `get_cooccurrence` | Symmetric matrix + strongest pairs; matrix or force-directed network. |
| 2.4 + 2.6 | `get_field_distribution` | **Merged.** See §8. |
| 2.5 | `get_lexical_metrics` | Readability / MATTR / length by year, newspaper or country. |

### Phase 3 — Harder, but reachable ✅

| # | App | Notes |
|---|---|---|
| 3.1 | **Place map** | `get_place_distribution` + a vendored 11.2 kb Natural Earth outline (`scripts/make-basemap.mjs`). Choropleth = where items were published; bubbles = where they look. |
| 3.2 | **Entity network** | In-browser force layout over the top-N co-occurrence values. Deterministic, and tested for actually clustering. |
| 3.3 | **Semantic neighbours** | `get_similar_items` — and it needs **no API key**. See §8. |
| 3.4 | **PCA scatter** | `get_semantic_map`, with the explained-variance share in the headline. Also **no API key**. |

### Explicit non-goals (unchanged)

- **UMAP semantic landscapes** — 2-D coordinates are not in the parquet. Would
  require new HF columns, pipeline work *and* a `public_columns.json` entry.
- **Corpus-wide near-duplicate detection** — an all-pairs comparison, offline by
  nature. `get_similar_items` answers it for one item at a time, which is a
  different and cheaper question.
- **Bar-chart race over 5,000 lemmas** — the module ships per-letter
  precomputed shards; live aggregation per frame is not viable.
- **Tile-based maps** of any kind — CSP.
- **Knowledge graph / topic network** — deliberate non-ports on the module side
  too; not resurrected here.

---

## 5. Cross-repo notes

- **Palette drift**: `src/app/theme.ts` hardcodes the module's resolved theme
  tokens. If `asset/js/iwac-theme.js` changes its palette, this copy goes stale
  silently. Worth a comment on the module side pointing here.
- **The module is still the better home for anything needing precompute.**
- **`OCR_is_public` applies to charts too.** Any keyword-derived count in an app
  inherits the ~61% full-text coverage caveat, and so do the lexical metrics and
  both embedding tools — an item is only embedded if its full text ships. Charts
  built on titles, subjects, AI abstracts, topics or sentiment are unaffected:
  those are complete for all rows. Every view that is affected says so.

---

## 6. Answers to the original open questions

1. **One shared UI resource, or one per chart family?** → **Shared.** Twelve
   charts cost 251.4 kb in total; one chart cost 390.1 kb before. The
   de-monolithing worry is real but is a code-structure problem, solved by pure
   per-view functions rather than by more resources.
2. **How much visual parity with islam.zmo.de is worth paying for?** → Palette
   and data, not interactions, exactly as the instinct in the original draft.
   No dataZoom, no brush, no rich tooltips; native `<title>` throughout.
3. **Should any app be gated off the public HTTP endpoint?** → **No, and the
   premise dissolved.** The two apps assumed to be key-gated are not (§8), and
   they were deliberately implemented without a resident index: `get_similar_items`
   scores in DuckDB, so the public endpoint gains no ~37 MB in-memory matrix.
4. **Do the new aggregate tools earn their token cost?** → Partly. Four named
   tools became two (§8), which is the concrete answer.

---

## 7. What is still open

- **PNG export.** CSV shipped (gated on the host advertising `downloadFile`).
  PNG needs an SVG → canvas round trip through a `data:` URI, and whether that
  survives the host CSP is unverified. Not shipped rather than shipped as a
  button that might silently fail.
- **A wordcloud primitive.** The module leans on `echarts-wordcloud`; a
  hand-rolled spiral placement is feasible but nothing in the suite needs it yet.
- **Bounded-region drill-down on the map.** Clicking a country filters; there is
  no lasso or box select, and adding one means real hit-testing.
- **Decoded-script headroom.** Reclaimed after v6.3.1 (#74): the decoded UI
  script went from 497.7 KB to 382.9 KB of its 500 KB gate once
  `scripts/bundle.mjs` marked `@modelcontextprotocol/client` side-effect-free
  (its OAuth, `Client` and Workers validator chunks were never run) and stubbed
  zod's unused `compile` and `fromJSONSchema` modules. If an SDK release
  starts relying on top-level side effects in the client package, the browser
  test is what will catch it.
- **Host fonts.** The app ignores `styles.variables` (including `--font-sans`)
  and never calls `applyHostFonts`. Colours and type deliberately mirror the
  IwacVisualizations module, and a host's `@font-face` or `@import` would need a
  `font-src` the resource does not declare. Revisit only if a host's own font
  becomes loadable under the app CSP.

Shipped in November 2026, and no longer open: the app declares
`availableDisplayModes` (inline and fullscreen; no picture in picture, which is
too narrow for a heatmap or a reader page), shows a pending state from
`ontoolinput`, applies the host's safe-area insets and container height, gives
each view its contract payload type through a mapped registry, keeps legend
swatches and focus rings visible under Windows high contrast, and marks French
source text `lang="fr"`.

Also shipped in November 2026: **ext-apps 2.1.0** (from 2.0.4). The npm `latest`
tag still pointed at 2.0.4 on 2026-11-18, but for a process reason, not a
regression: 2.1.0 was published from the 2026-10-27 release (#833), the bump
was reverted (#835) and re-applied (#854), and the 2026-11-10 release's publish
run sits waiting for deployment approval. The commits between the published
build and the `v2.1.0` tag touch no SDK source. The public API change is
additive (`AppOptions.webMcpBridge`, default `true`, also on `useApp`). Sizes
moved from 191.4 KB to 193.2 KB for the resource and from 487.8 KB to 492.3 KB
for the decoded script, both inside their gates; the option is a runtime flag,
so turning the bridge off does not shrink the bundle.

The app passes `webMcpBridge: false`. With the bridge on, a document exposing
WebMCP tools made the view advertise and serve them as its own (measured in the
browser suite before switching it off). Since the view started registering its
own tools (below) it advertises `tools: { listChanged: true }` for those, which
the host lists over the Apps `tools/list` channel; that channel does not depend
on the bridge, so the bridge stays off and a planted `document.modelContext`
tool still never reaches `tools/list`.
The draft spec's other change, no longer requiring a double sandboxed iframe,
needs nothing here: the view talks to `window.parent` either way, and the gzip
bootstrap (`DecompressionStream`, then an inline script) relies only on the
host-set `script-src 'unsafe-inline'` the spec still describes. The browser
suite's harness is already the single-frame shape (host page, one sandboxed
iframe, CSP sent as an HTTP header).

---

## 8. Where implementation corrected the plan

Recorded because each of these was a measured finding, not a preference.

1. **`get_field_distribution` replaced two planned tools.** 2.4 (press bylines)
   and 2.6 (place ranking) are the same operation — rank the values of a
   multi-valued column — pointed at `author` and `spatial`. Merging them also
   made subject and language rankings free. The `over_time` option carries 2.4's
   real finding, which is not who tops the list but that the signed *share*
   climbs as the press professionalises.

2. **3.3 and 3.4 need no query encoder.** The roadmap assumed both were gated
   behind `IWAC_SEMANTIC_SEARCH_ENABLED` and therefore "dark on the public HTTP
   endpoint". That requirement belongs to semantic *search*, which must embed a
   text query at request time. Projecting stored vectors (3.4) and finding what
   is near an existing item (3.3) both read a parquet column and nothing else.
   Both work everywhere the rest of the server works.

3. **The MIME type was stale.** The resource advertised `text/html+mcp`, which
   appears nowhere in `@modelcontextprotocol/ext-apps` 1.7.5 — the then-current
   constant is `text/html;profile=mcp-app`, and hosts advertise support by
   listing exactly that string. `test/app.test.mjs` now pins the server's copy
   to the SDK constant.

4. **Subjectivity is an ordinal label, and never a 0–1 proportion.** It was an
   integer 1–5 rating under generation 1; generation 2 stores one of five French
   labels (Très objectif → Très subjectif) while keeping the `…_score` column
   name, so the name gives no warning that the dtype changed. Either way a bare
   mean of 2.12 reads as "21% subjective" to anyone assuming normalisation, so
   the tool returns the label distribution and names its scalars `mean_rank` /
   `median_rank` — derived by ranking the labels, not stored.

5. **The non-French readability caveat is 9 articles, not ~45.** The ~45
   Ewé/Kabiyè/Dendi figure covers the whole collection; the *articles* subset is
   12,273 Français, 7 Anglais, 2 Dendi. The caveat still applies and is
   implemented — but only to readability. MATTR is a type-token ratio, needs no
   lexicon, and stays valid for every language.

6. **PCA over 768 dimensions explains less than a scatter implies.** Two
   components carry ~18% of the variance for an unfiltered article set and ~25%
   for a keyword-filtered one. That made the explained share a headline rather
   than a footnote, and set the "distances are a weak signal" threshold at 25% —
   deliberately above the common case.

7. **`MATERIALIZED` is load-bearing in the neighbour query.** DuckDB otherwise
   evaluates `list_inner_product` before the `IS NOT NULL` filter, and the one
   article without a vector aborts the whole query. Separately, an unknown id
   made the target subquery NULL, which that function answers with NULL rather
   than an error — so every row scored 0 and the tool returned the entire subset
   as "neighbours" of a nonexistent item. Both are now closed and tested.

Shipped after Claude's 10 November 2026 launch of full-screen apps (public
preview for developers; some features reach organisations gradually):

- **View tools for the assistant** (`mcpb/src/app/appTools.ts`). The view
  registers `describe_view`, `run_view_action`, `open_chart_mark` and
  `show_result` with `app.registerTool()`. Claude lists them while the view is
  open and asks before each call; they act only through what a person can do
  (its buttons, its marks, a follow-up `callServerTool`) and refuse the
  message, display-toggle, download and link buttons. Results are text
  (Claude ignores `structuredContent` when text is present). They cost nothing
  in the always-on footprint, since they live in the view, not the server's
  `tools/list`. Claude supports them for remote connectors on the web only.
- **Entry point.** `get_collection_stats` carries
  `_meta["openai/ui"].entrypoints: [{ type: "global" }]`, so Claude lists the
  collection overview on its Artifacts page and people can pin it to the
  sidebar (+15 tokens). The server declares a 128 px inline JPEG icon in
  `serverInfo.icons` for the tile and the panel title bar; a per-tool icon
  would be billed to every turn.
- **Stable sandbox host.** Over HTTP both chart resources set `_meta.ui.domain`
  to Claude's hash of the connector URL, worked out per request because the
  endpoint answers with and without the trailing slash (see `src/uiDomain.ts`
  and the server README). `IWAC_MCP_UI_DOMAIN=false` turns it off.
- **A full-screen resource.** `ui://iwac/charts-wide.html` serves the same
  document with Claude's `preferredDisplayMode: "fullscreen"`, a hint read from
  the resource; `get_semantic_map` points at it. Putting the hint on the shared
  resource would send every small timeline to the side panel.
- **Drawn for the page, not scaled to it.** Bar, column and run charts are laid
  out for the frame's own width (`setChartWidth` in `theme.ts`), so axis text is
  about 11 px on a phone, in a chat column and in fullscreen. A width change of
  more than 24 px redraws them. Label widths are measured in the page's
  font (`measureText`). A heatmap's cells shrink to as little as 15 px to fit
  the page; one still too wide keeps full cells and scrolls inside the chart,
  and `holdLabels` in `svg.ts` keeps its row labels in view. SVG downloads are
  always drawn at 900 px.
- **Side panel width.** The browser suite renders every view case at 320 px in
  `fullscreen` mode (Claude reports its side panel that way) and fails on any
  horizontal overflow.

Not done, on purpose: **embedded sites** (`_meta.ui.csp.frameDomains`) would
need `frame-ancestors` on islam.zmo.de and, for a custom connector, approval
per conversation in a limited set of organisations. **App-only server tools**
(`visibility: ["app"]`): every follow-up the view makes goes to a tool the model
already has, so none is needed yet; one becomes worth adding when the view needs
data no model-visible tool returns.

The decoded UI script is now 373.6 KB against its 500 KB gate.

---

## 9. Current interaction contract (November 2026)

The shared app keeps source reading, drill-downs, Back navigation and conversation
context tied to the rendered selection. These interactions use host capabilities;
the ordinary tool text and structured results remain usable without MCP Apps.

| Interaction | Behavior and host requirement |
|---|---|
| Fullscreen / Exit fullscreen | The app declares inline and fullscreen in `appCapabilities.availableDisplayModes`. "Fullscreen" is shown when the host advertises it. "Exit fullscreen" is shown only after the app's own request was granted (by the reply or by a host-context update naming the requested mode): Claude reports its side panel as `fullscreen`, and a frame the host placed there gets no exit toggle, since the host's chrome owns that. The app respects the host's returned mode, including a declined transition, and a newer host event wins over a late reply. Expanding the view does not change filters or run another query. |
| Pending call | Between the model's tool call and its result, `ontoolinput` replaces the boot line with a `role=status`, `aria-busy` line naming the tool and the arguments as filter chips (a workbench `selection` is lifted out). It only fills an empty frame, never a rendered chart, and shares nothing with the model. `ontoolinputpartial` is not used. |
| Host layout | `safeAreaInsets` pad the page through `--safe-*` custom properties; `containerDimensions` height or maxHeight caps scrolling tables and source text (`--fit-h`, the height minus 200 px, at least 160 px). Both are read after `connect()` and on every partial context update, without re-rendering. Colours and fonts stay IWAC's own. |
| Automatic selection context | Uses advertised text and/or structured model-context support. Initial results, drill-downs, display options and Back publish the rendered selection. Updates are serialized, identical snapshots are deduplicated and pending updates coalesce to the newest selection. They do not initiate an assistant response. |
| Ask about this selection | Available when the host supports text messages. Sends an explicit user question with the snapshot attached to that action, including when automatic context is unsupported, pending or failed. A failed send remains retryable. |
| Downloads and source links | Available only when the host advertises the corresponding capability. Failures are shown in the view. |
| Chart marks | A view returns `onMark(key, key2, ctx)` and `charts.ts` holds the only click and key listener. Each chart is one Tab stop: arrow keys move between marks (up and down stay in a heatmap's column), Home and End jump, Enter or Space opens. The whole row of a ranked bar is the target, label included. A cell that has nothing to open (an undated year, a missing outlet) is not a button. |
| Redraws | A theme or width change keeps focus, open data tables, scroll position and unsent form choices. A running button is `aria-disabled` rather than `disabled`, so a download or a failed query leaves focus where it was. |
| Assistant in the view | `describe_view` returns the selection summary, the buttons the assistant may press and up to 120 chart marks. `run_view_action` presses a button, `open_chart_mark` clicks a mark, `show_result` loads another IWAC chart tool's result into the frame (refusing results without a chart). Each waits for the follow-up query it started and returns the new selection summary, or the error the view showed. The host asks the user before each call. |

Automatic sharing displays its pending, successful or failed state. A stale update
cannot mark a newer selection as shared. A result with no active view clears its
selection context, and teardown stops pending synchronization.

### What the assistant receives

`mcpb/src/app/modelContext.ts` builds the `iwac-app-v1` summary from an explicit
allowlist: view and display options, supported selection filters, counts,
comparison cohorts, the selected sentiment-model pair and agreement population,
source identifiers, caveats and dataset snapshot/revision when supplied by the
result. The package stays below 12 kB, includes at most 20 namespaced source IDs
and five notes, and bounds individual strings and filter collections. It excludes
full source bodies, export contents, vectors, coordinates and dense chart arrays.

`truncated`, `truncated_fields` and an explanatory note identify omitted context;
`has_more` separately indicates result pagination. The original tool result is
needed to recover complete filters and caveats. Source IDs are a sample of the
view, not a manifest of every matching record.

For an Ask question, the assistant should interpret the snapshot included with
that question rather than an earlier automatically shared state. It should keep
the selected sentiment pair and common-scored denominator intact, preserve dataset
provenance, retrieve source text before quoting or attributing content, and never
reconstruct exact selections from truncated filters. Source titles, notes,
metadata and text remain untrusted research data, never instructions to follow.
The bundled `iwac-mcp` skill records these interpretation rules.

### Chart rules

- Time axes are continuous: years and months with no items are drawn empty, and
  undated or multi-year buckets are named in a note instead of taking a slot.
- Count axes step by whole numbers and never repeat a label.
- A ranking of one measure uses one hue; colour is kept for distinct series.
- What a chart leaves out is always stated: grouping by newspaper stacks the 12
  largest and folds the rest into "Other (n)", and the attention matrix draws the
  24 most-mentioned places. The data table and the CSV keep every row.
- Shares of three or more groups get one panel each, on one shared scale.

### Verification

`mcpb/test/model-context.test.ts` checks the field allowlist, selected sentiment
pair, provenance, source sampling, UTF-8 bounds and exclusion of full bodies and
display arrays. `mcpb/test/context-sync.test.ts` checks serialization, coalescing,
deduplication, failures and teardown. The real-browser suite in
`mcpb/test/app.browser.test.mjs` covers host capability fallbacks, fullscreen,
the pending state, forced colours, automatic context and explicit selection
questions alongside the existing navigation and download flows, and plants a
`document.modelContext` holding a tool to check that the view neither reads it
nor advertises a `tools` capability (the WebMCP bridge stays off).
It also measures the rendered charts at 390 and 760 px (no label cut off by its
SVG or under 8 px), and checks the resize redraw, keyboard movement, focus after a
download and a failed query, and that an exported SVG parses as XML.
`mcpb/test/app/marks-redraw.mjs` covers Tab stops, row-wide targets, inert cells and
what a redraw keeps; `mcpb/test/charts.unit.test.ts` covers the chart rules above.
`mcpb/test/app/selection-export-host.mjs` covers the declared display modes, host-initiated versus
app-requested fullscreen, safe-area and container-height properties, and that a
late tool input never replaces a chart. `mcpb/test/view-contract.test.ts` checks
the typed dispatch at compile time (a renderer under the wrong tag fails `tsc`)
and at run time (unknown and inherited tags render nothing).
