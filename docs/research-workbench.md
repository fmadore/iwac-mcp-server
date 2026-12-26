# Research workbench (introduced in v3.8)

The workbench connects an analytical selection to its source records. It uses the
same DuckDB corpus and self-contained MCP App as the existing tools. It added one
tool, `explore_corpus`, to what is now a set of 39 (four of them semantic search,
which an operator can turn off). No external chart service is required.

## Selections

`explore_corpus` accepts `subset`, `mode`, and a nested `selection`. It defaults
to article items, with 20 records per page. `limit` is 1–50; `offset` starts at 0.
Concordance applies a maximum of 20 records, or fewer when their contexts would
not fit one answer, and echoes the applied `limit`; advance by that returned size
so no records are skipped.
The same filter fields are available directly on the aggregate tools and on
article/publication search.

```json
{
  "mode": "items",
  "subset": "articles",
  "selection": {
    "country": "Benin",
    "date_from": "1990",
    "date_to": "2010",
    "exact": { "spatial": ["Cotonou"], "topic_id": ["12"] }
  }
}
```

- `keyword` requires every word (maximum 12) somewhere in the searchable text
  fields, accent-insensitively; a `"quoted phrase"` must occur as written. This
  is the rule of every IWAC search since 5.0.0. `keyword_mode: "literal"`
  matches the whole keyword as one substring, the default before 5.0.0;
  `keyword_mode: "all_terms"` splits on whitespace and ignores quotes.
- `keyword_aliases: ["variant", "other variant"]` explicitly ORs alternatives
  with the keyword, each matched as one literal phrase. It cannot be combined
  with `all_terms`.
- `subject` matches a complete pipe-separated subject tag. `newspaper` keeps its
  historical substring semantics. Use `exact.newspaper` for a complete title.
- `exact` intersects fields **and values within each field**. For example,
  `spatial: ["Cotonou", "Lomé"]` requires both tags. Supported fields are
  subject, spatial, author, language, country, country_raw, newspaper, topic_id, topic_model
  and min_prob. `topic_model` (the stored `lda_model_name`) goes with `topic_id` where a
  subset carries several LDA models: `references` has a French and an English model whose
  ids both start at 0, so an id alone selects two unrelated topics.
  `country_raw` matches a whole pipe-joined cell for coverage/comparison drilldowns;
  `country` requires individual pipe-separated country tags.
  Numeric topic/probability values are represented as strings in this map.
- `exact["polarity:<model>"]` selects an exact model label. Centrality and
  subjectivity accept the same syntax. `exact.scored_by` requires a polarity
  annotation from every listed model. Pairwise matrix navigation preserves the
  two selected model labels; the panel intersection remains separately reported.
- A filter absent from the chosen subset returns an error. No filter is silently
  ignored. Topic clicks use stable topic IDs, including when shortened labels
  collide. Place mentions and publication-country shading use separate keys.
- Date bounds must be complete, calendar-valid years, months, days or timestamps.
  Reversed bounds fail. Source dates with year/month precision denote intervals; shared workbench
  and aggregate filtering includes intervals that overlap the requested dates
  on every supported subset. Slash-separated source date ranges use the same rule. `hijri_month` and
  `hijri_year` use the corpus's precomputed calendar fields and reject unsupported
  subsets.

`mode: "aliases"` searches the authority index and returns its alternate titles.
It suggests variants; it does not automatically apply them. Read the authority
record and explicitly add chosen terms to `keyword_aliases`. Removing the list
restores the original literal query.

## Views and interpretation

| Mode / tool | Reading | Limits and denominator |
| --- | --- | --- |
| `items` | Paginated sources; click a title to read text and metadata | Stable stored-date/ID order; JSON/CSV describe the current page, not every match |
| `concordance` | Up to three body-text contexts per item whose text holds the keyword | Requires a keyword; `listed_matches` counts the items listed, and a note counts those matched by title, tag or abstract alone |
| `coverage` | Source × year heatmap: counts, body text, embeddings, annotations | Availability / collected records per cell; up to 400 populated cells, with omitted count |
| `compare` | Selection A and B on common category axes; source-reading buttons | Requires `comparison`; shares use each full base, including missing metadata; overlap is explicit; 40 combined categories |
| `attention` | Publication country × mentioned place | Articles/publications only; optional share of the origin's selected items; 200 populated pairs |
| `get_temporal_distribution` | Raw or normalized Gregorian/Hijri trends | `normalize_by: "scope"` divides by the collected items, `"searchable"` restricts numerator and denominator to available body text; `share_percent` gives the result per bucket |
| `get_sentiment_distribution` | Shared filters, chosen pair/scale, clickable agreement cells | Pair and panel populations are explicit; AI labels are annotations |
| `manifest`, `csl_json`, `bibtex` | Pageable corpus/citation exports through `explore_corpus` | 1–50 items per page, selected IDs/URLs and source provenance; missing bibliographic fields are not invented |
| `get_similar_items` | Cosine ranking and candidate chronology | Source plus its returned neighbours; a similarity score is not proof of a reprint |

Coverage's annotation count means at least one model has a polarity label.
Nonempty embeddings and available OCR are availability measures, not quality
certificates. Missing columns are disclosed in `metrics`; a blank heatmap cell
is not a historical zero. The collection does not establish a newspaper's complete
publication lifetime. Cropped cells and absent metadata cannot establish that an
event or source was absent.

Temporal denominators retain country, newspaper, Gregorian bounds and lunar
filters, including exact country/newspaper predicates. They remove thematic
predicates (keywords, subjects, spatial tags, topic assignments and model labels).
The result returns raw numerator distributions, `denominators`,
`denominator_filters` and `normalize_by`; the view and CSV expose both counts and
percentages. Grouped shares use separate bars rather than stacking unrelated
percentages. Grouped lunar counts use one panel per group.

Comparisons currently show country, newspaper and topic distributions where
those columns exist, plus text/embedding/scoring coverage. Their temporal
comparison uses one common denominator, every collected item in the union of the
two date windows; it returns raw counts, denominators, shares, and the disclosed
year cap. Missing, invalid and multiyear dates are labelled separately. Pipe-joined country
strings remain one category in comparison distributions. Attention splits country
and spatial tags and counts each item once per pair; its cells may therefore sum
to more than the number of items. Reference subject-country tags are deliberately
not treated as publication origins.

## Navigation and exports

Supporting hosts offer **Fullscreen / Exit fullscreen** for a larger research
view and **Ask about this selection** for an explicit follow-up question. The
question includes the view's current selection, so you can discuss an inspected
source or comparison directly. Fullscreen changes only the display.

When supported, navigation and view-option changes automatically share compact
filters, source IDs, counts, selected sentiment pair and provenance with the
assistant. A status below the view reports whether sharing succeeded. These
updates do not start a conversation turn. Shared context excludes source text
and dense chart data; abbreviated filters and source samples are marked. The
assistant must still retrieve and read sources before quoting them. The Ask
message includes its own snapshot when automatic sharing is unavailable or
fails. Host capabilities determine which controls appear.

Interactive marks preserve the existing selection and intersect the clicked
category. Back restores the previous payload and view options. Loading and tool
errors retain the current view; a late response cannot replace a newer selection.
SVG marks support Enter/Space activation and visible focus. Coverage, comparison,
attention and temporal views provide data tables.

Hosts advertising downloads receive CSV, JSON, and standalone SVG export actions.
CSV/SVG exports include a companion provenance JSON file. SVG exports include
all chart panels, legends, scope captions, caveats and their styles; JSON includes the reconstructed view data,
filters and interpretation notes. Hosts without download support still receive
normal tool results. Actual MCP-host rendering and download dialogs remain a
release acceptance check; the repository tests exercise the host protocol and
real DOM selectors and a narrow-viewport Chromium host harness, not a native host installation. Hosts
without open-link capability display a selectable canonical URL.

## Dataset provenance and cache behavior

Every successful tool response carries the full provenance record in
`_meta["islam.zmo.de/provenance"]`. The main `structuredContent` contract is
unchanged. The full record includes:

- a SHA-256 snapshot identifier derived from repository, requested revision and
  the content identities of the files actually loaded;
- subset file identities, access mode, load time and freshness status;
- applied tool arguments and analysis-method version;
- the embedding contract for semantic-query tools.

The model reads a compact summary in a separate last text block: the snapshot
identifier, requested revision, access mode, the subsets read, their freshness
when a subset was not verified against the Hub, and the embedding model for
semantic queries. The full record stays out of the conversation because it cost
more than the answer on multi-subset calls. Apps and exports read `_meta`, and
`iwac://datasets/{subset}` returns the full record for one subset on request.

`main` is a moving revision name, **not** a resolved commit. Exported file content
identities distinguish its snapshots. Set `IWAC_DATASET_REVISION` to a full Hub
commit SHA to request an immutable revision. Legacy offline files are hashed;
exports do not expose local cache paths or credentials.

Each tool request pins its subset files and schemas. Its counts, pages and
subqueries keep those files even if a background refresh replaces the shared
view. Separate tool calls, including successive pages, can still observe a newer
snapshot; compare their provenance or use a pinned revision for a multi-call
study.

Writers use an exclusive cache-directory lock, unique temporary files, verified
downloads, atomic manifest replacement and a complete previous-manifest backup.
Any failed refresh serves the complete cached copy; interrupted transfers resume, and
time out on 60 s of silence rather than on their length. An incomplete or damaged cache never falls back to globbing together content-named
shards from several generations. Plain pre-manifest caches remain supported.

**Old immutable generations are retained.** This prevents deletion beneath another
process or a pinned request and supports inspection of older exports. Disk use can
grow after refreshes. To reclaim space, stop every server using the directory,
archive any snapshots needed for reproducibility, then clear/rebuild that cache.
A crashed writer can leave `.iwac-write-lock`; remove it only after confirming its
owner has stopped. A live lock is never stolen merely because a download is slow: its
holder touches it every 5 s, and other processes wait for as long as it does.

Database concurrency is 16 active / 128 queued queries. PCA runs in worker threads
with two active / eight queued projections and an eight-entry generation-keyed
cache. Embedding requests allow four active / 16 queued calls and retain at most
128 completed query vectors in process memory. Queued waits have a 30-second
limit; tool requests have a 120-second deadline. Cancellation removes per-request queued work,
interrupts DuckDB calls and terminates a projection worker. Shared cache/index builds
and background refresh, including shared embedding provider requests, have a separate 15-minute deadline; cancelling one caller
stops its wait without cancelling work needed by other callers. Normal shutdown cancels
shared work and waits for lock/temporary-file cleanup; HTTP shutdown retains an
eight-second hard deadline. Freshness checks update
status even when the dataset content is unchanged. Identical in-flight embedding
queries share one provider request.

Authenticated `GET /metrics` reports active/queued database queries and p50/p95
latency over the last 256 tool calls, plus completed-call count. The existing
unauthenticated `/health` remains unchanged. Metrics describe the running process,
not an externally measured deployment latency guarantee.

## Precise dates, agreement and exports

Monthly Gregorian series exclude records without month precision. `dated_count`,
`imprecise_date_count`, `invalid_date_count` and `undated_count` disclose the
population instead of mixing bare years into month keys. Read counts and notes
before interpreting a sparse month as an absence.

`get_sentiment_distribution` accepts keyword, dates and exact selection filters.
With `model:"all"`, set `compare_models:["luna","qwen"]` and
`agreement_field:"polarity"|"centrality"|"subjectivity"`. The panel summary keeps
its all-model polarity intersection; the selected pair matrix includes only
articles with recognized labels from both models. Cohen's kappa includes the
non-ordinal `Non applicable` category; quadratic weighted kappa excludes it and
reports a separate `weighted_n`. Empty or degenerate marginal distributions have
undefined kappa. Agreement measures consistency, not accuracy or confidence.
A list of articles names the model behind its labels once, in `sentiment_model`.

`mode:"concordance"` returns separate left/match/right contexts and body-field
provenance. Original character offsets are included only when normalization has
not changed source positions. Items matched only by their metadata are counted in
a note rather than listed. JSON/CSV
exports retain these contexts; a context cap is not a count of all occurrences.

For exports, call `explore_corpus` with `mode:"manifest"`, `"csl_json"` or
`"bibtex"` and the same selection/limit/offset. Each bounded page includes record
IDs, canonical URLs, pagination and source provenance. Iterate explicitly and
compare snapshots; a single page is not the whole selected corpus. Bibliographic
exports use stored facts, leave unknown fields absent, and preserve uncertain
source dates rather than assigning invented precision.

`resources/read` on `iwac://datasets` lists subsets. The templated resource
`iwac://datasets/{subset}` returns the current schema, availability and provenance;
its cache TTL is zero because a live dataset can refresh independently of a build.

## Embedding contract

Since dataset revision `d834ab71` (2026-10-13) the public corpus's vectors are
EmbeddingGemma 2, and the server encodes queries with the same pinned ONNX
export in-process (see [mcpb/README.md](../mcpb/README.md#semantic-search)).
Changing only a query model is unsafe even when dimensions agree, so the
built-in contract does not trust names: before ranking, the query encoder must
reproduce a reference probe vector (cosine >= 0.999), and every loaded vector
column must agree with anchors measured on the corpus. Either check failing
refuses the search. Item-to-item retrieval computes cosine similarity explicitly.

A self-hosted OpenAI-compatible endpoint serving the same model can replace the
in-process encoder; the probe check applies to it unchanged:

```sh
IWAC_EMBEDDING_PROVIDER=local
IWAC_LOCAL_EMBEDDING_URL=http://127.0.0.1:8080/v1/embeddings
```

Set `IWAC_LOCAL_EMBEDDING_API_KEY` only if that endpoint requires it.

Another corpus, for instance a re-embedded private mirror, needs its own
contract. It is an operator declaration produced with that corpus's embedding
pipeline, pinned to one immutable dataset commit:

```sh
IWAC_EMBEDDING_PROVIDER=local
IWAC_DATASET_REVISION=<40-character-commit-sha>
IWAC_EMBEDDING_CONTRACT_FILE=/path/to/embedding-contract.json
```

```json
{
  "model": "your-corpus-model",
  "revision": "pinned-model-revision",
  "dimension": 768,
  "normalization": "unit-l2",
  "dataset_revision": "0000000000000000000000000000000000000000",
  "fields": { "articles": "embedding_OCR" },
  "query_prefix": "query: "
}
```

Replace the example revision with the actual corpus commit. Without a `probe`
and `anchors` (the shape `scripts/make-embedding-reference.py` writes for the
built-in contract) the endpoint is taken at its word: the compatibility API
cannot attest its weights. `query_prefix` supports models requiring retrieval
prefixes. Evaluate a model with held-out, researcher-authored French/English,
transliteration, sparse-coverage and difficult name queries before relying on it:

```sh
node scripts/evaluate-retrieval.mjs --judgments judgments.json --output evaluation.json --k 10
```

Judgments have shape `[{"query":"...","subset":"articles","relevant_ids":["101"]}]`.
The harness records recall, precision, nDCG, latency and provenance under the
configured provider. Compare providers on the same judgments and matching corpus
versions. No community research lens is fabricated here; consultation remains a
separate scholarly task.

## Offline similarity candidates

```sh
node scripts/reprint-candidates.mjs --input scoped-articles.parquet --output candidates.json \
  --threshold 0.97 --max-items 2000 --max-pairs 10000
```

Cosines in the EmbeddingGemma 2 space run high (unrelated articles ~0.7), so
Gemini-era thresholds do not transfer. Upstream calibration against lexical
overlap puts likely near-duplicates at 0.97 (94% lexically confirmed on held-out
pairs), the default here; 0.91 is its recall-oriented prefilter, which finds
more reprints at the price of many more pairs to read.

This script normalizes valid vectors, computes exact cosine pairs, retains every
source in the resulting connected components, and exports chronological metadata,
pair scores and the input file hash. It refuses inputs above its work limit and
refuses to write a misleading partial result when the pair cap is exceeded.
Use a scoped shard with id/title/date/newspaper and the requested embedding column.
Connected components are candidates for close reading; transitive membership and
threshold scores do not establish copying or a transmission direction.
