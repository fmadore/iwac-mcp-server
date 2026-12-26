import type { ChartPayload } from "../../viewContract.js";
import { chartResult } from "../shared/chartResults.js";
import { z } from "zod";
import { ensureView, q, query, queryOne, queryScalarSingle, viewName } from "../../db.js";
import { CHARTS_UI_META, VIEW } from "../appUi.js";
import { COUNTRIES, emptySelectionNote, errorResult, joinNotes, limitSentence, resolveLimit, sourceYears, toolMeta, validateEnum, type Server } from "../_shared.js";
import { unevenTextNote } from "../shared/textCoverage.js";
import { filterInputs, selectionFilters, withScope } from "./shared.js";

const GROUP_FIELDS = ["year", "newspaper", "country"] as const;

const LEXICAL_OUTPUT = z.object({
  view: z.string(),
  group_by: z.string(),
  filters: z.looseObject({}),
  total_matches: z.number(),
  groups: z.array(z.looseObject({})),
  metrics: z.record(z.string(), z.looseObject({})),
  readability_excluded: z.number().optional(),
  note: z.string().optional(),
});

export function registerLexicalTools(server: Server): void {
  // === get_lexical_metrics ================================================
  server.registerTool(
    "get_lexical_metrics",
    {
      ...toolMeta("Press language metrics"),
      description:
        "Text length, lexical richness and readability by country/newspaper/year. Metrics are precomputed; readability is French-specific and excludes other languages. Missing values are disclosed. Distributions are descriptive evidence.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        group_by: z.string().optional().describe("year (default) | newspaper | country"),
        ...filterInputs(),
        top_n: z.number().int().optional().describe("Newspapers or countries returned (default 20, max 60)"),
      }),
      outputSchema: LEXICAL_OUTPUT,
    },
    async (args) => {
      const groupV = validateEnum(args.group_by, GROUP_FIELDS, "group_by");
      if (groupV.err) return errorResult(groupV.err);
      const groupBy = groupV.canonical ?? "year";
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);

      const schema = await ensureView("articles");
      const METRICS: [string, string][] = [
        ["Lisibilite_OCR", "readability"],
        ["Richesse_Lexicale_OCR", "mattr"],
        ["nb_mots", "words"],
      ];
      const present = METRICS.filter(([col]) => schema.has(col));
      if (!present.length) {
        return errorResult({ error: "This dataset revision carries no lexical metric columns" });
      }
      if (!schema.has(groupBy === "year" ? "pub_date" : groupBy)) {
        return errorResult({
          error: `group_by '${groupBy}' is not available`,
          valid_values: GROUP_FIELDS.filter((g) => schema.has(g === "year" ? "pub_date" : g)),
        });
      }
      const top = resolveLimit(args.top_n, 20, 60);
      const topN = top.value;

      const filters = await selectionFilters("articles", schema, { ...args, country: country.canonical });
      if (filters.err) return errorResult(filters.err);
      const { echo } = filters;
      return withScope("articles", filters, Boolean(args.keyword), async ({ params, whereSql }) => {
        const groupExpr =
          groupBy === "year" ? sourceYears().bucket : `NULLIF(trim(${q(groupBy)}), '')`;

        // Readability is French-lexicon based, so a Dendi or English item scores
        // as "hard" for reasons that have nothing to do with its prose. Excluding
        // it from THAT metric only is the honest fix: MATTR is a type-token ratio
        // and needs no lexicon, so it stays valid for every language.
        const frenchOnly = schema.has("language")
          ? `CASE WHEN strip_accents(lower(coalesce(NULLIF(trim(language), ''), 'Français'))) LIKE '%francais%' THEN "Lisibilite_OCR" END`
          : `"Lisibilite_OCR"`;

        const selects = present
          .map(([col, name]) =>
            name === "readability"
              ? `ROUND(AVG(${frenchOnly}), 2) AS ${name}_avg, ROUND(median(${frenchOnly}), 2) AS ${name}_median, ` +
                `COUNT(${frenchOnly}) AS ${name}_n`
              : `ROUND(AVG(${q(col)}), ${name === "words" ? 0 : 3}) AS ${name}_avg, ` +
                `ROUND(median(${q(col)}), ${name === "words" ? 0 : 3}) AS ${name}_median, ` +
                `COUNT(${q(col)}) AS ${name}_n`,
          )
          .join(", ");

        const order = groupBy === "year" ? "ORDER BY grp" : `ORDER BY items DESC, grp LIMIT ${topN}`;
        // Three independent scans of the same filter, run side by side.
        const [rows, totals, rawExcluded] = await Promise.all([
          query(
            `SELECT ${groupExpr} AS grp, COUNT(*) AS items, ${selects}
             FROM ${viewName("articles")} ${whereSql}
             GROUP BY 1 HAVING ${groupExpr} IS NOT NULL ${order}`,
            params,
          ),
          queryOne(
            `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE ${groupExpr} IS NULL) AS ungrouped FROM ${viewName("articles")} ${whereSql}`,
            params,
          ),
          schema.has("language") && schema.has("Lisibilite_OCR")
            ? queryScalarSingle<number | bigint>(
                `SELECT COUNT(*) FROM ${viewName("articles")} ${whereSql}${whereSql ? " AND" : " WHERE"} ` +
                  `"Lisibilite_OCR" IS NOT NULL AND NULLIF(trim(language), '') IS NOT NULL ` +
                  `AND strip_accents(lower(language)) NOT LIKE '%francais%'`,
                params,
              )
            : 0,
        ]);
        const total = Number(totals?.n ?? 0);
        const ungrouped = Number(totals?.ungrouped ?? 0);
        const excluded = Number(rawExcluded ?? 0);

        const payload: z.output<typeof LEXICAL_OUTPUT> & ChartPayload<"lexical"> & Record<string, unknown> = {
          view: VIEW.lexical,
          group_by: groupBy,
          filters: echo,
          total_matches: total,
          groups: rows.map((r) => {
            const rec: Record<string, unknown> = { group: String(r.grp), items: Number(r.items) };
            for (const [, name] of present) {
              if (r[`${name}_avg`] != null) rec[`${name}_avg`] = Number(r[`${name}_avg`]);
              if (r[`${name}_median`] != null) rec[`${name}_median`] = Number(r[`${name}_median`]);
              rec[`${name}_n`] = Number(r[`${name}_n`] ?? 0);
            }
            return rec;
          }),
          metrics: {
            ...(present.some(([, n]) => n === "readability")
              ? { readability: { label: "Readability (French)", higher_is: "easier", range: "0-100" } }
              : {}),
            ...(present.some(([, n]) => n === "mattr")
              ? { mattr: { label: "Lexical richness (MATTR)", higher_is: "more varied", range: "0-1" } }
              : {}),
            ...(present.some(([, n]) => n === "words")
              ? { words: { label: "Words per item", higher_is: "longer" } }
              : {}),
          },
        };
        if (excluded) payload.readability_excluded = excluded;
        const note = joinNotes(
          await emptySelectionNote("articles", schema, total, args),
          filters.note,
          args.keyword && (await unevenTextNote("articles", schema, [groupBy === "year" ? "decade" : groupBy], filters.others)),
          groupBy !== "year" && limitSentence(top, "top_n"),
          groupBy !== "year" && rows.length >= topN && `${groupBy === "newspaper" ? "Newspapers" : "Countries"} listed: the top ${topN} by matching items.`,
          ungrouped > 0 && `Without a ${groupBy === "year" ? "usable date" : groupBy}, and so in no group: ${ungrouped} of the ${total} matching items.`,
        );
        if (note) payload.note = note;
        return chartResult(payload);
      });
    },
  );
}
