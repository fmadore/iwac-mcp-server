import type { ChartPayload } from "../../viewContract.js";
import { chartResult } from "../shared/chartResults.js";
import { z } from "zod";
import { ensureView, q, query, queryOne, queryScalarSingle, viewName } from "../../db.js";
import type { Subset } from "../../config.js";
import { itemAt } from "../../checked.js";
import { CHARTS_UI_META, VIEW } from "../appUi.js";
import { COUNTRIES, emptySelectionNote, errorResult, joinNotes, limitSentence, resolveLimit, sourceYears, toolMeta, validateEnum, type Server } from "../_shared.js";
import { AGG_SUBSETS, filterInputs, selectionFilters, withScope, explode } from "./shared.js";
import { unevenTextNote } from "../shared/textCoverage.js";

/**
 * Columns worth ranking. An allowlist rather than an arbitrary column name:
 * it turns a typo into a listed set of alternatives instead of a SQL error,
 * and keeps the tool from being pointed at OCR or an embedding.
 */
const RANKABLE_FIELDS = ["subject", "spatial", "author", "language", "newspaper", "country"] as const;

const FIELD_OUTPUT = z.object({
  view: z.string(),
  subset: z.string(),
  field: z.string(),
  filters: z.looseObject({}),
  total_matches: z.number(),
  items_with_value: z.number(),
  distinct_values: z.number(),
  values: z.array(z.looseObject({})),
  other_values: z.number().optional(),
  coverage_by_year: z.record(z.string(), z.looseObject({})).optional(),
  note: z.string().optional(),
});

const COOCCURRENCE_OUTPUT = z.object({
  view: z.string(),
  subset: z.string(),
  field: z.string(),
  filters: z.looseObject({}),
  total_matches: z.number(),
  values: z.array(z.looseObject({})),
  matrix: z.array(z.array(z.number())),
  top_pairs: z.array(z.looseObject({})),
  note: z.string().optional(),
});

export function registerDistributionsTools(server: Server): void {
  // === get_field_distribution =============================================
  server.registerTool(
    "get_field_distribution",
    {
      ...toolMeta("Rank a field's values"),
      description:
        "Rank exact metadata values, splitting pipe-separated tags. Reports missing metadata and optional coverage over time. Choose spatial for mentioned places, country for stored country tags, or subject/author/language.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        field: z.string().describe(RANKABLE_FIELDS.join(" | ")),
        subset: z.string().optional().describe("articles (default) | publications | references"),
        ...filterInputs(),
        top_n: z.number().int().optional().describe("Values returned (default 25, max 100)"),
        over_time: z.boolean().optional().describe("Also return the per-year share of items carrying a value"),
      }),
      outputSchema: FIELD_OUTPUT,
    },
    async (args) => {
      const subsetV = validateEnum(args.subset, AGG_SUBSETS, "subset");
      if (subsetV.err) return errorResult(subsetV.err);
      const subset: Subset = subsetV.canonical ?? "articles";
      const fieldV = validateEnum(args.field, RANKABLE_FIELDS, "field");
      if (fieldV.err) return errorResult(fieldV.err);
      // A blank field validates as "no value", which the old cast turned into
      // the string "undefined" and a baffling "Field 'undefined'" error.
      const field = fieldV.canonical;
      if (!field) return errorResult({ error: "field is required", valid_values: [...RANKABLE_FIELDS] });
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);

      const schema = await ensureView(subset);
      if (!schema.has(field)) {
        return errorResult({
          error: `Field '${field}' is not available for subset '${subset}'`,
          valid_values: RANKABLE_FIELDS.filter((f) => schema.has(f)),
        });
      }
      const top = resolveLimit(args.top_n, 25, 100);
      const topN = top.value;

      const filters = await selectionFilters(subset, schema, { ...args, country: country.canonical });
      if (filters.err) return errorResult(filters.err);
      const { echo } = filters;
      return withScope(subset, filters, Boolean(args.keyword), async ({ params, whereSql }) => {
        const totals = await queryOne(
          `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE NULLIF(trim(${q(field)}), '') IS NOT NULL) AS filled
           FROM ${viewName(subset)} ${whereSql}`,
          params,
        );
        const total = Number(totals?.n ?? 0);
        const filled = Number(totals?.filled ?? 0);

        // One row per (item, value) pair, then count. `item_count` and `count`
        // differ only for a field that repeats a value within one item, which the
        // parquet does not do — but counting DISTINCT items keeps it true anyway.
        const exploded = `
          SELECT trim(raw) AS value, COUNT(DISTINCT "o:id") AS count
          FROM (SELECT "o:id", ${explode(field)} FROM ${viewName(subset)} ${whereSql})
          WHERE NULLIF(trim(raw), '') IS NOT NULL
          GROUP BY 1`;
        const rows = await query(`${exploded} ORDER BY count DESC, value LIMIT ${topN}`, params);
        const all = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(count), 0) AS counted FROM (${exploded})`, params);
        const distinct = Number(all?.n ?? 0);
        const counted = Number(all?.counted ?? 0);

        const payload: z.output<typeof FIELD_OUTPUT> & ChartPayload<"field"> & Record<string, unknown> = {
          view: VIEW.field,
          subset,
          field,
          filters: echo,
          total_matches: total,
          items_with_value: filled,
          distinct_values: distinct,
          values: rows.map((r) => ({ value: String(r.value), count: Number(r.count) })),
        };
        if (distinct > rows.length) payload.other_values = distinct - rows.length;

        if (args.over_time && schema.has("pub_date")) {
          const perYear = await query(
            `SELECT ${sourceYears().bucket} AS bucket, COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE NULLIF(trim(${q(field)}), '') IS NOT NULL) AS with_value
             FROM ${viewName(subset)} ${whereSql}
             GROUP BY 1 ORDER BY 1`,
            params,
          );
          const coverage: NonNullable<ChartPayload<"field">["coverage_by_year"]> = {};
          for (const r of perYear) {
            if (r.bucket == null) continue;
            coverage[String(r.bucket)] = { total: Number(r.total), with_value: Number(r.with_value) };
          }
          payload.coverage_by_year = coverage;
        }

        const note = joinNotes(
          await emptySelectionNote(subset, schema, total, args),
          filters.note,
          args.keyword && (field === "country" || field === "newspaper") && (await unevenTextNote(subset, schema, [field], filters.others)),
          limitSentence(top, "top_n"),
          counted > filled && `An item with several values counts under each: the counts of all values sum to ${counted}, over ${filled} items.`,
        );
        if (note) payload.note = note;
        return chartResult(payload);
      });
    },
  );

  // === get_cooccurrence ===================================================
  server.registerTool(
    "get_cooccurrence",
    {
      ...toolMeta("Co-occurrence matrix"),
      description:
        "Count pairs of metadata values co-tagged on the same items. Matrix/network views show descriptive associations, not causal links. Filters apply before pair counting; top_n caps the vocabulary.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        field: z.string().optional().describe("subject (default) | spatial | author | language"),
        subset: z.string().optional().describe("articles (default) | publications | references"),
        ...filterInputs(),
        top_n: z.number().int().optional().describe("Values on each axis (default 15, max 30)"),
      }),
      outputSchema: COOCCURRENCE_OUTPUT,
    },
    async (args) => {
      const subsetV = validateEnum(args.subset, AGG_SUBSETS, "subset");
      if (subsetV.err) return errorResult(subsetV.err);
      const subset: Subset = subsetV.canonical ?? "articles";
      const fieldV = validateEnum(args.field, ["subject", "spatial", "author", "language"] as const, "field");
      if (fieldV.err) return errorResult(fieldV.err);
      const field = fieldV.canonical ?? "subject";
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);

      const schema = await ensureView(subset);
      if (!schema.has(field)) {
        return errorResult({ error: `Field '${field}' is not available for subset '${subset}'` });
      }
      // 30 x 30 is 900 cells; beyond that the matrix stops being readable and
      // starts being a payload.
      const top = resolveLimit(args.top_n, 15, 30);
      const topN = Math.max(2, top.value);

      const filters = await selectionFilters(subset, schema, { ...args, country: country.canonical });
      if (filters.err) return errorResult(filters.err);
      const { echo } = filters;
      return withScope(subset, filters, Boolean(args.keyword), async ({ params, whereSql }) => {
        const total = Number(
          (await queryScalarSingle<number | bigint>(`SELECT COUNT(*) FROM ${viewName(subset)} ${whereSql}`, params)) ?? 0,
        );

        // Explode once into (item, value), then self-join on the item. Restricting
        // to the top-N values BEFORE the join keeps it a 900-cell problem instead
        // of one as wide as the vocabulary.
        const pairs = `
          WITH v AS (
            SELECT "o:id" AS id, trim(raw) AS value
            FROM (SELECT "o:id", ${explode(field)} FROM ${viewName(subset)} ${whereSql})
            WHERE NULLIF(trim(raw), '') IS NOT NULL
          ),
          top AS (SELECT value, COUNT(DISTINCT id) AS n FROM v GROUP BY 1 ORDER BY n DESC, value LIMIT ${topN}),
          f AS (SELECT v.id, v.value FROM v JOIN top USING (value))
          SELECT a.value AS a, b.value AS b, COUNT(DISTINCT a.id) AS c
          FROM f a JOIN f b ON a.id = b.id
          GROUP BY 1, 2`;
        const [topRows, pairRows] = await Promise.all([
          query(
            `SELECT value, COUNT(DISTINCT id) AS n FROM (
               SELECT "o:id" AS id, trim(raw) AS value
               FROM (SELECT "o:id", ${explode(field)} FROM ${viewName(subset)} ${whereSql})
               WHERE NULLIF(trim(raw), '') IS NOT NULL
             ) GROUP BY 1 ORDER BY n DESC, value LIMIT ${topN}`,
            params,
          ),
          query(pairs, params),
        ]);

        const values = topRows.map((r) => String(r.value));
        const index = new Map(values.map((v, i) => [v, i]));
        const matrix: number[][] = values.map(() => values.map(() => 0));
        for (const r of pairRows) {
          const i = index.get(String(r.a));
          const j = index.get(String(r.b));
          if (i !== undefined && j !== undefined) itemAt(matrix, i)[j] = Number(r.c);
        }
        // Strongest pairs, upper triangle only — the matrix is symmetric, so
        // listing both halves would just repeat every pair.
        const topPairs = values
          .flatMap((a, i) => {
            const row = itemAt(matrix, i);
            return values.slice(i + 1).map((b, k) => ({ a, b, count: itemAt(row, i + 1 + k) }));
          })
          .filter((p) => p.count > 0)
          .sort((x, y) => y.count - x.count)
          .slice(0, 15);

        return chartResult({
          view: VIEW.cooccurrence,
          subset,
          field,
          filters: echo,
          total_matches: total,
          values: topRows.map((r) => ({ value: String(r.value), count: Number(r.n) })),
          matrix,
          top_pairs: topPairs,
          note: joinNotes(
            await emptySelectionNote(subset, schema, total, args),
            filters.note,
            limitSentence(top, "top_n"),
            `Matrix covers the ${values.length} most frequent '${field}' values only; pairs outside that set are ` +
            `not counted. The diagonal is each value's own item count.`,
          ),
        });
      });
    },
  );
}
