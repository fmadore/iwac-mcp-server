import { exactInput, selectionFilters } from "./aggregates/shared.js";
import { z } from "zod";
import { MAX_INPUT_STRING_CHARS } from "./shared/limits.js";
import { ensureView, } from "../db.js";
import { config } from "../config.js";
import { requireSemanticFilters, runSemanticSearchTool, SEMANTIC_NOTE } from "./_semantic.js";
import { EMBEDDING_COLUMNS } from "../embeddingContract.js";
import {
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  dateRangeFilter,
  detailResult,
  errorResult,
  itemId,
  likeFilterIfExists,
  pipeValueFilterIfExists,
  searchOrder,
  sortParam,
  resolveLimit,
  runListQuery,
  didYouMean,
  textOffsetParam,
  textResult,
  toolMeta,
  validateDateBounds,
  validateEnum,
  type Server,
} from "./_shared.js";

/**
 * Rows with their AI abstract, or without, and how many of them fit an answer.
 * The abstract is ~500 characters on every row, which turns a 100-row page into
 * ~27k tokens: past the 25k ceiling Claude Code enforces on a tool result, so
 * the whole answer is discarded rather than trimmed. The lower cap is reported
 * through the usual limit_warning rather than applied silently.
 */
const withAbstract = (wanted: boolean | undefined, limit: number | undefined, defaultLimit: number, max: number) =>
  wanted
    ? { view: "triage" as const, limit: resolveLimit(limit, 10, 25, { reason: `\`with_description\` adds a ~500-char abstract per row; drop it for up to ${max}.` }) }
    : { view: "summary" as const, limit: resolveLimit(limit, defaultLimit, max) };

export function registerArticleTools(server: Server): void {
  // === search_articles =====================================================
  server.registerTool(
    "search_articles",
    {
      ...toolMeta("Search newspaper articles"),
      description:
        "Search IWAC newspaper articles. `subject` takes a curated tag under any usual name (Tabaski, voile, COSIM): the " +
        "surest way to a theme, person or association. `keyword` matches title, tags, AI abstracts (French and English) " +
        "and the full text where it is public. The press is French. Accents and case do not matter.",
      inputSchema: z.strictObject({
        ...exactInput(),
        keyword: z
          .string()
          .optional()
          .describe(
            'Every word must occur, in any order; "quote" a phrase. An English term matches only the English abstract',
          ),
        country: countryParam(),
        newspaper: z.string().optional(),
        subject: z.string().optional(),
        date_from: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        date_to: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        hijri_month: z
          .string()
          .optional()
          .describe(
            "Islamic lunar month: 1-12, or a name (Ramadan, Chaabane, Chawwal, Dhu al-Hijja). Pulls the articles " +
              "behind an observance peak. Matches only items with a full YYYY-MM-DD date.",
          ),
        hijri_year: z.number().int().optional().describe("Islamic (Umm al-Qura) year, e.g. 1445"),
        with_description: z
          .boolean()
          .optional()
          .describe(
            "Include each article's ~500-char AI abstract (description_ai) for triage without get_article. Adds ~125 tokens/row, so `limit` defaults to 10 and caps at 25 while this is on.",
          ),
        sort: sortParam(),
        limit: z.number().int().optional().describe("Default 20, max 100 (10 and 25 with with_description)"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("articles");
      // Country, dates and the lunar pair are validated by selectionFilters below.
      const { view, limit } = withAbstract(args.with_description, args.limit, 20, 100);
      const offset = capOffset(args.offset);
      const selection = await selectionFilters("articles", schema, args);
      if (selection.err) return errorResult(selection.err);
      const { where, params } = selection;

      const env = await runListQuery({
        subset: "articles",
        where,
        params,
        cols: colsFor("articles", schema, view),
        order: searchOrder("articles", schema, args.sort, selection.keyword),
        limit,
        offset,
      });
      if (selection.note) env.note = selection.note;
      if (env.total_matches === 0) Object.assign(env, await didYouMean("articles", schema, args));
      return textResult(env);
    },
  );

  // === get_article =========================================================
  server.registerTool(
    "get_article",
    {
      ...toolMeta("Get article details"),
      description:
        "Get one article (by id): full metadata, the AI abstract (description_ai), AI sentiment, and OCR text, " +
        "in 25k-char parts (follow `next_offset`). Pass a `keyword` to get ~2000-char excerpts around each match instead.",
      inputSchema: z.strictObject({
        article_id: itemId("articles"),
        keyword: z
          .string()
          .optional()
          .describe("Return excerpts around matches instead of the full OCR (accent-insensitive)"),
        context_chars: z.number().int().optional().describe("Default 2000, max 5000"),
        max_excerpts: z.number().int().optional().describe("Default 10, max 25"),
        offset: textOffsetParam(),
      }),
    },
    ({ article_id, keyword, context_chars, max_excerpts, offset }) =>
      detailResult("articles", "Article", article_id, {
        key: "ocr_text",
        keyword,
        contextChars: context_chars,
        maxExcerpts: max_excerpts,
        offset,
      }),
  );

  // Semantic search is dropped entirely when IWAC_SEMANTIC_SEARCH_ENABLED is off.
  if (!config.semanticSearchEnabled) return;

  // === semantic_search_articles ===========================================
  server.registerTool(
    "semantic_search_articles",
    {
      ...toolMeta("Semantic search for articles"),
      description: `Semantic search over article title + full text, including articles whose OCR is not public. Query in any language. ${SEMANTIC_NOTE}`,
      inputSchema: z.strictObject({
        query: z.string().trim().min(1).max(MAX_INPUT_STRING_CHARS).describe("Natural-language query, any language"),
        country: countryParam(),
        newspaper: z.string().optional(),
        date_from: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        date_to: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        with_description: z.boolean().optional().describe("Include each AI abstract; max 25 rows"),
        limit: z.number().int().optional().describe("Default 10, max 50"),
      }),
    },
    async (args) => {
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const dates = validateDateBounds(args.date_from, args.date_to);
      if (dates.err) return errorResult(dates.err);
      const { view, limit } = withAbstract(args.with_description, args.limit, 10, 50);
      return runSemanticSearchTool({
        subset: "articles",
        embeddingColumn: EMBEDDING_COLUMNS.articles,
        query: args.query,
        limit,
        summaryView: view,
        buildCandidateFilters: (schema, where, params) => {
          requireSemanticFilters(schema, { country: country.canonical, newspaper: args.newspaper, pub_date: args.date_from?.trim() || args.date_to?.trim() });
          pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
          likeFilterIfExists(schema, where, params, "newspaper", args.newspaper);
          dateRangeFilter(schema, where, params, args.date_from, args.date_to);
        },
        filtersEcho: {
          country: country.canonical ?? null,
          newspaper: args.newspaper ?? null,
          date_from: args.date_from ?? null,
          date_to: args.date_to ?? null,
        },
      });
    },
  );
}
