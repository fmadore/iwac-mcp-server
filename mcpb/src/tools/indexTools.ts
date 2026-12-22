import { z } from "zod";
import { ensureView, getById, q, selectList, type Bindable } from "../db.js";
import {
  canonicalUrlSql,
  capOffset,
  colsFor,
  COUNTRIES,
  countryParam,
  equalsFilterIfExists,
  errorResult,
  externalIdFilter,
  externalIdKey,
  INDEX_TYPES,
  indexFreqOrder,
  EMPTY_KEYWORD_ERROR,
  keywordHasNoTerms,
  keywordTerms,
  MAX_KEYWORD_TERMS,
  pipeValueEquals,
  pipeValueFilterIfExists,
  resolveLimit,
  runListQuery,
  sameAsField,
  substringMatch,
  textResult,
  toolMeta,
  validateEnum,
  type Server,
} from "./_shared.js";

export function registerIndexTools(server: Server): void {
  // === search_index ========================================================
  server.registerTool(
    "search_index",
    {
      ...toolMeta("Search authority index"),
      description:
        "Search the IWAC authority index (persons, places, organisations, events, subjects) by name, " +
        "or look one up by its Wikidata QID, ORCID iD or OpenAlex author id (bare or as a URL). " +
        "Accent/case-insensitive. Rows carry `same_as`: the entry's Wikidata / ORCID / OpenAlex URLs, where curated.",
      inputSchema: z.strictObject({
        keyword: z
          .string()
          .describe(
            'Every word must occur in the entry title (any order); "quote" a phrase, give a whole alternate title, ' +
              "or an identifier (Q55725595, 0000-0003-0959-2092, A5000010243)",
          ),
        index_type: z
          .string()
          .optional()
          .describe(
            "Exact type (accents optional), validated against: Personnes | Lieux | Organisations | " +
              "Événements | Sujets | Notices d'autorité. An unrecognised value returns an error listing the valid types.",
          ),
        limit: z.number().int().optional().describe("Default 20, max 100"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("index");
      const indexType = validateEnum(args.index_type, INDEX_TYPES, "index_type");
      if (indexType.err) return errorResult(indexType.err);
      const limit = resolveLimit(args.limit, 20, 100);
      const offset = capOffset(args.offset);
      // Asymmetric on purpose: the canonical title must contain every term of
      // the keyword ("Dahomey" finds "Bénin (Dahomey)"-style entries, "Niasse
      // Ibrahim" finds "Ibrahim Niasse"), while alternate titles are a
      // pipe-separated controlled list matched whole so a partial alias never
      // drags in unrelated entries.
      const terms = keywordTerms(args.keyword);
      if (terms.length > MAX_KEYWORD_TERMS)
        return errorResult({ error: `A keyword matches at most ${MAX_KEYWORD_TERMS} terms; quote a phrase or narrow it` });
      if (keywordHasNoTerms(args.keyword, terms)) return errorResult({ error: EMPTY_KEYWORD_ERROR });
      const namePredicates: string[] = [];
      const params: Bindable[] = [];
      // A blank keyword keeps matching every entry, as the bare substring did.
      const titleTerms = (terms.length ? terms : [""]).map(substringMatch);
      if (schema.has("Titre")) {
        namePredicates.push(`(${titleTerms.map((term) => term.sql(q("Titre"))).join(" AND ")})`);
        for (const term of titleTerms) params.push(term.param);
      }
      if (schema.has("Titre alternatif")) {
        namePredicates.push(pipeValueEquals(q("Titre alternatif")));
        params.push(args.keyword.replace(/["“”„«»]/g, "").trim());
      }
      // An identifier is matched exactly against its own column and OR-ed in, so
      // it adds the one record it names without disturbing title matching.
      const idFilter = externalIdFilter(schema, externalIdKey(args.keyword));
      if (idFilter) {
        namePredicates.push(idFilter.sql);
        params.push(idFilter.param);
      }
      if (namePredicates.length === 0) {
        return errorResult({ error: "The index subset has no title columns in this dataset revision" });
      }
      const where: string[] = [`(${namePredicates.join(" OR ")})`];
      equalsFilterIfExists(schema, where, params, "Type", indexType.canonical);
      return textResult(
        await runListQuery({
          subset: "index",
          where,
          params,
          cols: colsFor("index", schema, "summary"),
          orderBy: indexFreqOrder(schema),
          limit,
          offset,
        }),
      );
    },
  );

  // === get_index_entry =====================================================
  server.registerTool(
    "get_index_entry",
    {
      ...toolMeta("Get index entry details"),
      description:
        "Get full details of an authority index record (person, place, organisation, event, subject) by id " +
        "(raw dataset columns, French names — Titre, Prénom, Coordonnées…), plus `url` and `same_as`: its Wikidata, " +
        "ORCID and OpenAlex URLs where curated.",
      inputSchema: z.strictObject({ entry_id: z.number().int() }),
    },
    async ({ entry_id }) => {
      const schema = await ensureView("index");
      // Raw columns (bare ids included), plus the same `same_as` URLs that
      // search_index rows carry, so the entry can be linked out as returned.
      const sameAs = sameAsField(["wikidata", "orcid", "openalex"]);
      // `url` is the canonical page every other tool returns (shared/urls.ts);
      // the stored `iwac_url` is left out, since it kept the old `/s/…` form
      // until the dataset was regenerated and would offer a second link to cite.
      const extra = selectList(schema, [
        [canonicalUrlSql(schema), "url", ["o:id"]],
        [sameAs.expr, "same_as", sameAs.requires],
      ]);
      const all = schema.has("iwac_url") ? `* EXCLUDE (${q("iwac_url")})` : "*";
      const row = await getById("index", extra ? `${all}, ${extra}` : all, entry_id);
      if (!row) return errorResult({ error: `Index entry ${entry_id} not found` });
      return textResult(row);
    },
  );

  // === list_subjects / list_locations / list_persons =======================
  registerIndexListTool(server, "list_subjects", "Sujets", "curated subject tags (sujets / themes)", false, 50, 200);
  registerIndexListTool(server, "list_locations", "Lieux", "geographic locations and places (lieux)", true, 50, 200);
  registerIndexListTool(server, "list_persons", "Personnes", "persons and public figures (personnes)", true, 50, 200);
}

// -----------------------------------------------------------------------------
// Generic "list one index Type, ranked by frequency" tool
// -----------------------------------------------------------------------------

interface IndexListArgs {
  country?: string;
  limit?: number;
  offset?: number;
}

function registerIndexListTool(
  server: Server,
  name: "list_subjects" | "list_locations" | "list_persons",
  indexType: string,
  englishLabel: string,
  withCountry: boolean,
  defaultLimit: number,
  maxLimit: number,
): void {
  const typeLower = indexType.toLowerCase();

  // For the country-filtered lists, spell out the semantics that surprised testers:
  // the filter is "appears in records from country X", not "located in X", and the
  // frequency ranking is collection-wide, so foreign places (e.g. La Mecque) and
  // high-frequency entries from elsewhere legitimately appear under a country filter.
  const countrySemantics = withCountry
    ? ` The optional 'country' filter selects entries that APPEAR IN records from that country ` +
      `(mentioned-in, not located-in), ranked by collection-wide 'frequency' — so foreign and ` +
      `cross-border entries can appear. Nigeria reaches only the few entries its references and ` +
      `audiovisual records mention (frequency counts those, articles and publications).`
    : "";

  const meta = {
    ...toolMeta(`List ${typeLower} from the index`),
    description: `List ${englishLabel} from the IWAC index, sorted by frequency (most-referenced first).${countrySemantics}`,
  };
  const commonSchema = {
    limit: z.number().int().optional().describe(`Default ${defaultLimit}, max ${maxLimit}`),
    offset: z.number().int().optional(),
  };

  const handler = async (args: IndexListArgs) => {
    const schema = await ensureView("index");
    const country = validateEnum(args.country, COUNTRIES, "country");
    if (country.err) return errorResult(country.err);
    const limit = resolveLimit(args.limit, defaultLimit, maxLimit);
    const offset = capOffset(args.offset);
    if (!schema.has("Type")) {
      return errorResult({ error: "The index subset has no Type column in this dataset revision" });
    }
    const where: string[] = [`${q("Type")} = ?`];
    const params: Bindable[] = [indexType];
    if (withCountry) {
      pipeValueFilterIfExists(schema, where, params, "countries", country.canonical);
    }
    // The country-filtered lists also return `countries`, so the caller can see
    // WHY an entry matched a country it isn't located in.
    const env = await runListQuery({
      subset: "index",
      where,
      params,
      cols: colsFor("index", schema, withCountry ? "listCountries" : "list"),
      orderBy: indexFreqOrder(schema),
      limit,
      offset,
    });
    if (withCountry && country.canonical) {
      env.note =
        `country filters to ${typeLower} that appear in records from ${country.canonical} ` +
        `(mentioned-in, not located-in); 'frequency' is each entry's collection-wide total, not a count within ${country.canonical}.`;
    }
    return textResult(env);
  };

  // Two literal registrations (instead of one Record<string, ZodTypeAny> schema)
  // so zod inference survives and the handler args stay typed without casts.
  if (withCountry) {
    server.registerTool(
      name,
      {
        ...meta,
        inputSchema: z.strictObject({
          ...commonSchema,
          country: countryParam({
            nigeria: true,
            note: `Selects ${typeLower} MENTIONED IN records from that country, not entities located there`,
          }),
        }),
      },
      handler,
    );
  } else {
    server.registerTool(name, { ...meta, inputSchema: z.strictObject(commonSchema) }, handler);
  }
}
