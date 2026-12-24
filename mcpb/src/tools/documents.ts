import { z } from "zod";
import { ensureView, type Bindable } from "../db.js";
import {
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  detailResult,
  errorResult,
  itemId,
  allTermsFilter,
  pipeValueFilterIfExists,
  rankedKeyword,
  resolveLimit,
  runListQuery,
  searchOrder,
  textOffsetParam,
  textResult,
  toolMeta,
  validateEnum,
  type Server,
} from "./_shared.js";

export function registerDocumentTools(server: Server): void {
  // === search_documents ====================================================
  server.registerTool(
    "search_documents",
    {
      ...toolMeta("Search documents"),
      description:
        "Search the small documents subset (under 50: reports, minutes and flyers of Islamic associations, decrees, project " +
        "papers; mostly Burkina Faso). Documents are French; English terms match only the English AI description. `limit: 50` alone lists them all.",
      inputSchema: z.strictObject({
        keyword: z.string().optional().describe('Concept keyword; every word must occur in the title, OCR, French/English AI descriptions or subject; "quote" a phrase'),
        country: countryParam({ nigeria: true, note: "Corpus is mostly Burkina Faso/Togo/Benin" }),
        limit: z.number().int().optional().describe("Default 15, max 50"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("documents");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const limit = resolveLimit(args.limit, 15, 50);
      const offset = capOffset(args.offset);
      const where: string[] = [];
      const params: Bindable[] = [];

      const keywordError = allTermsFilter("documents", schema, where, params, args.keyword);
      if (keywordError) return errorResult({ error: keywordError });
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);

      return textResult(
        await runListQuery({
          subset: "documents",
          where,
          params,
          cols: colsFor("documents", schema, "summary"),
          order: searchOrder("documents", schema, undefined, await rankedKeyword("documents", args.keyword)),
          limit,
          offset,
        }),
      );
    },
  );

  // === get_document ========================================================
  server.registerTool(
    "get_document",
    {
      ...toolMeta("Get document details"),
      description:
        "Get one document (by id): full metadata, AI description, and OCR text, in 25k-char parts " +
        "(follow `next_offset`). Pass a `keyword` to get ~2000-char excerpts around each match instead, " +
        "useful for long documents.",
      inputSchema: z.strictObject({
        document_id: itemId("documents"),
        keyword: z
          .string()
          .optional()
          .describe("Return excerpts around matches instead of the full OCR (accent-insensitive)"),
        context_chars: z.number().int().optional().describe("Default 2000, max 5000"),
        max_excerpts: z.number().int().optional().describe("Default 10, max 25"),
        offset: textOffsetParam(),
      }),
    },
    ({ document_id, keyword, context_chars, max_excerpts, offset }) =>
      detailResult("documents", "Document", document_id, {
        key: "ocr_text",
        keyword,
        contextChars: context_chars,
        maxExcerpts: max_excerpts,
        offset,
      }),
  );
}
