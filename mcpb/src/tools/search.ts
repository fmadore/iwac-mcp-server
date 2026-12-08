// Unified `search` + `fetch` tools implementing the OpenAI Deep Research
// connector contract (https://developers.openai.com/api/docs/mcp):
//
//   search({ query })  ->  { results: [ { id, title, url } ] }
//   fetch({ id })      ->  { id, title, text, url, metadata }
//
// `id` is namespaced as "<subset>:<o:id>" (e.g. "articles:28576") so `fetch`
// can route back to the right subset. These are registered for ALL clients —
// they are the entry point for skill-less clients (ChatGPT) and a convenient
// cross-subset shortcut for everyone else; the richer search_*/get_* tools
// remain available for filtered queries.
import { z } from "zod";
import { ensureView, getById, q, query, viewName, type Bindable } from "../db.js";
import { ALL_SUBSETS, type Subset } from "../config.js";
import { isDatasetAccessError } from "../hf.js";
import { itemAt } from "../checked.js";
import {
  capText,
  colsFor,
  continueMessage,
  errorResult,
  escapeLike,
  FAST_TEXT_COLS,
  foldedLike,
  HAS_HEAVY_TEXT,
  itemUrl,
  keywordTerms,
  limitWarning,
  MAX_KEYWORD_TERMS,
  pageText,
  resolveLimit,
  structuredResult,
  TEXT_COLS,
  TITLE_COL,
  toolMeta,
  type Server,
} from "./_shared.js";

// Subsets the unified `search` spans, in result-interleave priority order.
const SEARCH_SUBSETS: Subset[] = [
  "articles",
  "publications",
  "references",
  "documents",
  "index",
  "audiovisual",
  "images",
];

/** Shortest token the tokenizer keeps. One-character words carry no signal as a
 * substring (every OCR blob contains "a") and would match the whole corpus. */
const MIN_TOKEN_CHARS = 2;

/**
 * Split a query into the tokens that will actually be matched. Exported so the
 * tool can REFUSE a query that tokenizes to nothing instead of returning an
 * empty result set: `search("a")` and `search("zzzznotaterm")` used to be
 * byte-identical, and one of them means "your query was discarded" while the
 * other means "this term is unattested in the collection".
 */
export function tokenize(queryStr: string): string[] {
  // The same keyword rule as every other tool (D7): a "quoted phrase" is one
  // term matched as written, not two tokens with the quotes bound in.
  return keywordTerms(queryStr).filter((t) => t.length >= MIN_TOKEN_CHARS);
}

/**
 * Build an accent/case-insensitive predicate requiring EVERY query token to
 * appear in at least one of `cols` (tokens AND-ed, columns OR-ed), pushing the
 * bind params in lockstep. This is the crucial difference from the single-value
 * `keyword` filters: a multi-word query like "pèlerinage Mecque" matches items
 * that contain both words anywhere, rather than the literal phrase (which would
 * silently return nothing). Returns false when no usable column/token remains.
 * Exported for unit tests (pure: only appends to the passed arrays).
 */
export function tokenizedWhere(
  schema: Set<string>,
  cols: string[],
  queryStr: string,
  where: string[],
  params: Bindable[],
): boolean {
  const present = cols.filter((c) => schema.has(c));
  if (!present.length) return false;
  const tokens = tokenize(queryStr);
  if (!tokens.length) return false;
  for (const token of tokens) {
    where.push(`(${present.map((c) => foldedLike(q(c))).join(" OR ")})`);
    for (let i = 0; i < present.length; i++) params.push(`%${escapeLike(token)}%`);
  }
  return true;
}

interface Hit {
  id: string;
  title: string;
  url: string;
  category: Subset;
}

/** One subset's contribution, distinguishing "no matches" from "not searchable
 * here" — a subset whose text columns are all missing from this dataset revision
 * is a coverage hole, not evidence of absence. */
interface SubsetHits {
  hits: Hit[];
  searchable: boolean;
}

async function searchSubset(subset: Subset, queryStr: string, limit: number, cols: string[]): Promise<SubsetHits> {
  const schema = await ensureView(subset);
  const titleCol = TITLE_COL[subset];
  if (!schema.has("o:id") || !schema.has(titleCol)) return { hits: [], searchable: false };

  const where: string[] = [];
  const params: Bindable[] = [];
  if (!tokenizedWhere(schema, cols, queryStr, where, params)) return { hits: [], searchable: false };

  // Rank: most-referenced authority entries first, otherwise newest first. The
  // id breaks ties, so a query returns the same items every time it is run.
  const orderBy = schema.has("frequency")
    ? `ORDER BY frequency DESC NULLS LAST, "o:id"`
    : schema.has("pub_date")
      ? `ORDER BY pub_date DESC NULLS LAST, "o:id"`
      : `ORDER BY "o:id"`;
  // `iwac_url` is selected when present but never required: the id alone yields
  // the canonical page (itemUrl), and a blank url costs the caller a citation.
  const urlSel = schema.has("iwac_url") ? "iwac_url" : "NULL";
  const rows = await query(
    `SELECT CAST("o:id" AS VARCHAR) AS id, ${q(titleCol)} AS title, ${urlSel} AS url ` +
      `FROM ${viewName(subset)} WHERE ${where.join(" AND ")} ${orderBy} LIMIT ${limit}`,
    params,
  );
  const hits = rows.map((r) => {
    const localId = String(r.id);
    return { id: `${subset}:${localId}`, ...citable(subset, localId, r.title, r.url), category: subset };
  });
  return { hits, searchable: true };
}

/**
 * A title and url that are never blank. ChatGPT only builds a citation when
 * `url` is a non-empty string, and the result compaction drops empty strings,
 * so an item with a blank `iwac_url` would come back uncitable for no good
 * reason: fall back to the derivable canonical page and a stable placeholder.
 */
function citable(subset: Subset, localId: string, title: unknown, url: unknown): { title: string; url: string } {
  const t = typeof title === "string" ? title.trim() : String(title ?? "").trim();
  const u = typeof url === "string" ? url.trim() : "";
  return { title: t || `Untitled ${subset} item ${localId}`, url: u || itemUrl(localId) };
}

/** Round-robin interleave so every subset is represented, not just the largest.
 * Exported for unit tests (pure). */
export function interleave(lists: Hit[][], limit: number): Hit[] {
  const out: Hit[] = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max && out.length < limit; i++) {
    for (const list of lists) {
      const hit = list[i];
      if (hit !== undefined) {
        out.push(hit);
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

/** Type guard justifying the string → Subset narrowing in `fetch`. */
function isSubset(s: string): s is Subset {
  return (ALL_SUBSETS as string[]).includes(s);
}

/**
 * Human-readable names for the dataset columns `search` matches on. Only the
 * ones that need renaming for a reader; anything absent falls through to the raw
 * column name, so a new entry in TEXT_COLS degrades to something readable rather
 * than silently vanishing from the ranking note.
 */
const COL_LABELS: Record<string, string> = {
  Titre: "title",
  "Titre alternatif": "alternate names",
  Description: "description",
  OCR: "OCR",
  descriptionAI: "AI description",
  tableOfContents: "table of contents",
  spatial: "places",
};

/**
 * Per-subset label overrides, for columns the tool descriptions name differently
 * depending on the subset: `descriptionAI` is the "AI abstract" on articles
 * (see search_articles / get_article) but the "AI description" everywhere else.
 */
const SUBSET_COL_LABELS: Partial<Record<Subset, Record<string, string>>> = {
  articles: { descriptionAI: "AI abstract" },
};

/**
 * Honest description of how `search` orders results — there is no relevance
 * score, so we document the actual mechanics (which fields are matched, the
 * round-robin interleave, the per-category tiebreak) rather than inventing one.
 * Returned as the response's `ranking` field so scholarly users can judge the order.
 *
 * The matched-field list is DERIVED from TEXT_COLS rather than restated in
 * prose: the hand-written version had drifted (it claimed audiovisual matched
 * only the AI description, omitting the six metadata columns that actually
 * match, and omitted the index's alternate names — the columns that make
 * "Dahomey" find "Bénin"). Adding a column to TEXT_COLS now updates this note.
 */
const label = (s: Subset, c: string) => SUBSET_COL_LABELS[s]?.[c] ?? COL_LABELS[c] ?? c;

/** Columns matched in the fast first pass, per subset (title always included). */
const FAST_FIELDS = SEARCH_SUBSETS.map(
  (s) =>
    `${s}: title${FAST_TEXT_COLS[s]
      .filter((c) => c !== TITLE_COL[s])
      .map((c) => ` + ${label(s, c)}`)
      .join("")}`,
).join("; ");

/** Columns added only by the deep pass (the `heavy` full-text blobs). */
const DEEP_FIELDS = SEARCH_SUBSETS.filter((s) => HAS_HEAVY_TEXT[s])
  .map(
    (s) =>
      `${s}: ${TEXT_COLS[s]
        .filter((c) => !FAST_TEXT_COLS[s].includes(c))
        .map((c) => label(s, c))
        .join(" + ")}`,
  )
  .join("; ");

const RANKING_NOTE =
  "Accent/case-insensitive substring match, in two passes. Pass 1 matches curated metadata only (" +
  `${FAST_FIELDS}). When that fills fewer results than the requested limit, pass 2 additionally scans the ` +
  `full text (${DEEP_FIELDS}) and appends what it finds. So a common term is answered from titles and ` +
  "abstracts, and only a rare one pays for the full-text scan; `deep_scan` in the response says which " +
  "happened. Results are interleaved round-robin across categories so each is represented; within a " +
  "category, metadata matches precede full-text-only matches, index entries are ordered by collection " +
  "frequency, and dated items newest-first. There is no numeric relevance score, and this is a discovery " +
  "entry point, not a census — for exhaustive full-text counts use the search_* tools or " +
  "get_temporal_distribution.";

/** Full-text tools to recommend in `fetch` when an item's text is truncated. */
const FULLTEXT_TOOL: Partial<Record<Subset, { tool: string; idParam: string }>> = {
  articles: { tool: "get_article", idParam: "article_id" },
  publications: { tool: "get_publication_fulltext", idParam: "publication_id" },
  documents: { tool: "get_document", idParam: "document_id" },
  audiovisual: { tool: "get_audiovisual", idParam: "audiovisual_id" },
};

// Output schemas for the ChatGPT (apps / deep research) contract: the result
// object must be returned BOTH as structuredContent and as the same JSON string
// in the content block. Row/metadata objects are loose because the visible
// columns legitimately vary with the dataset revision (selectList drops absent
// columns) — a strict schema would turn a dataset refresh into a runtime error.
// `title`/`url` are optional because the result compaction drops empty-string
// fields — a rare untitled item must not turn into a validation throw.
const SEARCH_OUTPUT = z.object({
  results: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string().optional(),
      url: z.string().optional(),
      category: z.string(),
    }),
  ),
  count: z.number().int(),
  limit: z.number().int(),
  ranking: z.string(),
  deep_scan: z.boolean(),
  search_coverage: z.record(z.string(), z.looseObject({})).optional(),
  unavailable_categories: z.array(z.string()).optional(),
  coverage_warning: z.string().optional(),
  requested_limit: z.number().int().optional(),
  limit_warning: z.string().optional(),
});

const FETCH_OUTPUT = z.object({
  id: z.string(),
  title: z.string().optional(),
  text: z.string(),
  url: z.string().optional(),
  category: z.string(),
  metadata: z.looseObject({}),
  text_truncated: z.boolean().optional(),
  /** Set only when `text` is the item's description rather than its body column. */
  text_source: z.string().optional(),
  recommended_tool: z.string().optional(),
  recommended_usage: z.looseObject({}).optional(),
});

export function registerSearchTools(server: Server): void {
  // === search (OpenAI Deep Research contract) ==============================
  server.registerTool(
    "search",
    {
      ...toolMeta("Search IWAC"),
      description:
        "Search the Islam West Africa Collection across newspaper articles, Islamic publications, archival " +
        "documents, academic references, audiovisual recordings, photographs, and the authority index " +
        "(persons/places/organisations/events/subjects). " +
        "Pass ONE concept or name — e.g. 'Tijaniyya', 'laïcité', 'Sheikh Gumi', 'pèlerinage'. Matching is accent- " +
        "and case-insensitive; a multi-word query requires every word to appear somewhere in the item, so prefer a " +
        "single concept per call. Press, publications, documents and index are in French, so French terms are what match " +
        "them. Academic references are multilingual (French and English titles/abstracts); metadata/filter labels are French. Islamic terms appear in French transliteration (Tabaski not 'Eid al-Adha', charia " +
        "not 'sharia', Maouloud not 'Mawlid'). Returns {results:[{id,title,url,category}], ranking}; each result's " +
        "`category` names its subset and the `ranking` field documents the ordering. Pass an id to `fetch` to read " +
        "the full text. For filtered queries (by country, date, or newspaper) use the search_* tools instead.",
      inputSchema: z.strictObject({
        query: z
          .string()
          .min(1)
          .describe(
            "One concept, name, or short phrase; use French concept terms for primary sources, and French/English terms for references",
          ),
        limit: z.number().int().optional().describe("Max results across all categories. Default 20, max 50."),
      }),
      outputSchema: SEARCH_OUTPUT,
    },
    async ({ query: queryStr, limit }) => {
      const cap = resolveLimit(limit, 20, 50);

      // A query that tokenizes to nothing was never run. Returning {count: 0}
      // for it would be indistinguishable from a genuine absence — the exact
      // confusion validateEnum exists to prevent — so refuse it as a
      // self-correctable tool error instead.
      const tokens = tokenize(queryStr);
      if (tokens.length > MAX_KEYWORD_TERMS) {
        return errorResult({
          error: `Query '${queryStr.slice(0, 80)}' matches at most ${MAX_KEYWORD_TERMS} terms; quote a phrase or narrow it`,
        });
      }
      if (tokens.length === 0) {
        return errorResult({
          error:
            `Query '${queryStr}' has no usable search term: every word is shorter than ${MIN_TOKEN_CHARS} ` +
            "characters, so NOTHING was searched. This is an unrunnable query, not an empty collection.",
          hint: "Pass a full concept word or name, e.g. 'Tijaniyya', 'laïcité', 'Sheikh Gumi'.",
        });
      }

      // Per-subset failure isolation. A subset's first query downloads its
      // parquet, so one Hugging Face hiccup used to reject the whole Promise.all
      // and fail `search` outright — the entry-point tool for skill-less clients
      // — even with the other subsets cached and queryable. Degrade to the
      // healthy subsets instead, and NAME the missing ones: a search silently
      // missing a category reads as "nothing there", the same silent-zero trap
      // validateEnum exists to prevent. Mirrors get_collection_stats'
      // failed_subsets fan-out.
      const runPass = (cols: (s: Subset) => string[], only?: (s: Subset) => boolean) =>
        Promise.all(
          SEARCH_SUBSETS.map(async (subset) => {
            if (only && !only(subset)) return { subset, hits: [] as Hit[], ok: true, searchable: true };
            try {
              const { hits, searchable } = await searchSubset(subset, queryStr, cap.value, cols(subset));
              return { subset, hits, ok: true, searchable };
            } catch (err) {
              console.error(`[iwac] search: subset ${subset} unavailable — ${(err as Error).message}`);
              return { subset, hits: [] as Hit[], ok: false, searchable: false, err };
            }
          }),
        );

      // Pass 1: curated metadata only (~150 ms across all subsets).
      const fast = await runPass((s) => FAST_TEXT_COLS[s]);
      const unavailable = fast.filter((r) => !r.ok).map((r) => r.subset);
      // Every subset down is a failure, not an empty result set: returning
      // {count: 0} there would present a total outage as "no matches found".
      if (unavailable.length === SEARCH_SUBSETS.length) {
        // A refused private-dataset token is a configuration error with a
        // specific fix, not an outage: pass its message on instead of telling
        // the user Hugging Face is down.
        const access = fast.map((r) => ("err" in r ? r.err : undefined)).find(isDatasetAccessError);
        return errorResult({
          error:
            access?.message ??
            "No IWAC subset could be loaded — the dataset cache is unavailable and Hugging Face could not be reached.",
          unavailable_categories: unavailable,
        });
      }

      const perSubset = fast.map((r) => r.hits);
      const coverage: Record<string, { metadata: string; fulltext: string }> = Object.fromEntries(
        fast.map((r) => [
          r.subset,
          { metadata: r.ok && r.searchable ? "searched" : "unavailable", fulltext: "not_searched" },
        ]),
      );
      const deepFailures: Subset[] = [];
      // Pass 2: only when the cheap pass under-fills the page, and only for the
      // subsets that actually have a full-text column to scan. This is where the
      // seconds are: one folded LIKE over publications.OCR costs ~1.8 s.
      const fastTotal = perSubset.reduce((n, l) => n + l.length, 0);
      const deepScan = fastTotal < cap.value;
      if (deepScan) {
        const deep = await runPass(
          (s) => TEXT_COLS[s],
          (s) => HAS_HEAVY_TEXT[s] && fast.find((r) => r.subset === s)?.ok === true,
        );
        // Both passes map SEARCH_SUBSETS in order, so deep[i] and fast[i] are
        // one subset, and fast[i].hits is the very array perSubset[i] holds.
        for (const [i, d] of deep.entries()) {
          const f = itemAt(fast, i);
          const attempted = HAS_HEAVY_TEXT[d.subset] && f.ok;
          const cell = coverage[d.subset];
          if (attempted && cell) {
            cell.fulltext = d.ok && d.searchable ? "searched" : "unavailable";
            if (!d.ok || !d.searchable) deepFailures.push(d.subset);
          }
          const seen = new Set(f.hits.map((h) => h.id));
          // Appended, not merged: within a category the metadata matches stay
          // ahead of the items that matched only deep inside an OCR blob.
          for (const hit of d.hits) if (!seen.has(hit.id)) f.hits.push(hit);
        }
      }

      // A subset that could be loaded but has none of its text columns in this
      // revision is a coverage hole too — report it alongside the load failures
      // rather than letting it look like a category with no matches.
      const notSearchable = fast.filter((r) => r.ok && !r.searchable).map((r) => r.subset);
      const missing = [...new Set([...unavailable, ...notSearchable, ...deepFailures])];

      const results = interleave(perSubset, cap.value);
      return structuredResult({
        results,
        count: results.length,
        limit: cap.value,
        ranking: RANKING_NOTE,
        deep_scan: deepScan,
        search_coverage: coverage,
        ...(missing.length
          ? {
              unavailable_categories: missing,
              coverage_warning:
                `Search coverage is incomplete for ${missing.join(", ")}. ${deepFailures.length ? `Full-text pass failed for ${deepFailures.join(", ")}. ` : ""}Metadata hits may still be present; ` +
                "read search_coverage before interpreting zero matches. Retry before concluding a term is absent.",
            }
          : {}),
        ...limitWarning(cap),
      });
    },
  );

  // === fetch (OpenAI Deep Research contract) ===============================
  server.registerTool(
    "fetch",
    {
      ...toolMeta("Fetch IWAC item"),
      description:
        "Retrieve the full text and metadata of one IWAC item by an id returned from `search` (format " +
        "'<category>:<number>', e.g. 'articles:28576'). Returns {id, title, text, url, metadata}: `text` is the " +
        "item's OCR / abstract / transcription / description, `url` is the canonical islam.zmo.de link to cite, " +
        "and `metadata` holds the remaining fields (author, date, country, newspaper, AI sentiment, …). " +
        "Categories: articles, publications, references, documents, index, audiovisual, images.",
      inputSchema: z.strictObject({
        id: z.string().describe("Item id from search, e.g. 'articles:28576' or 'references:11045'"),
      }),
      outputSchema: FETCH_OUTPUT,
    },
    async ({ id: rawId }) => {
      const m = /^([a-z_]+):(.+)$/i.exec(rawId.trim());
      if (!m) {
        return errorResult({
          error: `Invalid id '${rawId}'. Expected '<category>:<number>' from search, e.g. 'articles:28576'.`,
          valid_categories: ALL_SUBSETS,
        });
      }
      // Both groups are mandatory, so the defaults never apply.
      const [, category = "", rest = ""] = m;
      const subset = category.toLowerCase();
      const localId = rest.trim();
      if (!isSubset(subset)) {
        return errorResult({ error: `Unknown category '${subset}'.`, valid_categories: ALL_SUBSETS });
      }

      const schema = await ensureView(subset);
      const row = await getById(subset, colsFor(subset, schema, "fetch"), localId);
      if (!row) {
        return errorResult({
          error: `No ${subset} item with id '${localId}'.`,
          valid_categories: ALL_SUBSETS,
        });
      }

      const { title, url } = citable(subset, localId, row.title, row.url);
      // When the body column is empty, fall back to the item's own description
      // rather than declaring the item textless. Audiovisual is the case that
      // matters: its body is the transcription, which ships for 50 of 1,771
      // rows, while `description` is filled for 1,465 — answering "(no full text
      // available)" with that text sitting one key away in `metadata` reads as
      // an absence and is not one. Subsets whose body IS their description
      // (images, index) alias it to `text` and so have nothing left to fall back
      // on, which is why this needs no per-subset condition.
      const bodyText = typeof row.text === "string" ? row.text : row.text == null ? "" : String(row.text);
      const description = typeof row.description === "string" ? row.description : "";
      const usedDescription = !bodyText.trim() && description.trim() !== "";
      const capped = capText(usedDescription ? description : bodyText);
      const text = capped.text.trim() ? capped.text : "(no full text available for this item)";

      const metadata: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k === "title" || k === "url" || k === "text") continue;
        // Already returned as `text`; repeating it would bill the same prose twice.
        if (k === "description" && usedDescription) continue;
        if (v === null || v === undefined) continue;
        if (typeof v === "string" && v.trim() === "") continue;
        metadata[k] = v;
      }

      const result: z.output<typeof FETCH_OUTPUT> = { id: rawId, title, text, url, category: subset, metadata };
      // Say WHICH text arrived. A catalogue blurb and a transcription of what was
      // actually said support very different claims, and the two are
      // indistinguishable once both are just `text`.
      if (usedDescription) result.text_source = "description";
      // Long OCR is capped here; point the caller at the keyword-excerpt tool for
      // the subset so they can pull just the passages they need instead of re-fetching.
      if (capped.truncated) {
        result.text_truncated = true;
        if (capped.truncation_message) metadata.truncation_message = capped.truncation_message;
        const rec = FULLTEXT_TOOL[subset];
        // The detail tool pages the same body column `text` came from, so the
        // rest of it is one call away. Not so for a description fallback,
        // which those tools do not page.
        if (rec && !usedDescription) metadata.truncation_message = continueMessage(pageText(bodyText), rec.tool);
        if (rec) {
          result.recommended_tool = rec.tool;
          result.recommended_usage = {
            [rec.idParam]: /^\d+$/.test(localId) ? Number(localId) : localId,
            keyword: "<your search term>",
          };
        }
      }

      return structuredResult(result);
    },
  );
}
