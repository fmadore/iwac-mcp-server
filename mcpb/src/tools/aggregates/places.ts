import { chartResult } from "../shared/chartResults.js";
import { z } from "zod";
import { ensureView, q, query, queryOne, viewName, viewGeneration } from "../../db.js";
import type { Subset } from "../../config.js";
import { foldSql } from "../shared/fold.js";
import { unevenTextNote } from "../shared/textCoverage.js";
import { CHARTS_UI_META, VIEW } from "../appUi.js";
import { COUNTRIES, emptySelectionNote, errorResult, joinNotes, limitSentence, resolveLimit, rowsToMap, toolMeta, validateEnum, type Server } from "../_shared.js";
import { AGG_SUBSETS, explode, filterInputs, selectionFilters, withScope } from "./shared.js";

const geoCache = new Map<number, { total: number; geocoded: number }>();

const PLACES_OUTPUT = z.object({
  view: z.string(),
  subset: z.string(),
  filters: z.looseObject({}),
  total_matches: z.number(),
  items_with_place: z.number(),
  items_by_country: z.record(z.string(), z.number()).optional(),
  places: z.array(z.looseObject({})),
  ungeocoded: z.array(z.looseObject({})).optional(),
  ungeocoded_mentions: z.number().optional(),
  geocode_coverage: z.object({ total: z.number(), geocoded: z.number() }).optional(),
  note: z.string().optional(),
});

export function registerPlacesTools(server: Server): void {
  // === get_place_distribution =============================================
  server.registerTool(
    "get_place_distribution",
    {
      ...toolMeta("Places on a map"),
      description:
        "Place tags joined to authority coordinates. Separates publication countries from mentioned places; missing geocodes are counted explicitly.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        subset: z.string().optional().describe("articles (default) | publications | references"),
        ...filterInputs(),
        top_n: z.number().int().optional().describe("Geocoded places returned (default 60, max 200)"),
      }),
      outputSchema: PLACES_OUTPUT,
    },
    async (args) => {
      const subsetV = validateEnum(args.subset, AGG_SUBSETS, "subset");
      if (subsetV.err) return errorResult(subsetV.err);
      const subset: Subset = subsetV.canonical ?? "articles";
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);

      const schema = await ensureView(subset);
      if (!schema.has("spatial")) {
        return errorResult({ error: `Subset '${subset}' has no spatial column in this dataset revision` });
      }
      const indexSchema = await ensureView("index");
      const geocoded = indexSchema.has("Coordonnées") && indexSchema.has("Titre") && indexSchema.has("Type");
      const generation = viewGeneration("index");
      let geoCoverage = geoCache.get(generation);
      if (!geoCoverage && geocoded) {
        const counts = await queryOne(
          `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[1]) AS DOUBLE) BETWEEN -90 AND 90 AND TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[2]) AS DOUBLE) BETWEEN -180 AND 180) AS geocoded FROM ${viewName("index")} WHERE ${q("Type")} = 'Lieux'`,
        );
        geoCoverage = { total: Number(counts?.total ?? 0), geocoded: Number(counts?.geocoded ?? 0) };
        if (geoCache.size > 2) geoCache.clear();
        geoCache.set(generation, geoCoverage);
      }
      const top = resolveLimit(args.top_n, 60, 200);

      const filters = await selectionFilters(subset, schema, { ...args, country: country.canonical });
      if (filters.err) return errorResult(filters.err);
      const { echo } = filters;
      return withScope(subset, filters, Boolean(args.keyword), async ({ params, whereSql }) => {
        const totals = await queryOne(
          `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE NULLIF(trim(spatial), '') IS NOT NULL) AS filled
           FROM ${viewName(subset)} ${whereSql}`,
          params,
        );

        // The index stores coordinates as a "lat, lng" string, the same shape the
        // images subset uses. Its latitude and longitude columns repeat the same
        // values, and older revisions lack them, so the string is split and
        // anything that does not parse to two finite numbers is dropped.
        const coordJoin = geocoded
          ? `LEFT JOIN (
               SELECT ${foldSql(q("Titre"))} AS key,
                      TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[1]) AS DOUBLE) AS lat,
                      TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[2]) AS DOUBLE) AS lng
               FROM ${viewName("index")}
               WHERE NULLIF(trim(${q("Coordonnées")}), '') IS NOT NULL
                 AND ${q("Type")} = 'Lieux'
                 AND TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[1]) AS DOUBLE) BETWEEN -90 AND 90
                 AND TRY_CAST(trim(str_split(${q("Coordonnées")}, ',')[2]) AS DOUBLE) BETWEEN -180 AND 180
               QUALIFY ROW_NUMBER() OVER (PARTITION BY ${foldSql(q("Titre"))} ORDER BY "o:id") = 1
             ) g ON g.key = v.key`
          : "";

        const rows = await query(
          `WITH v AS (
             SELECT "o:id" AS id, trim(raw) AS place, ${foldSql("raw")} AS key
             FROM (SELECT "o:id", ${explode("spatial")} FROM ${viewName(subset)} ${whereSql})
             WHERE NULLIF(trim(raw), '') IS NOT NULL
           )
           SELECT v.place, COUNT(DISTINCT v.id) AS count${geocoded ? ", any_value(g.lat) AS lat, any_value(g.lng) AS lng" : ""}
           FROM v ${coordJoin}
           GROUP BY v.place ORDER BY count DESC, v.place`,
          params,
        );

        const places: Record<string, unknown>[] = [];
        const ungeocoded: Record<string, unknown>[] = [];
        let ungeocodedMentions = 0;
        let ungeocodedPlaces = 0;
        let mapped = 0;
        for (const r of rows) {
          const lat = r.lat == null ? null : Number(r.lat);
          const lng = r.lng == null ? null : Number(r.lng);
          const count = Number(r.count);
          if (
            lat !== null &&
            lng !== null &&
            Number.isFinite(lat) &&
            Number.isFinite(lng) &&
            Math.abs(lat) <= 90 &&
            Math.abs(lng) <= 180
          ) {
            mapped++;
            if (places.length < top.value) places.push({ place: String(r.place), count, lat, lng });
          } else {
            ungeocodedMentions += count;
            ungeocodedPlaces++;
            if (ungeocoded.length < 25) ungeocoded.push({ place: String(r.place), count });
          }
        }

        const total = Number(totals?.n ?? 0);
        const filled = Number(totals?.filled ?? 0);
        const counted = rows.reduce((sum, r) => sum + Number(r.count), 0);

        // Two different geographies, deliberately: where the items were PUBLISHED
        // (per-country counts) against where they LOOK (the named places). The map
        // shades the first and bubbles the second, which is the comparison worth
        // drawing — a press that covers itself reads very differently from one
        // that covers elsewhere.
        const byCountry =
          subset !== "references" && schema.has("country")
            ? rowsToMap(
                await query(
                  `SELECT trim(raw) AS k, COUNT(DISTINCT "o:id") AS c
                 FROM (SELECT "o:id", ${explode("country")} FROM ${viewName(subset)} ${whereSql})
                 WHERE NULLIF(trim(raw), '') IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1`,
                  params,
                ),
              )
            : {};

        return chartResult({
          view: VIEW.places,
          subset,
          filters: echo,
          total_matches: total,
          items_with_place: filled,
          ...(Object.keys(byCountry).length ? { items_by_country: byCountry } : {}),
          places,
          ...(ungeocoded.length ? { ungeocoded, ungeocoded_mentions: ungeocodedMentions } : {}),
          geocode_coverage: geoCoverage,
          note: joinNotes(
            await emptySelectionNote(subset, schema, total, args),
            filters.note,
            args.keyword && (await unevenTextNote(subset, schema, ["country"], filters.others)),
            limitSentence(top, "top_n"),
            mapped > places.length &&
              `Showing the ${places.length} most tagged of ${mapped} geocoded places${top.value < top.max ? `; raise top_n (max ${top.max}) for more` : ""}.`,
            ungeocodedPlaces > ungeocoded.length &&
              `'ungeocoded' lists ${ungeocoded.length} of ${ungeocodedPlaces} places; ungeocoded_mentions counts all of them.`,
            `The loaded authority index has ${geoCoverage?.geocoded ?? 0} geocoded places of ${geoCoverage?.total ?? 0}. A named ` +
            `place with no geocoded index entry is listed under 'ungeocoded' with its count, not dropped.`,
            counted > filled && `An item naming several places counts under each: the counts of all places sum to ${counted}, over ${filled} items.`,
          ),
        });
      });
    },
  );
}
