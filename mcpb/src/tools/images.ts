// Photographs (the `images` subset, added to the dataset in July 2026).
//
// Unlike every other subset this one has no OCR and almost no prose: the body
// column `description` is filled for 2 of 30 rows, so discovery runs on curated
// metadata (title, creator, subject, place) — which is also why matching it is
// cheap enough to sit in the unified search's fast pass. The payoff column is
// `embedding_image`: a MULTIMODAL vector of the photograph itself in the same
// 768-dim space as the text embeddings, so a French text query retrieves photos
// directly (semantic_search_images) without any caption to match against.
import { z } from "zod";
import { MAX_INPUT_STRING_CHARS } from "./shared/limits.js";
import { ensureView, type Bindable } from "../db.js";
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
  allTermsFilter,
  personFilterIfExists,
  pipeValueFilterIfExists,
  rankedKeyword,
  resolveLimit,
  runListQuery,
  subjectFilter,
  searchOrder,
  textResult,
  toolMeta,
  validateDateBounds,
  validateEnum,
  type Server,
} from "./_shared.js";

export function registerImageTools(server: Server): void {
  // === search_images =======================================================
  server.registerTool(
    "search_images",
    {
      ...toolMeta("Search photographs"),
      description:
        "Search the IWAC photographs (30 items: mosques, radio stations, schools, signage and street scenes " +
        "documented during fieldwork). Keyword matches title, creator, subject, place and the rare caption. " +
        "Each result carries `image_url` (the full-resolution file), `coordinates` ('lat, lng' where known) and " +
        "the canonical IWAC page. Call with no arguments to list all. Captions are almost never present, so " +
        "prefer subject/place filters over keywords, or semantic_search_images when it is enabled.",
      inputSchema: z.strictObject({
        keyword: z
          .string()
          .optional()
          .describe('French; every word must occur, in any order; "quote" a phrase'),
        country: countryParam({ nigeria: true }),
        subject: z.string().optional().describe("Subject tag"),
        spatial: z.string().optional().describe("Exact place name, e.g. Ouagadougou"),
        creator: z.string().optional().describe("Photographer name"),
        date_from: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        date_to: z.string().optional().describe("YYYY-MM-DD (or YYYY)"),
        limit: z.number().int().optional().describe("Default and max 50"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("images");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const limit = resolveLimit(args.limit, 50, 50);
      const offset = capOffset(args.offset);
      const dates = validateDateBounds(args.date_from, args.date_to);
      if (dates.err) return errorResult(dates.err);
      const where: string[] = [];
      const params: Bindable[] = [];

      const keywordError = allTermsFilter("images", schema, where, params, args.keyword);
      if (keywordError) return errorResult({ error: keywordError });
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      const tagNote = await subjectFilter("images", schema, where, params, args.subject);
      pipeValueFilterIfExists(schema, where, params, "spatial", args.spatial);
      personFilterIfExists(schema, where, params, "creator", args.creator);
      // Photographs carry day-precision capture dates, like articles.
      dateRangeFilter(schema, where, params, args.date_from, args.date_to);

      const env = await runListQuery({
        subset: "images",
        where,
        params,
        cols: colsFor("images", schema, "summary"),
        order: searchOrder("images", schema, undefined, await rankedKeyword("images", args.keyword)),
        limit,
        offset,
      });
      if (tagNote) env.note = tagNote;
      return textResult(env);
    },
  );

  // === get_image ===========================================================
  server.registerTool(
    "get_image",
    {
      ...toolMeta("Get photograph details"),
      description:
        "Get one photograph by id: title, photographer, capture date, place and coordinates, subjects, rights, " +
        "the IIIF manifest, and the full-resolution `image_url`. The server returns URLs, not image bytes.",
      inputSchema: z.strictObject({ image_id: itemId("images") }),
    },
    ({ image_id }) => detailResult("images", "Image", image_id),
  );

  // Semantic search is dropped entirely when IWAC_SEMANTIC_SEARCH_ENABLED is off.
  if (!config.semanticSearchEnabled) return;

  // === semantic_search_images =============================================
  server.registerTool(
    "semantic_search_images",
    {
      ...toolMeta("Semantic search for photographs"),
      description:
        "Find photographs by describing what they SHOW, in any language ('mosquée en construction', 'street " +
        "signage in Arabic'). This is cross-modal: the ranking runs against a multimodal embedding of the " +
        "photograph itself, not against a caption, so it works even though only 2 of the 30 images have one. " +
        SEMANTIC_NOTE,
      inputSchema: z.strictObject({
        query: z.string().trim().min(1).max(MAX_INPUT_STRING_CHARS).describe("Description of the visual content, any language"),
        country: countryParam({ nigeria: true }),
        limit: z.number().int().optional().describe("Default 10, max 30"),
      }),
    },
    async (args) => {
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      return runSemanticSearchTool({
        subset: "images",
        embeddingColumn: EMBEDDING_COLUMNS.images,
        query: args.query,
        limit: resolveLimit(args.limit, 10, 30),
        summaryView: "summary",
        buildCandidateFilters: (schema, where, params) => {
          requireSemanticFilters(schema, { country: country.canonical });
          pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
        },
        filtersEcho: { country: country.canonical ?? null },
      });
    },
  );
}
