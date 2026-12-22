import { z } from "zod";
import { config } from "../config.js";
import { MAX_INPUT_STRING_CHARS } from "./shared/limits.js";
import { ensureView, type Bindable } from "../db.js";
import { EMBEDDING_COLUMNS } from "../embeddingContract.js";
import { requireSemanticFilters, runSemanticSearchTool, SEMANTIC_NOTE } from "./_semantic.js";
import {
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  detailResult,
  errorResult,
  allTermsFilter,
  externalIdFilter,
  externalIdKey,
  likeFilterIfExists,
  pipeValueFilterIfExists,
  pubDateOrder,
  resolveLimit,
  runListQuery,
  didYouMean,
  TEXT_COLS,
  textResult,
  toolMeta,
  validateDateBounds,
  validateEnum,
  yearRangeFilter,
  type Server,
} from "./_shared.js";

export function registerReferenceTools(server: Server): void {
  // === search_references ==================================================
  server.registerTool(
    "search_references",
    {
      ...toolMeta("Search academic references"),
      description:
        "Search academic references (journal articles, book chapters, theses, books, reports) by keyword and metadata. " +
        "`keyword` requires every word in the title + abstract (\"quote\" a phrase). References are multilingual: try French and English title/abstract keywords when relevant; metadata/filter values such as `reference_type` and `language` use French labels. " +
        "A `keyword` that is a DOI, Wikidata QID or OpenAlex work id (bare or as a URL) looks that reference up instead. " +
        "Results include a short abstract snippet — use get_reference for the full abstract, bibliographic detail and `same_as` (Wikidata / OpenAlex URLs).",
      inputSchema: z.strictObject({
        keyword: z.string().optional().describe('French or English concept keyword; every word must occur in the title + abstract; "quote" a phrase'),
        author: z.string().optional(),
        reference_type: z
          .string()
          .optional()
          .describe(
            "Substring match. Values: Article de revue | Chapitre de livre | Livre | Mémoire de maitrise | Rapport | " +
              "Thèse de doctorat | Communication scientifique | Compte rendu de livre | Article d'encyclopédie | " +
              "Mémoire de licence | Article de blog | Working paper. Use the full label for precision — " +
              "'Livre' alone also matches 'Chapitre de livre' and 'Compte rendu de livre'.",
          ),
        subject: z.string().optional().describe("Subject tag (~37% of references are tagged)"),
        country: countryParam({ nigeria: true }),
        language: z.string().optional().describe("e.g. Français | Anglais"),
        date_from: z.string().optional().describe("Earliest year, YYYY"),
        date_to: z.string().optional().describe("Latest year, YYYY"),
        limit: z.number().int().optional().describe("Default 20, max 100"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("references");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const limit = resolveLimit(args.limit, 20, 100);
      const offset = capOffset(args.offset);
      const dates = validateDateBounds(args.date_from, args.date_to);
      if (dates.err) return errorResult(dates.err);
      const where: string[] = [];
      const params: Bindable[] = [];

      // A pasted identifier names one record; matching it as title/abstract
      // words would find nothing, so it replaces the keyword filter.
      const idKey = externalIdKey(args.keyword);
      const idFilter = idKey?.column === "orcid" ? null : externalIdFilter(schema, idKey);
      if (idFilter) {
        where.push(idFilter.sql);
        params.push(idFilter.param);
      } else {
        const keywordError = allTermsFilter(schema, where, params, TEXT_COLS.references, args.keyword);
        if (keywordError) return errorResult({ error: keywordError });
      }
      likeFilterIfExists(schema, where, params, "author", args.author);
      likeFilterIfExists(schema, where, params, "type", args.reference_type);
      pipeValueFilterIfExists(schema, where, params, "subject", args.subject);
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      pipeValueFilterIfExists(schema, where, params, "language", args.language);
      yearRangeFilter(schema, where, params, args.date_from, args.date_to);

      const env = await runListQuery({
        subset: "references",
        where,
        params,
        cols: colsFor("references", schema, "summary"),
        orderBy: pubDateOrder(schema),
        limit,
        offset,
      });
      // A finer bound is accepted, so say that only its year was used.
      if (/\d{4}-\d/.test(`${args.date_from ?? ""} ${args.date_to ?? ""}`))
        env.note = "References are dated by year, so date_from and date_to filter by their year only.";
      if (env.total_matches === 0) Object.assign(env, await didYouMean("references", schema, args));
      return textResult(env);
    },
  );

  // === get_reference =======================================================
  server.registerTool(
    "get_reference",
    {
      ...toolMeta("Get reference details"),
      description:
        "Full bibliographic record for one academic reference (by id), including the complete abstract " +
        "(~59% of references), subjects, DOI/URL, `same_as` (Wikidata and OpenAlex work URLs), " +
        "and host-work details (book, volume, issue, pages).",
      inputSchema: z.strictObject({ reference_id: z.number().int() }),
    },
    ({ reference_id }) => detailResult("references", "Reference", reference_id),
  );

  // Semantic search is dropped entirely when IWAC_SEMANTIC_SEARCH_ENABLED is off.
  if (!config.semanticSearchEnabled) return;

  // === semantic_search_references =========================================
  server.registerTool(
    "semantic_search_references",
    {
      ...toolMeta("Semantic search for academic references"),
      description:
        "Semantic search over academic references by title + abstract, across languages. Only references with an " +
        `abstract (~59%) are covered; use search_references for the rest. ${SEMANTIC_NOTE}`,
      inputSchema: z.strictObject({
        query: z.string().trim().min(1).max(MAX_INPUT_STRING_CHARS).describe("Natural-language query, any language"),
        reference_type: z.string().optional().describe("French type label, substring (e.g. Thèse de doctorat)"),
        country: countryParam({ nigeria: true }),
        language: z.string().optional().describe("e.g. Français | Anglais"),
        date_from: z.string().optional().describe("Earliest year, YYYY"),
        date_to: z.string().optional().describe("Latest year, YYYY"),
        limit: z.number().int().optional().describe("Default 10, max 50"),
      }),
    },
    async (args) => {
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const dates = validateDateBounds(args.date_from, args.date_to);
      if (dates.err) return errorResult(dates.err);
      return runSemanticSearchTool({
        subset: "references",
        embeddingColumn: EMBEDDING_COLUMNS.references,
        query: args.query,
        limit: resolveLimit(args.limit, 10, 50),
        summaryView: "summary",
        buildCandidateFilters: (schema, where, params) => {
          requireSemanticFilters(schema, {
            type: args.reference_type,
            country: country.canonical,
            language: args.language,
            pub_date: args.date_from?.trim() || args.date_to?.trim(),
          });
          likeFilterIfExists(schema, where, params, "type", args.reference_type);
          pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
          pipeValueFilterIfExists(schema, where, params, "language", args.language);
          yearRangeFilter(schema, where, params, args.date_from, args.date_to);
        },
        filtersEcho: {
          reference_type: args.reference_type ?? null,
          country: country.canonical ?? null,
          language: args.language ?? null,
          date_from: args.date_from ?? null,
          date_to: args.date_to ?? null,
        },
      });
    },
  );
}
