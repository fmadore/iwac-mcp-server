# Changelog

What each release changed, newest first. Dates are tag dates. Each release's
full notes, which are also its GitHub Release body, live in
[docs/releases/](docs/releases/); releases before v3.5.2 are described in the
Git history and on the [releases page](https://github.com/fmadore/iwac-mcp-server/releases).
[docs/decisions.md](docs/decisions.md) records the decisions in force.

## 7.1.0 (2026-12-28)

**Panel consensus.** The answer and its chart tell a split panel from an article
too few models have read. Of the 6,252 articles without a consensus on polarity,
the panel is split on 1,835, and 4,417 have fewer than two votes; the chart
called all of them split. `coverage` gives both counts, for polarity and for
centrality.

**Charts.** Every chart shows the tool's note: the tag that was matched, what was
left out, the close stored values when nothing matched. A map coloured by polarity
names its model (`polarity_model`) and counts its grey points (`ungrouped`). A
lunar chart of shares says what they are shares of, and a comparison adds up the
cells that share a name.

**Uneven full text.** The warning now also comes with a keyword counted by place,
in the lexical metrics, in topics over time and in `compare`.

**What is left out.** Undated items missing from topic bands and lexical groups
are counted in the note. Items without a country, newspaper or topic form one
group instead of two.

**Concordance.** A page stops before it outgrows one answer: the longest measured
fell from 22,000 tokens to 13,000. `limit` gives the number of items on the page,
and a note says where to read on. Rows no longer carry `excerpts`, which repeated
`contexts`; the chart and the CSV still show the quotations.

**Refusals.** An alias made of accents alone matched the whole collection and is
now refused, as is a `min_prob` above 1. An exact filter that names an unknown or
retired model says so and lists the valid ones. Reading a resource gives the same
error messages as calling a tool.

**Exports.** BibTeX entries in one of seven languages carry `langid`, by which
biblatex hyphenates a title in its own language.

**Dependencies.** DuckDB's Node package 2.0.1-r.2 fixes many memory-safety faults,
and `@huggingface/tokenizers` 0.3.0 still matches the reference encoder. `hono`
4.13.28 closes an advisory in an adapter that this server does not use.
SECURITY.md lists the two that remain, both in development tools. The Docker image
has a newer Node 24 base. [Notes](docs/releases/v7.1.0.md).

## 7.0.0 (2026-12-24)

**Counts that change.** A keyword now reads the same fields in every tool: title,
tags, AI abstracts, tables of contents and public full text. Tags were left out
of the article search before, so totals rise, most of all for themes whose
articles have no public text: `laïcité` 301 to 616 articles, `zakat` 283 to 465,
`terrorisme` 1,178 to 2,660, `radicalisation` 103 to 914. Exports made with an
earlier version keep their own `analysis_version`; new ones say
`iwac-research-v4`.

**Finding sources.** A `subject` filter answers to any usual name of a tag
(`Tabaski`, `voile`, `COSIM`) and a `note` names the tag used; a keyword that is
also a tag points to it, and an empty answer suggests the tags that hold the
words typed or are spelled like them. Keyword searches are ordered by relevance
(`order`), with `sort` for newest or oldest first. Authors are found in either
name order, index names with or without a title (Cheikh, El Hadj, Président), and
`list_subjects` includes the event tags.

**Uneven full text.** Answers say when the share of readable articles differs too
much between countries, decades or newspapers for keyword counts to be compared.
`normalize_by` now returns `share_percent`, left out only where a month-by-month
answer by country or newspaper is too long to hold it. Rows carry `has_fulltext`,
and recordings `has_transcription`.

**Citations.** BibTeX and CSL-JSON exports name the journal of an article or
review (all 475 lacked it), the university of a thesis and the event of a talk,
and split an author's name where the index records the family name.

**Speed.** An accent-folded copy of the article and periodical text is kept in
memory (about 200 MB; `IWAC_TEXT_CACHE=false` turns it off). Keyword searches run
four times faster on articles and ten times faster on periodicals, and `search`
answers a question of ten words in under 2 seconds instead of 11 or more. The
HTTP server prepares the copy at start-up; the desktop server builds it at the
first keyword search and drops it after 15 idle minutes. A query that needs more
memory than the server allows says so, and how to narrow it.

**Answers that change shape.** `sentiment_model` appears once per list instead of
on every row; `search_coverage` appears in `search` only when a category was
missed; a concordance lists only the items whose text holds the word
(`listed_matches`); `media_url` no longer offers a picture of a disc as a
recording; `snapshot_id` also covers the authority index wherever tags or names
were read through it.

**Guidance.** The research guide is about half its former length, its figures and
tags were checked against the December 2026 data, and `fetch` opens it
(`skill://iwac-mcp/SKILL.md`) for clients that receive only tools. Its example
citation, which linked to another article, is corrected. The live test fails when
the guide names a tag the index no longer has. [Notes](docs/releases/v7.0.0.md).

## 6.10.0 (2026-12-22)

**Search.** `l'islam` and `l’islam`, `cœur` and `coeur` are now one spelling, in
keywords, filters, excerpts, vocabularies and place names; “ ” and « » quote a
phrase like `"`. Counts for a word with an apostrophe or œ rise accordingly.
References are also searched by their English abstract, and a keyword that holds
no search term is refused everywhere.

**Answers that say what they leave out.** Every capped `top_n` or `limit`, every
empty selection (with close stored values), every withheld full text and every
month bound a reference cannot honour is stated in `note`. Monthly series by
group fold their tail instead of overflowing the context, and
`get_semantic_map(color_by="subject")` gives an item one tag. `fetch` answers
`unavailable`, not `not_found`, when a category failed to load.
`get_topic_distribution` accepts `publications`. `explore_corpus` refuses
`comparison` outside `compare` and `link` outside the export modes.

**Downloads.** Any failed refresh serves the complete cached copy; transfers
time out on 60 s of silence instead of 15 minutes in all, and resume; a second
client waits for the first one's download.

**Charts.** Bar, column and run charts are drawn at the page's width instead of
scaled, and labels are measured in the reader's own font, so they stay readable
and whole on a phone. A matrix shrinks to fit, or scrolls under row labels that
stay in view; a comparison's yearly shares get a chart each on a narrow page.
Empty years keep their place on the axis. Each chart is one Tab stop with arrow
keys inside, and focus survives a redraw. Rankings use one hue; comparisons
have a legend. CSV files keep negative numbers numeric, and SVG files are valid
XML. [Notes](docs/releases/v6.10.0.md).

## 6.9.0 (2026-12-18)

MCP TypeScript SDK 2.6.0 (`@modelcontextprotocol/node` 2.1.3) and `ext-apps`
2.2.0. `SkillsExtension` moves from deprecated `attach()` to `McpServer`'s
`extensions` option; UI resources declare `_meta.ui.availableDisplayModes` and
`preferredDisplayMode` in both `resources/list` and `resources/read`;
`get_collection_stats` adds standard `_meta.ui.entrypoints` alongside
`"openai/ui"`; and chart views persist and restore view-local toggles via
`ui/set-view-state` / `hostContext.viewState`. Transitive `semver` moves to
7.8.6 (GHSA-rfgr-cjwv-66j6) and the runtime Docker image prunes inlined
`@opentelemetry`. Tools, arguments and results are unchanged.
[Notes](docs/releases/v6.9.0.md).

## 6.8.0 (2026-12-16)

Every result's `url` follows islam.zmo.de's new addresses (IWAC-SEO 1.9.0):
`https://islam.zmo.de/afrique_ouest/item/iwac-article-0000123`, named by the
record's IWAC identifier, or `…/afrique_ouest/item/<id>` for a record without
one, never `/s/`. The server derives it from the dataset's `identifier` and
`o:id` instead of reading the stored `iwac_url`, so it is right before and after
the dataset is regenerated. `fetch`, `get_similar_items` and `search` also take
an item URL, old or new, from either site, or a bare `iwac-…` identifier, and
`get_index_entry` returns that `url` in place of the raw `iwac_url`. Namespaced
ids (`articles:28576`) are unchanged. [Notes](docs/releases/v6.8.0.md).

## 6.7.1 (2026-12-15)

Semantic search on articles and publications works again with the dataset's
December re-embedding, which the corpus check had refused since 11 December.
Tools and results are unchanged. [Notes](docs/releases/v6.7.1.md).

## 6.7.0 (2026-12-08)

MCP TypeScript SDK 2.5.0. The new `IWAC_OPENTELEMETRY` setting, off by
default, records a span and a duration per request through an OpenTelemetry
SDK you register. SDK diagnostics go to stderr, never stdout, and tool results
are checked against their output schemas at build time. Tools and results are
unchanged. [Notes](docs/releases/v6.7.0.md).

## 6.6.1 (2026-12-07)

DuckDB 2.0.1, security fixes in indirect dependencies (`cross-spawn`,
`glob`, `minimatch`) and a refreshed Node 24 base image. Tools and results
are unchanged. [Notes](docs/releases/v6.6.1.md).

## 6.6.0 (2026-12-07)

Index entries and references carry `same_as`, their Wikidata, ORCID and
OpenAlex URLs, and `search_index` / `search_references` look a record up by
any of those ids or by DOI, bare or as a URL. [Notes](docs/releases/v6.6.0.md).

## 6.5.1 (2026-12-06)

Keyword sentiment distributions and corpus comparisons search the text once
instead of once per figure, `get_similar_items` no longer returns fewer
neighbours than clear `min_score`, chart views time out stalled queries and
open only web links, and cancelled semantic searches report as cancellations.
[Notes](docs/releases/v6.5.1.md).

## 6.5.0 (2026-11-30)

The `iwac_research` prompt follows the skill's three research paths (concise,
interview, report) instead of the retired brief/extended depths, with an
optional lens, and both prompts now embed the skill's own files as resources
rather than a paraphrase of them (#50). [Notes](docs/releases/v6.5.0.md).

## 6.4.0 (2026-11-27)

The research workflow now offers a concise answer, a guided interview or a
detailed report, with optional disciplinary lenses and a compact prompt for
local models. Cancelled aggregate queries release their temporary data, and
desktop packaging skips a redundant archive rewrite. [Notes](docs/releases/v6.4.0.md).

## 6.3.3 (2026-11-26)

Slimmer `iwac-mcp` skill for native Skills over MCP (−56% on `SKILL.md`, French
triggers and negative trigger), profile-aware deferred-tool capability hints in
handshake instructions, sharper BM25/regex descriptions for five index/stats
tools, Tool Search footprint reporting in CI, and updated Skills over MCP docs.
[Notes](docs/releases/v6.3.3.md).

## 6.3.2 (2026-11-25)

A lighter chart view (decoded script 497.7 to 382.9 KB), corrected skill and
prompt guidance for models, the SDK reading HTTP request bodies, CI and Docker
image fixes, one rule for reading source years, and an in-range security update
for `hono`. [Notes](docs/releases/v6.3.2.md).

## 6.3.1 (2026-11-25)

Bug fixes: the country polarity chart gives its scored denominator, lunar charts
keep zero-match groups and their grouping across calendar switches, shares keep
their decimals, every heatmap cell is reachable from the assistant's view tools,
a search during the encoder download says to retry, shutdown no longer leaves a
stale cache lock, and the private mirror no longer exempts loopback origins.
[Notes](docs/releases/v6.3.1.md).

## 6.3.0 (2026-11-24)

Fixes that change what a researcher gets back: `search` honours quoted phrases
and an empty quoted keyword is refused instead of selecting everything; topics on
`references` are identified by model as well as id (new exact field
`topic_model`); BibTeX keeps url and doi verbatim and CSL-JSON exports theses as
`thesis`; publication keyword pages fill their limit and full-text results carry
their url. [Notes](docs/releases/v6.3.0.md).

## 6.2.0 — 2026-11-20

Built for Claude's full-screen apps. The chart view gives Claude four tools to
work in it (read it, press its buttons, open a chart mark, load another chart),
the collection overview can be opened without a prompt and pinned to Claude's
sidebar, the charts keep a stable sandbox host over HTTP, and the semantic map
asks for full screen. [Notes](docs/releases/v6.2.0.md).

## 6.1.0 — 2026-11-18

Browser clients can reach the HTTP endpoint (CORS), which also serves an MCP
Server Card; DuckDB runs sandboxed; a call cut off during the first download
says so; the charts gain display modes, a pending state and host sizing.
[Notes](docs/releases/v6.1.0.md).

## 6.0.0 — 2026-11-02

Claude Haiku 5.5 joins the sentiment panel as its sixth model and becomes the
default reader, because it alone has read the newest arrivals (16,617 of 16,715
articles). The consensus moves to the `consensus_g2_*` columns and names its
panel fingerprint. [Notes](docs/releases/v6.0.0.md).

## 5.0.0 — 2026-10-29

One keyword rule for every search (every word must occur; quote a phrase;
`keyword_mode: "literal"` for the old match), strict inputs, coded errors,
instructions within 2,048 characters, compact provenance, linked whole-selection
exports, empty-result hints and suggestions, character-bounded pages, tool
profiles, attested releases, a digest-pinned image, Node 26 and conformance in
CI. [Notes](docs/releases/v5.0.0.md).

## 4.3.1 — 2026-10-27

SQL lambdas ready for DuckDB 2.0. [Notes](docs/releases/v4.3.1.md).

## 4.3.0

[Notes](docs/releases/v4.3.0.md).

## 4.2.0

[Notes](docs/releases/v4.2.0.md).

## 4.1.0

[Notes](docs/releases/v4.1.0.md).

## 4.0.1

[Notes](docs/releases/v4.0.1.md).

## 4.0.0

[Notes](docs/releases/v4.0.0.md).

## 3.9.0

[Notes](docs/releases/v3.9.0.md).

## 3.8.0

[Notes](docs/releases/v3.8.0.md).

## 3.7.0

[Notes](docs/releases/v3.7.0.md).

## 3.5.2

[Notes](docs/releases/v3.5.2.md).
