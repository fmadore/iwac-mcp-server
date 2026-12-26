// Dependency-free payload types and identifiers shared by server and browser.
//
// These are two separate bundles, `src/index.ts` (node) and `src/app/charts.ts`
// (browser, IIFE), and neither may import the other's tree: the app would drag
// in DuckDB, the server would drag in the DOM. This module has no imports at
// all, so both can depend on it without pulling anything behind it. Compare
// `UI_MIME_TYPE` in tools/appUi.ts, which is duplicated and kept honest by a
// test because the value it mirrors lives in a devDependency.

/**
 * The server tools that draw in the chart view (their `_meta.ui.resourceUri`
 * names a `ui://iwac/` resource). With `fetch`, whose result opens a source in
 * the reader, they are the only tools the view's `show_result` accepts, so the
 * model cannot spend a call on a tool that has nothing to show. A protocol test
 * checks the list against the tools the server actually declares.
 */
export const VIEW_TOOLS = [
  "explore_corpus",
  "get_collection_stats",
  "get_cooccurrence",
  "get_country_comparison",
  "get_field_distribution",
  "get_lexical_metrics",
  "get_newspaper_stats",
  "get_place_distribution",
  "get_semantic_map",
  "get_sentiment_distribution",
  "get_similar_items",
  "get_temporal_distribution",
  "get_topic_distribution",
  "list_periodicals",
] as const;

/**
 * `_meta` key on a tool RESULT under which chart-only data travels.
 *
 * MCP Apps hands the view the whole `CallToolResult` (the spec types the
 * tool-result notification's params as `CallToolResult`, `_meta` included),
 * while the model reads only `content` and `structuredContent`. That asymmetry
 * is a channel: data a chart needs but a model cannot use (per-point scatter
 * coordinates, a per-year-per-topic matrix) can ride here instead of being
 * billed to every conversation that triggers the chart.
 *
 * The name follows the spec's `<prefix>/<name>` form on a domain we control.
 * `modelcontextprotocol.io/` and `mcp.dev/` are reserved; `islam.zmo.de` is the
 * collection's own host.
 *
 * Rule for what may travel here: ONLY data that is redundant for reasoning.
 * Anything the model would need in order to answer the question the user
 * actually asked stays in `structuredContent`, in summarised form if the raw
 * series is too big. A host without MCP Apps shows the user no chart, so
 * whatever moves here is invisible to them: it must never be the answer.
 */
export const VIEW_DATA_META_KEY = "islam.zmo.de/viewData";

export const VIEW = {
  records: "records",
  reader: "reader",
  coverage: "coverage",
  comparison: "comparison",
  attention: "attention",
  aliases: "aliases",
  temporal: "temporal",
  // The lunar cycle is a different SHAPE, not just a different calendar: twelve
  // fixed named categories with a meaningful baseline, where `temporal` plots an
  // open-ended time series. Hijri year/month buckets stay on `temporal`.
  lunar: "lunar",
  periodicals: "periodicals",
  countries: "countries",
  newspapers: "newspapers",
  sentiment: "sentiment",
  collection: "collection",
  topics: "topics",
  field: "field",
  cooccurrence: "cooccurrence",
  lexical: "lexical",
  places: "places",
  semanticMap: "semanticMap",
  similar: "similar",
} as const;

export type ViewName = (typeof VIEW)[keyof typeof VIEW];

export function isViewName(value: string): value is ViewName {
  return Object.hasOwn(VIEW, value);
}

export interface ChartPayloadBase {
  view?: string;
  error?: string;
  note?: string;
}

/** Untrusted/partial host payload before selecting a renderer. */
export interface BasePayload extends ChartPayloadBase {
  [key: string]: unknown;
}

// A type alias, not an interface: tool payloads typed by an `outputSchema`
// hold it where the schema says `z.looseObject({})`, an index-signature
// type, which TypeScript lets an alias satisfy but not an interface.
export type Coverage = {
  with_fulltext?: number;
  total?: number;
  percent?: number;
};

export interface CollectionPayload extends ChartPayloadBase {
  collection_name?: string;
  subset_counts?: Record<string, number>;
  failed_subsets?: string[];
  total_records?: number;
  fulltext_coverage?: Record<string, Coverage>;
  fulltext_note?: string;
  articles_by_country?: Record<string, number>;
  /** Percent of articles with full text, by country and by decade. */
  article_fulltext_percent?: { by_country?: Record<string, number>; by_decade?: Record<string, number> };
  newspaper_count?: number;
  date_range?: { earliest?: string; latest?: string };
}

export interface Pair {
  a?: string;
  b?: string;
  count?: number;
}

export interface CooccurrencePayload extends ChartPayloadBase {
  subset?: string;
  field?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  values?: { value?: string; count?: number }[];
  matrix?: number[][];
  top_pairs?: Pair[];
}

export interface Country {
  country?: string;
  article_count?: number;
  fulltext_percent?: number;
  newspaper_count?: number;
  date_range?: { earliest?: string; latest?: string };
  polarity?: Record<string, number>;
}

export interface CountriesPayload extends ChartPayloadBase {
  total_countries?: number;
  /** Which panel model produced the polarity buckets; each panel member scored its own set of articles. */
  polarity_model?: string;
  countries?: Country[];
}

export interface FieldValue {
  value?: string;
  count?: number;
}

export interface FieldPayload extends ChartPayloadBase {
  subset?: string;
  field?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  items_with_value?: number;
  distinct_values?: number;
  values?: FieldValue[];
  other_values?: number;
  coverage_by_year?: Record<string, { total?: number; with_value?: number }>;
}

export interface LexicalGroup {
  group?: string;
  items?: number;
  readability_avg?: number;
  readability_median?: number;
  readability_n?: number;
  mattr_avg?: number;
  mattr_median?: number;
  words_avg?: number;
  words_median?: number;
}

export interface LexicalPayload extends ChartPayloadBase {
  group_by?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  groups?: LexicalGroup[];
  metrics?: Record<string, { label?: string; higher_is?: string; range?: string }>;
  readability_excluded?: number;
}

export interface LunarPayload extends TemporalPayload {
  imprecise_date_count?: number;
  invalid_date_count?: number;
  month_labels?: Record<string, string>;
}

export interface Newspaper {
  newspaper?: string;
  country?: string;
  article_count?: number;
  fulltext_percent?: number;
  earliest_date?: string;
  latest_date?: string;
}

export interface NewspapersPayload extends ChartPayloadBase {
  country_filter?: string;
  total_newspapers?: number;
  total_articles?: number;
  newspapers?: Newspaper[];
}

export interface Periodical {
  newspaper?: string;
  country?: string;
  issue_count?: number;
  earliest_year?: number;
  latest_year?: number;
}

export interface PeriodicalsPayload extends ChartPayloadBase {
  country_filter?: string;
  total_periodicals?: number;
  periodicals?: Periodical[];
}

export interface Place {
  place?: string;
  count?: number;
  lat?: number;
  lng?: number;
}

export interface PlacesPayload extends ChartPayloadBase {
  subset?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  items_with_place?: number;
  items_by_country?: Record<string, number>;
  places?: Place[];
  ungeocoded?: { place?: string; count?: number }[];
  ungeocoded_mentions?: number;
}

export interface SemanticPoint {
  id?: string;
  title?: string;
  group?: string;
  x?: number;
  y?: number;
}

export interface SemanticMapPayload extends ChartPayloadBase {
  groups?: Record<string, number>;
  subset?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  projected?: number;
  color_by?: string;
  /** The model whose labels colour the points, when they are coloured by polarity. */
  polarity_model?: string;
  /** Projected items without a `color_by` value, which `groups` cannot count. */
  ungrouped?: number;
  explained_variance?: number[];
  points?: SemanticPoint[];
}

export interface Subjectivity {
  scale?: string;
  /** Derived by ranking the labels 1-5, not a stored score — hence the name. */
  mean_rank?: number;
  median_rank?: number;
  rank_scale?: string;
  scored?: number;
  unscored?: number;
  distribution?: Record<string, number>;
  caveat?: string;
}

export interface MedianRank {
  scale?: string;
  scored?: number;
  mean?: number;
  median?: number;
  distribution?: Record<string, number>;
  note?: string;
  caveat?: string;
}

// A type alias, not an interface: tool payloads typed by an `outputSchema`
// hold it where the schema says `z.looseObject({})`, an index-signature
// type, which TypeScript lets an alias satisfy but not an interface.
export type ModelBlock = {
  polarity_distribution?: Record<string, number>;
  centrality_distribution?: Record<string, number>;
  /** Consensus only: subjectivity arrives as a float median, never as labels. */
  subjectivity_median_rank?: MedianRank;
  disputed?: Record<string, number | string>;
  /** Consensus only: panel-and-rule fingerprint → rows it produced. */
  instrument_ids?: Record<string, number>;
  note?: string;
  /** Per-scale scored counts. The distributions drop their unscored key, so a
   * model that answered fewer articles is invisible without this. */
  coverage?: Record<string, number>;
  model_caveat?: string;
  subjectivity?: Subjectivity;
};

export interface SentimentPayload extends ChartPayloadBase, ModelBlock {
  model?: string;
  total_articles?: number;
  filters?: Record<string, unknown>;
  models?: string[];
  by_model?: Record<string, ModelBlock>;
  agreement?: {
    field?: string;
    scored_by_all?: number;
    unanimous?: number;
    unanimous_percent?: number;
    pairwise?: Record<string, number>;
    base?: string;
    base_caveats?: Record<string, string>;
  };
  agreement_matrix?: {
    rows?: string;
    cols?: string;
    field?: "polarity" | "centrality" | "subjectivity";
    counts?: Record<string, Record<string, number>>;
    matched_articles?: number;
    common_scored?: number;
    excluded_articles?: number;
    agreements?: number;
    agreement_percent?: number | null;
    kappa?: number | null;
    weighted_kappa?: number | null;
    weighted_n?: number;
    notes?: string[];
  };
  consensus?: ModelBlock;
}

export interface Neighbour {
  id?: string;
  title?: string;
  score?: number;
  newspaper?: string;
  pub_date?: string;
  country?: string;
  url?: string;
}

export interface SimilarPayload extends ChartPayloadBase {
  subset?: string;
  source?: Neighbour;
  neighbours?: Neighbour[];
  /** "related_articles" | "live" | "related_articles+live": the ranking the list came from. */
  neighbours_source?: string;
  /** How many leading neighbours come from the published list; the live ones follow. */
  stored_count?: number;
}

export interface TemporalPayload extends ChartPayloadBase {
  normalize_by?: string;
  denominators?: Record<string, Record<string, number>>;
  denominator_filters?: Record<string, unknown>;
  subset?: string;
  granularity?: string;
  calendar?: string;
  group_by?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  dated_count?: number;
  undated_count?: number;
  imprecise_date_count?: number;
  invalid_date_count?: number;
  distribution?: Record<string, number>;
  distribution_by_group?: Record<string, Record<string, number>>;
}

export interface Topic {
  topic_id?: number;
  /** Set when the result spans several LDA models, whose ids overlap. */
  topic_model?: string;
  label?: string;
  count?: number;
  avg_prob?: number;
}

export interface TopicsPayload extends ChartPayloadBase {
  span?: string[];
  trend_by_topic?: Record<
    string,
    { total: number; first: string; last: string; peak_year: string; peak_count: number; median_year: string }
  >;
  subset?: string;
  filters?: Record<string, unknown>;
  total_matches?: number;
  classified?: number;
  topics?: Topic[];
  periods?: string[];
  series_by_topic?: Record<string, Record<string, number>>;
}

/** New workbench destinations have required envelopes, independently of their
 * compact MCP wire schemas. SQL-specific row fields remain extensible. */
export interface ResearchPayload<R extends Record<string, unknown> = Record<string, unknown>> extends ChartPayloadBase {
  subset: string;
  filters: Record<string, unknown>;
  rows: R[];
  total_matches: number;
}
/** UTF-16 units of text a concordance context keeps on each side of its match. */
export const CONTEXT_CHARS = 200;

export interface ConcordanceContext {
  term: string;
  match: string;
  /** Absent, like every empty value, when the match opens or closes the text. */
  left?: string;
  right?: string;
  /** UTF-16 offsets into the stored body; absent if normalization changed it. */
  start?: number;
  end?: number;
  offset_unit?: "utf16";
}
export interface RecordRow extends Record<string, unknown> {
  id?: string;
  title?: string;
  date?: string;
  country?: string;
  newspaper?: string;
  url?: string;
  alternate_titles?: string;
  matched_terms?: string[];
  match_count?: number;
  contexts?: ConcordanceContext[];
  source_field?: string;
  source_text_sha256?: string;
  source_offsets_available?: boolean;
}
export interface RecordsPayload extends ResearchPayload<RecordRow> {
  mode?: string;
  /** Concordance: how many of `total_matches` have the keyword in their text, the ones it pages through. */
  listed_matches?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
  /** A page export carries `content`; a linked export carries the `uri` of the
   * `iwac://export/…` resource that holds the whole selection instead. */
  export?: { format: string; mime_type: string; filename: string; content?: string; uri?: string; items?: number; manifest?: unknown };
}
export interface CoverageRow extends Record<string, unknown> {
  source: string;
  year: string;
  total: number;
  fulltext?: number | null;
  embedded?: number | null;
  scored?: number | null;
}
export interface CoveragePayload extends ResearchPayload<CoverageRow> {
  source_field: string;
  source_exact_field?: string;
  metrics?: Record<string, unknown>;
  omitted_cells?: number;
}
export interface ComparisonRow extends Record<string, unknown> {
  selection: string;
  field: string;
  value: string;
  count: number;
  share: number;
}
export interface ComparisonSelection {
  label: string;
  filters: Record<string, unknown>;
  total: number;
  fulltext?: number | null;
  embedded?: number | null;
  scored?: number | null;
}
export interface ComparisonPayload extends ResearchPayload<ComparisonRow> {
  selections: ComparisonSelection[];
  overlap: number;
  omitted_cells?: number;
  temporal?: {
    rows: { selection: string; year: string; count: number; denominator: number; share: number }[];
    normalize_by: "corpus";
    omitted_years: number;
    note: string;
  };
}
export interface AttentionRow extends Record<string, unknown> {
  origin: string;
  destination: string;
  count: number;
  denominator: number;
}
export interface AttentionPayload extends ResearchPayload<AttentionRow> {
  omitted_cells?: number;
}
export interface ReaderPayload extends ChartPayloadBase {
  id: string;
  title: string;
  text: string;
  url: string;
  metadata?: Record<string, unknown>;
  text_source?: string;
  text_truncated?: boolean;
}

/** Reconstructed chart payloads; dense fields may arrive through result _meta. */
export interface ChartPayloads {
  records: RecordsPayload;
  reader: ReaderPayload;
  coverage: CoveragePayload;
  comparison: ComparisonPayload;
  attention: AttentionPayload;
  aliases: RecordsPayload;
  collection: CollectionPayload;
  cooccurrence: CooccurrencePayload;
  countries: CountriesPayload;
  field: FieldPayload;
  lexical: LexicalPayload;
  lunar: LunarPayload;
  newspapers: NewspapersPayload;
  periodicals: PeriodicalsPayload;
  places: PlacesPayload;
  semanticMap: SemanticMapPayload;
  sentiment: SentimentPayload;
  similar: SimilarPayload;
  temporal: TemporalPayload;
  topics: TopicsPayload;
}

/** Fields sent exclusively to the chart when a tool returns a model summary. */
export interface ChartOnlyData {
  topics: Pick<TopicsPayload, "periods" | "series_by_topic">;
  semanticMap: Pick<SemanticMapPayload, "points">;
}

export type ChartPayload<K extends ViewName> = ChartPayloads[K] & { view: K };
export type ChartModelPayload<K extends keyof ChartOnlyData> = Omit<ChartPayload<K>, keyof ChartOnlyData[K]> & {
  [P in keyof ChartOnlyData[K]]?: never;
};
