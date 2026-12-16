import { aggregateFilters, exactInput } from "./aggregates/shared.js";
import { chartResult } from "./shared/chartResults.js";
import { MAX_INPUT_STRING_CHARS } from "./shared/limits.js";
import { z } from "zod";
import { ensureView, getById, query, selectList, viewName, type Bindable } from "../db.js";
import { config } from "../config.js";
import { requireSemanticFilters, runSemanticSearchTool, SEMANTIC_NOTE } from "./_semantic.js";
import { EMBEDDING_COLUMNS } from "../embeddingContract.js";
import { CHARTS_UI_META, VIEW } from "./appUi.js";
import {
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  errorResult,
  extractMatchingTocEntries,
  canonicalUrl,
  canonicalUrlSql,
  keywordExcerpts,
  noteIgnoredOffset,
  pagedBody,
  pipeValueFilterIfExists,
  pubDateOrder,
  resolveLimit,
  runListQuery,
  sourceYears,
  didYouMean,
  keywordTerms,
  textOffsetParam,
  textResult,
  toolMeta,
  validateEnum,
  type Server,
} from "./_shared.js";

// Small, stable envelope → worth a structured-output contract. Rows stay loose
// (earliest/latest_year depend on the pub_date column being present).
const PERIODICALS_OUTPUT = z.object({
  view: z.string(),
  country_filter: z.string().optional(),
  total_periodicals: z.number(),
  periodicals: z.array(z.looseObject({})),
});

export function registerPublicationTools(server: Server): void {
  // === search_publications ================================================
  server.registerTool(
    "search_publications",
    {
      ...toolMeta("Search publications"),
      description:
        "Search Islamic publications (periodical issues, books). `keyword` matches title, subject, table of contents, and full OCR text " +
        "(TOC hits come back as matching_toc_entries); publications are in French, so French terms are what match. " +
        "Filter by newspaper/series, subject, country and year. Use list_periodicals to discover series titles, and " +
        "get_publication_fulltext for keyword excerpts from a single issue.",
      inputSchema: z.strictObject({
        ...exactInput(),
        keyword: z
          .string()
          .optional()
          .describe(
            'French concept keyword; every word must occur in the title, subject, table of contents or OCR; "quote" a phrase',
          ),
        newspaper: z.string().optional().describe("Periodical/series title (see list_periodicals)"),
        subject: z.string().optional().describe("Subject tag (~87% of issues are tagged)"),
        country: countryParam(),
        date_from: z.string().optional().describe("Earliest year, YYYY"),
        date_to: z.string().optional().describe("Latest year, YYYY"),
        hijri_month: z
          .string()
          .optional()
          .describe(
            "Islamic lunar month: 1-12, or a name (Ramadan, Chaabane, Chawwal, Dhu al-Hijja). Matches only " +
              "issues with a full YYYY-MM-DD date — ~83% of them.",
          ),
        hijri_year: z.number().int().optional().describe("Islamic (Umm al-Qura) year, e.g. 1445"),
        limit: z.number().int().optional().describe("Default 20, max 100"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("publications");
      // Country, dates and the lunar pair are validated by aggregateFilters below.
      const limit = resolveLimit(args.limit, 20, 100);
      const offset = capOffset(args.offset);

      const selection = aggregateFilters("publications", schema, args);
      if (selection.err) return errorResult(selection.err);
      const { where, params } = selection;

      // With a keyword, pull the TOC too so matching entries can be extracted;
      // without one it is dead weight on every row. The extraction runs as the
      // page's row transform, so the page budget measures the matching entries
      // the caller gets, not the whole TOC (median 7k characters) it drops.
      const needles = args.keyword_aliases?.length
        ? [args.keyword ?? "", ...args.keyword_aliases]
        : keywordTerms(args.keyword, args.keyword_mode);
      const env = await runListQuery<Record<string, unknown>>({
        subset: "publications",
        where,
        params,
        cols: colsFor("publications", schema, args.keyword ? "withToc" : "summary"),
        orderBy: pubDateOrder(schema),
        limit,
        offset,
        transform: args.keyword
          ? (r) => {
              const toc = r.table_of_contents ? String(r.table_of_contents) : "";
              const matching = extractMatchingTocEntries(toc, needles);
              delete r.table_of_contents;
              if (matching) r.matching_toc_entries = matching;
            }
          : undefined,
      });
      if (env.total_matches === 0) Object.assign(env, await didYouMean("publications", schema, args));
      return textResult(env);
    },
  );

  // === list_periodicals ===================================================
  server.registerTool(
    "list_periodicals",
    {
      ...toolMeta("List periodicals"),
      description:
        "List the Islamic periodical/series titles in the publications subset, with issue counts and year ranges. " +
        "Use the returned newspaper value as the `newspaper` filter on search_publications.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        country: countryParam(),
      }),
      outputSchema: PERIODICALS_OUTPUT,
    },
    async (args) => {
      const schema = await ensureView("publications");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      if (!schema.has("newspaper"))
        return chartResult({ view: VIEW.periodicals, total_periodicals: 0, periodicals: [] });
      const where: string[] = [`NULLIF(trim(newspaper), '') IS NOT NULL`];
      const params: Bindable[] = [];
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      const dateCols = schema.has("pub_date")
        ? `, MIN(${sourceYears().first}) AS earliest_year,` + ` MAX(${sourceYears().last}) AS latest_year`
        : "";
      const whereSql = `WHERE ${where.join(" AND ")}`;
      const rows = await query(
        `SELECT newspaper, country, COUNT(*) AS issue_count${dateCols}
         FROM ${viewName("publications")} ${whereSql}
         GROUP BY newspaper, country
         ORDER BY issue_count DESC, newspaper, country`,
        params,
      );
      return chartResult({
        view: VIEW.periodicals,
        country_filter: country.canonical,
        total_periodicals: rows.length,
        periodicals: rows,
      });
    },
  );

  // === get_publication_fulltext ===========================================
  server.registerTool(
    "get_publication_fulltext",
    {
      ...toolMeta("Get publication full text"),
      description:
        "Full OCR text of a publication in 25k-char parts (follow `next_offset`), or ~2000-char excerpts " +
        "around keyword matches (accent-insensitive; capped: see match_count vs excerpts_returned).",
      inputSchema: z.strictObject({
        publication_id: z.number().int(),
        keyword: z.string().optional(),
        context_chars: z.number().int().optional().describe("Default 2000, max 5000"),
        max_excerpts: z.number().int().optional().describe("Default 10, max 25"),
        offset: textOffsetParam(),
      }),
    },
    async (args) => {
      const schema = await ensureView("publications");
      const cols = selectList(schema, [
        ['"o:id"', "id", ["o:id"]],
        "title",
        [canonicalUrlSql(schema), "url", ["o:id"]],
        "tableOfContents",
        ['"OCR"', "fulltext", ["OCR"]],
      ]);
      const row = await getById("publications", cols, args.publication_id);
      if (!row) return errorResult({ error: `Publication ${args.publication_id} not found` });

      // D3: every result carries its canonical url, so a quoted issue is citable.
      const derivedUrl = typeof row.url === "string" ? row.url.trim() : "";
      const result: Record<string, unknown> = {
        id: args.publication_id,
        title: row.title ?? "",
        url: derivedUrl || canonicalUrl(String(args.publication_id)),
      };
      // Once per issue: a reader following next_offset through a 45-part issue
      // already has the contents from the first part.
      const laterPart = !args.keyword && (args.offset ?? 0) > 0;
      if (row.tableOfContents && !laterPart) result.tableOfContents = row.tableOfContents;

      const ocr = (row.fulltext as string | null) ?? "";
      if (!ocr.trim()) {
        result.note = "No OCR text available for this publication";
        return textResult(result);
      }
      if (!args.keyword) {
        // Whole-issue OCR can exceed a million characters: serve it in parts
        // the caller can follow to the end. char_count always comes back here,
        // even for a one-part issue, as it did before parts existed.
        Object.assign(result, { char_count: ocr.length }, pagedBody(ocr, "fulltext", args.offset));
        return textResult(result);
      }

      Object.assign(
        result,
        noteIgnoredOffset(
          keywordExcerpts(ocr, args.keyword, { contextChars: args.context_chars, maxExcerpts: args.max_excerpts }),
          args.offset,
        ),
      );
      return textResult(result);
    },
  );

  // Semantic search is dropped entirely when IWAC_SEMANTIC_SEARCH_ENABLED is off.
  if (!config.semanticSearchEnabled) return;

  // === semantic_search_publications =======================================
  server.registerTool(
    "semantic_search_publications",
    {
      ...toolMeta("Semantic search for publications"),
      description:
        "Semantic search over publication tables of contents, present for ~40% of issues (none for An-Nasr " +
        "Vendredi, 130 of 695 Islam Info issues): use search_publications for the rest. Rows show the first " +
        `600 characters of each table. Query in any language. ${SEMANTIC_NOTE}`,
      inputSchema: z.strictObject({
        query: z.string().trim().min(1).max(MAX_INPUT_STRING_CHARS).describe("Natural-language query, any language"),
        country: countryParam(),
        limit: z.number().int().optional().describe("Default 10, max 50"),
      }),
    },
    async (args) => {
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      return runSemanticSearchTool({
        subset: "publications",
        embeddingColumn: EMBEDDING_COLUMNS.publications,
        query: args.query,
        limit: resolveLimit(args.limit, 10, 50),
        // The start of the TOC, the text the ranking ran against, so a hit can
        // be judged without fetching it. (Empty TOCs are compacted away.)
        summaryView: "tocPreview",
        buildCandidateFilters: (schema, where, params) => {
          requireSemanticFilters(schema, { country: country.canonical });
          pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
        },
        filtersEcho: { country: country.canonical ?? null },
      });
    },
  );
}
