// Shared runner for the semantic_search_* tools. They all follow the same
// shape — SQL-prefilter candidates, embed the query, dot-product top-k, then
// re-fetch summary rows in similarity order — so the flow lives here once and
// each tool supplies only its subset specifics.
import { ensureView, getManyByIds, query, viewName, type Bindable } from "../db.js";
import { semanticSearch } from "../embeddings.js";
import { requestSignal } from "../request.js";
import type { Subset } from "../config.js";
import {
  colsFor,
  errorResult,
  labelledBy,
  limitWarning,
  textResult,
  type FieldView,
  type ResolvedLimit,
} from "./_shared.js";

/** The closing sentences of every semantic_search_* description. */
export const SEMANTIC_NOTE =
  "Runs the corpus model, EmbeddingGemma 2, locally with no API key (first use downloads ~350 MB). similarity_score only ranks within one query.";

/** A requested constraint must never disappear on an older dataset revision. */
export function requireSemanticFilters(schema: Set<string>, filters: Record<string, unknown>): void {
  for (const [column, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== "" && !schema.has(column)) {
      throw new Error(`This dataset revision has no ${column} column, so the requested filter cannot be applied`);
    }
  }
}

export async function runSemanticSearchTool(opts: {
  subset: Subset;
  embeddingColumn: string;
  query: string;
  limit: ResolvedLimit;
  /** Which projection the result rows use (see FieldView in _shared.ts). */
  summaryView: FieldView;
  /** Append subset-specific SQL prefilters (country, newspaper, dates…). */
  buildCandidateFilters?: (schema: Set<string>, where: string[], params: Bindable[]) => void;
  /** Echoed back as `filters` so the model sees which filters applied. */
  filtersEcho: Record<string, unknown>;
}): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
  const { subset, embeddingColumn, query: queryStr, limit } = opts;
  try {
    const schema = await ensureView(subset);
    const cols = colsFor(subset, schema, opts.summaryView);

    // Optional SQL prefilter: semantic ranking then runs only over the
    // candidate ids, so metadata filters compose with similarity search.
    const candidateWhere: string[] = [];
    const candidateParams: Bindable[] = [];
    opts.buildCandidateFilters?.(schema, candidateWhere, candidateParams);
    // Not awaited here: semanticSearch overlaps it with the embedding call.
    const candidates: Promise<string[] | undefined> = candidateWhere.length
      ? query(
          `SELECT CAST("o:id" AS VARCHAR) AS id FROM ${viewName(subset)} WHERE ${candidateWhere.join(" AND ")}`,
          candidateParams,
        ).then((rows) => rows.map((r) => String(r.id)))
      : Promise.resolve(undefined);
    // Observed below either way; this only stops a prefilter that fails after
    // semanticSearch has already thrown from becoming an unhandled rejection.
    candidates.catch(() => {});

    const hits = await semanticSearch({
      subset,
      embeddingColumn,
      query: queryStr,
      limit: limit.value,
      candidateIds: candidates,
    });
    const candidateIds = await candidates;

    const rows = await getManyByIds(subset, cols, hits.map((h) => h.id));
    const byId = new Map(rows.map((r) => [String(r.id), r]));

    // Walk hits in similarity order, keeping those that survived the filters.
    const results: Record<string, unknown>[] = [];
    for (const h of hits) {
      const row = byId.get(h.id);
      if (!row) continue;
      results.push({ ...row, similarity_score: Number(h.score.toFixed(4)) });
      if (results.length >= limit.value) break;
    }
    return textResult({
      query: queryStr,
      count: results.length,
      limit: limit.value,
      ...limitWarning(limit),
      filters: opts.filtersEcho,
      ...(candidateIds ? { candidate_count: candidateIds.length } : {}),
      ...labelledBy(results),
      results,
    });
  } catch (err) {
    // A cancelled or timed-out call is not a refusal: rethrow it so the
    // registration layer reports a client cancel or the deadline as such.
    if (requestSignal()?.aborted) throw err;
    // The encoder or its corpus contract refused the query: nothing the caller
    // can correct in its arguments.
    return errorResult({ error: String((err as Error).message ?? err) }, "unavailable");
  }
}
