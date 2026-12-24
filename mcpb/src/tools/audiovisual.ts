import { z } from "zod";
import { ensureView, type Bindable } from "../db.js";
import {
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  detailResult,
  equalsFilterIfExists,
  errorResult,
  itemId,
  allTermsFilter,
  likeFilterIfExists,
  MEDIUM_VALUES,
  pipeValueFilterIfExists,
  pubDateOrder,
  rankedKeyword,
  searchOrder,
  sortParam,
  resolveLimit,
  runListQuery,
  SOURCE_TYPE_VALUES,
  subjectFilter,
  textOffsetParam,
  textResult,
  toolMeta,
  validateEnum,
  type Server,
} from "./_shared.js";

export function registerAudiovisualTools(server: Server): void {
  // === search_audiovisual ==================================================
  server.registerTool(
    "search_audiovisual",
    {
      ...toolMeta("Search audiovisual materials"),
      description:
        "Search audiovisual materials: francophone web video from Burkina Faso, Togo and Benin (TV reports, association " +
        "and campus recordings), plus deposited Nigerian Hausa/Arabic recordings. `keyword` matches title, creator, " +
        "publisher, places, the item's description (the richest text most items have) and its transcription where one " +
        "exists (`has_transcription`). Web videos carry `external_url` (where to watch); the deposited discs " +
        "(`source_type`) are mostly not online, but nearly all are transcribed.",
      inputSchema: z.strictObject({
        keyword: z.string().optional().describe('Every word must occur across the title/metadata fields; "quote" a phrase'),
        country: countryParam({ nigeria: true, note: "No Niger or Ivorian items" }),
        language: z.string().optional().describe("Exact language value, e.g. Français | Haoussa | Arabe | Anglais | Mooré"),
        medium: z.string().optional().describe("Exact carrier medium: Vidéo sur le web | DVD | CD (validated, accents optional)"),
        // The channel/broadcaster facet. Substring, not exact: the stored values
        // are full institutional names ("RTB - Radiodiffusion Télévision du
        // Burkina"), and a caller asking for RTB should not have to type that.
        publisher: z
          .string()
          .optional()
          .describe("Substring on the publishing channel/broadcaster, e.g. RTB | AEEM | CERFI"),
        // No row counts here: the YouTube harvest is still running, so any
        // number written into a tool description is stale within the week.
        source_type: z
          .string()
          .optional()
          .describe("youtube (harvested web video, the large majority) | deposited (Nigerian discs, 47)"),
        subject: z.string().optional().describe("Subject tag. Under 2% of items carry one: prefer publisher or keyword"),
        sort: sortParam(),
        limit: z.number().int().optional().describe("Default 20, max 50"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("audiovisual");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      // medium is a closed vocabulary — validate it like country/polarity so a
      // typo returns {error, valid_values} instead of a silent zero.
      const medium = validateEnum(args.medium, MEDIUM_VALUES, "medium");
      if (medium.err) return errorResult(medium.err);
      const sourceType = validateEnum(args.source_type, SOURCE_TYPE_VALUES, "source_type");
      if (sourceType.err) return errorResult(sourceType.err);
      const limit = resolveLimit(args.limit, 20, 50);
      const offset = capOffset(args.offset);
      const where: string[] = [];
      const params: Bindable[] = [];

      const keywordError = allTermsFilter("audiovisual", schema, where, params, args.keyword);
      if (keywordError) return errorResult({ error: keywordError });
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      pipeValueFilterIfExists(schema, where, params, "language", args.language);
      const tagNote = await subjectFilter("audiovisual", schema, where, params, args.subject);
      likeFilterIfExists(schema, where, params, "publisher", args.publisher);
      equalsFilterIfExists(schema, where, params, "medium", medium.canonical);
      equalsFilterIfExists(schema, where, params, "source_type", sourceType.canonical);

      const env = await runListQuery({
        subset: "audiovisual",
        where,
        params,
        cols: colsFor("audiovisual", schema, "summary"),
        order: searchOrder("audiovisual", schema, args.sort, await rankedKeyword("audiovisual", args.keyword)),
        limit,
        offset,
      });
      if (tagNote) env.note = tagNote;
      return textResult(env);
    },
  );

  // === list_audiovisual ====================================================
  server.registerTool(
    "list_audiovisual",
    {
      ...toolMeta("List audiovisual materials"),
      description:
        "List audiovisual materials, newest first (francophone web video from Burkina Faso, Togo and Benin; deposited Nigerian Hausa/Arabic recordings). Filter by country, publishing channel or `source_type`.",
      inputSchema: z.strictObject({
        country: countryParam({ nigeria: true, note: "No Niger or Ivorian items" }),
        publisher: z
          .string()
          .optional()
          .describe("Substring on the publishing channel/broadcaster, e.g. RTB | AEEM | CERFI"),
        // No row counts here: the YouTube harvest is still running, so any
        // number written into a tool description is stale within the week.
        source_type: z
          .string()
          .optional()
          .describe("youtube (harvested web video, the large majority) | deposited (Nigerian discs, 47)"),
        limit: z.number().int().optional().describe("Default 20, max 50"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("audiovisual");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const sourceType = validateEnum(args.source_type, SOURCE_TYPE_VALUES, "source_type");
      if (sourceType.err) return errorResult(sourceType.err);
      const limit = resolveLimit(args.limit, 20, 50);
      const offset = capOffset(args.offset);
      const where: string[] = [];
      const params: Bindable[] = [];
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      likeFilterIfExists(schema, where, params, "publisher", args.publisher);
      equalsFilterIfExists(schema, where, params, "source_type", sourceType.canonical);

      return textResult(
        await runListQuery({
          subset: "audiovisual",
          where,
          params,
          cols: colsFor("audiovisual", schema, "summary"),
          order: pubDateOrder(schema),
          limit,
          offset,
        }),
      );
    },
  );

  // === get_audiovisual =====================================================
  server.registerTool(
    "get_audiovisual",
    {
      ...toolMeta("Get audiovisual details"),
      description:
        "Get one audiovisual record by id: full description and transcription (where one exists), creator/publishing channel, duration, medium, subjects, places, language, rights, source, and its links: `url` (the IWAC page, the one to cite), `external_url` (where a video plays), `media_url` (a file, rare). A long transcription comes in 25k-char parts (follow `next_offset`); `keyword` returns excerpts instead.",
      // No context_chars/max_excerpts: the excerpt window keeps get_document's
      // defaults. `offset` is not optional in the same way: without it, a
      // transcription past 25k characters cannot be read whole at all.
      inputSchema: z.strictObject({
        audiovisual_id: itemId("audiovisual"),
        keyword: z.string().optional(),
        offset: textOffsetParam(),
      }),
    },
    // A recorded sermon transcribes to hundreds of thousands of characters (the
    // longest public one is ~470k, ~120k tokens), and the uncapped body got the
    // whole result discarded by the client. Same parts and excerpt path as an
    // article's OCR.
    ({ audiovisual_id, keyword, offset }) =>
      detailResult("audiovisual", "Audiovisual item", audiovisual_id, { key: "transcription", keyword, offset }),
  );
}
