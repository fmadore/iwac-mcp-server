import { aggregateFilters, filterInputs, selectionFilters } from "./aggregates/shared.js";
import { bodyColumn } from "./shared/research.js";
import { dateInterval } from "./shared/filters.js";
import { hasTextSql, textPercents, textShares, unevenTextNote } from "./shared/textCoverage.js";
import type { ChartPayload, Coverage } from "../viewContract.js";
import { chartResult } from "./shared/chartResults.js";
import { viewResult } from "./shared/results.js";
import { z } from "zod";
import { ensureView, q, query, queryOne, queryScalarSingle, viewName, type Bindable } from "../db.js";
import { config, ALL_SUBSETS, type Subset } from "../config.js";
import { isDatasetAccessError } from "../hf.js";
import { CHARTS_UI_META, ENTRY_POINT_UI_META, VIEW } from "./appUi.js";
import {
  COUNTRIES,
  countryParam,
  DEFAULT_SENTIMENT_MODEL,
  emptySelectionNote,
  errorResult,
  HIJRI_MONTHS,
  hijriPart,
  pipeValueFilterIfExists,
  requireHijriColumns,
  rowsToMap,
  sentimentCols,
  toolMeta,
  validateEnum,
  type Server,
} from "./_shared.js";

// The parquet encodes missing values as empty strings, not NULLs, so date
// aggregates must NULLIF-guard or MIN() returns "" and the range collapses.
const DATE_EXPR = `NULLIF(trim(CAST(pub_date AS VARCHAR)), '')`;

const TEXT_PERCENT = (hasText: string) => `CAST(round(100.0 * COUNT(*) FILTER (WHERE ${hasText}) / COUNT(*)) AS INTEGER) AS fulltext_percent`;

// Subsets get_temporal_distribution accepts: everything with a pub_date column.
// (The index subset's first/last_occurrence mean something else entirely.)
const TEMPORAL_SUBSETS = ["articles", "publications", "references", "documents", "audiovisual", "images"] as const;
// `lunar_month` collapses the year axis entirely — all Ramadans together, all
// Dhu al-Hijjas together. It is the one bucket a Gregorian axis structurally
// cannot produce: the lunar year drifts ~11 days a year, so over 1961-2025 a
// single lunar month smears across all twelve Gregorian ones. Only valid with
// calendar=hijri.
const GRANULARITIES = ["year", "month", "lunar_month"] as const;
const CALENDARS = ["gregorian", "hijri"] as const;
const GROUP_FIELDS = ["country", "newspaper"] as const;

// Output schemas (stats family): these tools have small, stable envelopes, so
// declaring outputSchema + returning structuredContent is cheap and gives
// programmatic clients a real contract. Row objects stay loose because visible
// columns vary with the dataset revision. NOTE: result compaction strips null
// values, so anything that can be null is `optional` here rather than nullable.
const COLLECTION_STATS_OUTPUT = z.object({
  view: z.string(),
  collection_name: z.string(),
  dataset_url: z.string(),
  subset_counts: z.record(z.string(), z.number()),
  failed_subsets: z.array(z.string()).optional(),
  total_records: z.number(),
  fulltext_coverage: z.record(z.string(), z.looseObject({})).optional(),
  fulltext_note: z.string().optional(),
  articles_by_country: z.record(z.string(), z.number()).optional(),
  article_fulltext_percent: z.looseObject({}).optional(),
  newspaper_count: z.number().optional(),
  date_range: z.looseObject({ earliest: z.string(), latest: z.string() }).optional(),
});

const NEWSPAPER_STATS_OUTPUT = z.object({
  view: z.string(),
  country_filter: z.string().optional(),
  total_newspapers: z.number(),
  total_articles: z.number(),
  newspapers: z.array(z.looseObject({})),
});

const COUNTRY_COMPARISON_OUTPUT = z.object({
  view: z.string(),
  total_countries: z.number(),
  polarity_model: z.string().optional(),
  countries: z.array(z.looseObject({})),
});

const TEMPORAL_OUTPUT = z.object({
  view: z.string(),
  subset: z.string(),
  granularity: z.string(),
  calendar: z.string().optional(),
  group_by: z.string().optional(),
  filters: z.looseObject({}),
  total_matches: z.number(),
  dated_count: z.number(),
  undated_count: z.number(),
  // Hijri only: items that DO carry a Gregorian date but not a precise enough
  // one to place in a lunar month. Distinct from undated_count, and reported
  // separately so a lunar total is never mistaken for the subset total.
  imprecise_date_count: z.number().optional(),
  invalid_date_count: z.number().optional(),
  month_labels: z.record(z.string(), z.string()).optional(),
  normalize_by: z.string().optional(),
  denominators: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  share_percent: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  denominator_filters: z.looseObject({}).optional(),
  distribution: z.record(z.string(), z.number()).optional(),
  distribution_by_group: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  note: z.string().optional(),
});

const OTHER_GROUPS = "(other groups)";

/**
 * Characters of month-by-group series one answer may hold. They are nearly all
 * digits and tokenize densely (~1.75 characters a token, against ~3 for prose),
 * so PAGE_CHAR_BUDGET would let them past the 20,000-token response gate:
 * every newspaper by month ran to 31,641 tokens, and twice that normalized.
 */
const SERIES_CHAR_BUDGET = 28_000;

type Series = Record<string, Record<string, number>>;

/**
 * Each bucket's count as a percentage of its denominator. A bucket with items
 * and no match is a true 0; one without a denominator is left out. Shares under
 * 1% keep two significant digits, so a small one is not rounded to nothing.
 */
export function sharePercent(counts: Series, denominators: Series): Series {
  const percent = (count: number, base: number) => {
    const share = (100 * count) / base;
    return Number(share < 1 ? share.toPrecision(2) : share.toFixed(1));
  };
  return Object.fromEntries(
    Object.entries(denominators).map(([group, bases]) => [
      group,
      Object.fromEntries(
        Object.entries(bases).filter(([, base]) => base > 0).map(([bucket, base]) => [bucket, percent(counts[group]?.[bucket] ?? 0, base)]),
      ),
    ]),
  );
}

/** The series a stored country or newspaper counts under. NULL and blank are
 * one group, in the counts and in the denominators they are divided by. */
const groupName = (value: unknown): string => String(value ?? "").trim() || "(none)";

/**
 * The model's copy of a grouped distribution too long for one answer: the
 * largest groups whole, the rest summed into one series so the counts still
 * total. Undefined when everything fits. The chart gets the full copy.
 * `shares` is false when even one group and the rest leave no room for the
 * percentages (sixty years of months, twice over, against their denominators).
 */
export function foldSmallGroups(
  counts: Series,
  denominators: Series | undefined,
  budget = SERIES_CHAR_BUDGET,
): { counts: Series; denominators?: Series; kept: number; others: number; shares: boolean } | undefined {
  const chars = (series: Series | undefined) => (series ? JSON.stringify(series).length : 0);
  // The denominators count twice: the answer also gives a share for each.
  const size = (c: Series, d: Series | undefined) => chars(c) + 2 * chars(d);
  const total = (name: string) => Object.values(counts[name] ?? {}).reduce((a, b) => a + b, 0);
  const names = [...new Set([...Object.keys(counts), ...Object.keys(denominators ?? {})])]
    .map((name) => ({ name, n: total(name) }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1))
    .map(({ name }) => name);
  if (names.length < 2 || size(counts, denominators) <= budget) return undefined;
  const fold = (source: Series, kept: number): Series => {
    const out: Series = {};
    for (const [i, name] of names.entries()) {
      const series = source[name];
      if (!series) continue;
      if (i < kept) {
        out[name] = series;
        continue;
      }
      out[OTHER_GROUPS] ??= {};
      const rest = out[OTHER_GROUPS];
      for (const [bucket, n] of Object.entries(series)) rest[bucket] = (rest[bucket] ?? 0) + n;
    }
    const rest = out[OTHER_GROUPS];
    if (rest) out[OTHER_GROUPS] = Object.fromEntries(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
    return out;
  };
  for (let kept = names.length - 1; kept > 0; kept--) {
    const result = { counts: fold(counts, kept), ...(denominators ? { denominators: fold(denominators, kept) } : {}) };
    const shares = size(result.counts, result.denominators) <= budget;
    if (kept === 1 || shares) return { ...result, kept, others: names.length - kept, shares };
  }
  return undefined;
}

export function registerStatsTools(server: Server): void {
  // === get_collection_stats ===============================================
  server.registerTool(
    "get_collection_stats",
    {
      ...toolMeta("Collection statistics"),
      description:
        "Overall statistics for every IWAC subset, including `fulltext_coverage`: how many items carry searchable " +
        "full text, and for articles the share by country and decade. A keyword count is a full-text census only " +
        "within that coverage.",
      _meta: ENTRY_POINT_UI_META,
      inputSchema: z.strictObject({}),
      outputSchema: COLLECTION_STATS_OUTPUT,
    },
    async () => {
      // Count every subset in parallel; a subset that fails to load is listed
      // in failed_subsets (a null count would be stripped by the result
      // compaction and read as silence) rather than swallowed. The articles
      // schema is captured from the same fan-out — re-awaiting ensureView after
      // a failure would retry the download OUTSIDE this error handling and
      // throw away the graceful envelope the fan-out just built.
      const entries = await Promise.all(
        ALL_SUBSETS.map(async (s) => {
          try {
            const schema = await ensureView(s);
            const hasText = hasTextSql(schema);
            const row = await queryOne(
              `SELECT COUNT(*) AS n${hasText ? `, COUNT(*) FILTER (WHERE ${hasText}) AS ft` : ""} FROM ${viewName(s)}`,
            );
            const n = Number(row?.n ?? 0);
            const ft = hasText ? Number(row?.ft ?? 0) : null;
            return [s, n, schema, ft, null] as const;
          } catch (err) {
            console.error(`[iwac] get_collection_stats: subset ${s} unavailable: ${(err as Error).message}`);
            return [s, null, null, null, err] as const;
          }
        }),
      );
      // Nothing loaded is a failure, not an empty collection: a payload of
      // zero counts would read as "the collection is empty". A refused
      // private-dataset token says what to fix; anything else is an outage.
      if (entries.every(([, n]) => n === null)) {
        const access = entries.map(([, , , , err]) => err).find(isDatasetAccessError);
        return errorResult({
          error:
            access?.message ??
            "No IWAC subset could be loaded: the dataset cache is unavailable and Hugging Face could not be reached.",
          failed_subsets: entries.map(([s]) => s),
        });
      }
      const counts: Record<string, number> = {};
      const failed: string[] = [];
      const coverage: Record<string, Coverage> = {};
      for (const [s, n, , ft] of entries) {
        if (n === null) {
          failed.push(s);
          continue;
        }
        counts[s] = n;
        // The public dataset masks full text per row (the `OCR_is_public` flag
        // mirrors whether the source content is public on islam.zmo.de). Stating
        // the ratio is the difference between "1,200 articles mention charia"
        // meaning "of the whole corpus" and "of the ~56% that are searchable".
        if (ft !== null && n > 0) {
          coverage[s] = { with_fulltext: ft, total: n, percent: Math.round((ft / n) * 100) };
        }
      }

      // Empty set when articles failed to load: the article-specific extras
      // below are skipped and the subset-count envelope still goes out.
      const schema = entries.find(([s]) => s === "articles")?.[2] ?? new Set<string>();
      const payload: z.output<typeof COLLECTION_STATS_OUTPUT> & ChartPayload<"collection"> & Record<string, unknown> = {
        view: VIEW.collection,
        collection_name: "Islam West Africa Collection (IWAC)",
        dataset_url: `https://huggingface.co/datasets/${config.datasetRepo}`,
        subset_counts: counts,
        ...(failed.length ? { failed_subsets: failed } : {}),
        total_records: Object.values(counts).reduce<number>((a, b) => a + b, 0),
        ...(Object.keys(coverage).length
          ? {
              fulltext_coverage: coverage,
              fulltext_note: config.privateDataset
                ? "PRIVATE full mirror: coverage counts non-empty OCR, including restricted source content. Missing OCR may still limit keyword results."
                : "PUBLIC dataset: full text (OCR) ships only for items whose source is public on islam.zmo.de. A " +
                  "keyword reaches every item's title, tags and AI abstract, but the text of the items counted above " +
                  "only, so report keyword totals as a floor. That share differs widely by decade, country and " +
                  "newspaper: compare those by subject tag, not by keyword.",
            }
          : {}),
      };
      // Independent scans of articles, run side by side. Results are assigned
      // in a fixed order below, so the payload's key order does not depend on
      // which query finishes first.
      const shares = (by: "country" | "decade") => (config.privateDataset ? [] : textShares("articles", schema, by));
      const [textByCountry, textByDecade, byCountry, newspaperCount, dateRow] = await Promise.all([
        shares("country"),
        shares("decade"),
        schema.has("country")
          ? query(
              `SELECT country AS k, COUNT(*) AS c FROM ${viewName("articles")} WHERE NULLIF(trim(country), '') IS NOT NULL GROUP BY country ORDER BY c DESC, k`,
            )
          : undefined,
        schema.has("newspaper")
          ? queryScalarSingle<number | bigint>(
              `SELECT COUNT(DISTINCT NULLIF(trim(newspaper), '')) FROM ${viewName("articles")}`,
            )
          : undefined,
        schema.has("pub_date")
          ? queryOne(`SELECT MIN(${DATE_EXPR}) AS earliest, MAX(${DATE_EXPR}) AS latest FROM ${viewName("articles")}`)
          : undefined,
      ]);
      if (byCountry) payload.articles_by_country = rowsToMap(byCountry);
      if (textByCountry.length || textByDecade.length)
        payload.article_fulltext_percent = { by_country: textPercents(textByCountry), by_decade: textPercents(textByDecade) };
      if (schema.has("newspaper")) payload.newspaper_count = Number(newspaperCount ?? 0);
      if (dateRow?.earliest) {
        payload.date_range = {
          earliest: String(dateRow.earliest).slice(0, 10),
          latest: String(dateRow.latest).slice(0, 10),
        };
      }
      return chartResult(payload);
    },
  );

  // === get_newspaper_stats ================================================
  server.registerTool(
    "get_newspaper_stats",
    {
      ...toolMeta("Newspaper statistics"),
      description:
        "Per-newspaper press outlet article counts, share with full text and publication date ranges, filterable by country (journaux / media titles).",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        country: countryParam(),
      }),
      outputSchema: NEWSPAPER_STATS_OUTPUT,
    },
    async (args) => {
      const schema = await ensureView("articles");
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      if (!schema.has("newspaper")) {
        return chartResult({
          view: VIEW.newspapers,
          country_filter: country.canonical,
          total_newspapers: 0,
          total_articles: 0,
          newspapers: [],
        });
      }
      const where: string[] = [];
      const params: Bindable[] = [];
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      // The parquet stores missing newspapers as "" — exclude them from the
      // per-newspaper grouping so a phantom empty-name row doesn't inflate
      // total_newspapers (get_collection_stats already counts distinct
      // non-empty names; the two tools must agree).
      const groupWhereSql = `WHERE ${[...where, `NULLIF(trim(newspaper), '') IS NOT NULL`].join(" AND ")}`;
      const hasDate = schema.has("pub_date");
      const dateCols = hasDate ? `, MIN(${DATE_EXPR}) AS earliest_date, MAX(${DATE_EXPR}) AS latest_date` : "";
      const hasText = hasTextSql(schema);
      const textCol = hasText ? `, ${TEXT_PERCENT(hasText)}` : "";
      const [rows, rawTotal] = await Promise.all([
        query(
          `SELECT newspaper, country, COUNT(*) AS article_count${textCol}${dateCols}
           FROM ${viewName("articles")} ${groupWhereSql}
           GROUP BY newspaper, country
           ORDER BY article_count DESC, newspaper, country`,
          params,
        ),
        queryScalarSingle<number | bigint>(`SELECT COUNT(*) FROM ${viewName("articles")} ${whereSql}`, params),
      ]);
      const total = Number(rawTotal ?? 0);
      return chartResult({
        view: VIEW.newspapers,
        country_filter: country.canonical,
        total_newspapers: rows.length,
        total_articles: total,
        newspapers: rows,
      });
    },
  );

  // === get_country_comparison ============================================
  server.registerTool(
    "get_country_comparison",
    {
      ...toolMeta("Compare countries"),
      description:
        `Compare article counts, share with full text, newspaper counts, date ranges, and ${DEFAULT_SENTIMENT_MODEL.id} ` +
        "polarity across countries.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({}),
      outputSchema: COUNTRY_COMPARISON_OUTPUT,
    },
    async () => {
      const schema = await ensureView("articles");
      if (!schema.has("country")) return chartResult({ view: VIEW.countries, total_countries: 0, countries: [] });

      const dateSel = schema.has("pub_date") ? `, MIN(${DATE_EXPR}) AS earliest, MAX(${DATE_EXPR}) AS latest` : "";
      const newsSel = schema.has("newspaper") ? ", COUNT(DISTINCT NULLIF(trim(newspaper), '')) AS newspaper_count" : "";
      const hasText = hasTextSql(schema);
      const textSel = hasText ? `, ${TEXT_PERCENT(hasText)}` : "";
      const polarityCol = sentimentCols(DEFAULT_SENTIMENT_MODEL).polarity;
      // The per-country summary and the polarity breakdown are independent
      // scans, so they run side by side.
      const [summary, polarityRows] = await Promise.all([
        query(`
          SELECT country, COUNT(*) AS article_count${textSel}${newsSel}${dateSel}
          FROM ${viewName("articles")}
          WHERE NULLIF(trim(country), '') IS NOT NULL
          GROUP BY country
          ORDER BY article_count DESC, country
        `),
        schema.has(polarityCol)
          ? query(`
              SELECT country, ${q(polarityCol)} AS k, COUNT(*) AS c
              FROM ${viewName("articles")}
              WHERE NULLIF(trim(country), '') IS NOT NULL
              GROUP BY country, ${q(polarityCol)}
              ORDER BY country, c DESC, k
            `)
          : undefined,
      ]);

      const polarityByCountry = new Map<string, Record<string, number>>();
      if (polarityRows) {
        for (const r of polarityRows) {
          const c = String(r.country);
          const bucket = polarityByCountry.get(c) ?? {};
          if (r.k != null && String(r.k).trim() !== "") bucket[String(r.k)] = Number(r.c);
          polarityByCountry.set(c, bucket);
        }
      }

      const countries = summary.map((r) => {
        const c = String(r.country);
        const rec: Record<string, unknown> = {
          country: c,
          article_count: Number(r.article_count),
        };
        if (hasText) rec.fulltext_percent = Number(r.fulltext_percent);
        if (schema.has("newspaper")) rec.newspaper_count = Number(r.newspaper_count);
        if (schema.has("pub_date") && r.earliest) {
          rec.date_range = {
            earliest: String(r.earliest).slice(0, 10),
            latest: String(r.latest).slice(0, 10),
          };
        }
        const pol = polarityByCountry.get(c);
        if (pol && Object.keys(pol).length) rec.polarity = pol;
        return rec;
      });
      return chartResult({
        view: VIEW.countries,
        total_countries: countries.length,
        // Name the annotator: this is one model's reading of every country, and
        // the panel disagrees often enough (all six unanimous on polarity for
        // ~30% of the corpus) that "the AI polarity" would be a claim the data
        // does not support.
        ...(schema.has(polarityCol) ? { polarity_model: DEFAULT_SENTIMENT_MODEL.id } : {}),
        countries,
      });
    },
  );

  // === get_temporal_distribution ==========================================
  server.registerTool(
    "get_temporal_distribution",
    {
      ...toolMeta("Coverage over time"),
      description:
        "Counts by Gregorian or Hijri year/month, or pooled lunar month. Group by country/newspaper. Partial dates and missing lunar dates are disclosed. normalize_by adds denominators and share_percent per bucket. Shares describe IWAC holdings. Keyword counts follow the uneven full text; counts by subject tag do not.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        ...filterInputs(),
        normalize_by: z
          .enum(["scope", "searchable"])
          .optional()
          .describe(
            "scope: share of the items in the same country, outlet and dates, thematic filters aside; searchable: the same among items with full text, the fair base for a keyword",
          ),
        subset: z
          .string()
          .optional()
          .describe("articles (default) | publications | references | documents | audiovisual | images"),
        granularity: z
          .string()
          .optional()
          .describe(
            "year (default) | month | lunar_month (all years collapsed into 12 lunar months; needs calendar=hijri)",
          ),
        calendar: z
          .string()
          .optional()
          .describe("gregorian (default) | hijri: bucket by the Islamic (Umm al-Qura) calendar"),
        group_by: z.string().optional().describe("country | newspaper: one distribution per value"),
      }),
      outputSchema: TEMPORAL_OUTPUT,
    },
    async (args) => {
      const subsetV = validateEnum(args.subset, TEMPORAL_SUBSETS, "subset");
      if (subsetV.err) return errorResult(subsetV.err);
      const subset: Subset = subsetV.canonical ?? "articles";
      const granV = validateEnum(args.granularity, GRANULARITIES, "granularity");
      if (granV.err) return errorResult(granV.err);
      const calV = validateEnum(args.calendar, CALENDARS, "calendar");
      if (calV.err) return errorResult(calV.err);
      // `lunar_month` implies the Hijri calendar — there is no Gregorian
      // reading of it — so accept it without a redundant calendar=hijri
      // rather than bouncing the call back over a detail we can infer.
      const hijri = calV.canonical === "hijri" || granV.canonical === "lunar_month";
      const granularity = granV.canonical ?? "year";
      if (granularity === "lunar_month" && calV.canonical === "gregorian") {
        return errorResult({
          error: "granularity 'lunar_month' is a Hijri bucket; it cannot be combined with calendar='gregorian'.",
          note: "Drop the calendar argument (lunar_month implies hijri) or use granularity=month.",
        });
      }
      const groupV = validateEnum(args.group_by, GROUP_FIELDS, "group_by");
      if (groupV.err) return errorResult(groupV.err);
      const groupBy = groupV.canonical;
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);

      const schema = await ensureView(subset);
      if (!schema.has("pub_date")) {
        return errorResult({ error: `Subset '${subset}' has no pub_date column in this dataset revision` });
      }
      if (hijri) {
        const missing = requireHijriColumns(schema, subset);
        if (missing) return errorResult(missing);
      }
      if (groupBy && !schema.has(groupBy)) {
        return errorResult({
          error: `group_by '${groupBy}' is not available for subset '${subset}'`,
          valid_values: GROUP_FIELDS.filter((g) => schema.has(g)),
        });
      }

      const readsAll = args.normalize_by === "searchable";
      const body = readsAll ? bodyColumn(subset, schema) : undefined;
      if (readsAll && !body) return errorResult({ error: `No full-text column on ${subset}` });
      const onlyText = body && `NULLIF(trim(CAST(${q(body)} AS VARCHAR)), '') IS NOT NULL`;
      const selected = await selectionFilters(subset, schema, { ...args, country: country.canonical }, { onlyText });
      if (selected.err) return errorResult(selected.err);
      const { where, params, echo } = selected;
      // Gregorian buckets require the whole source-date interval to fit within
      // one bucket. A year-only record cannot be plotted as if it had a month.
      // Hijri buckets read the
      // precomputed columns (post-processing/calculate_hijri_dates.py), which
      // are NULL for any date too imprecise to carry a lunar day.
      //
      // Both parts go through `hijriPart`, which carries the INTEGER cast
      // these columns need before they can be read as text: they are BIGINT
      // on current revisions but DOUBLE on older ones (see there).
      const hijriYear = hijriPart("hijri_year", 0);
      const hijriMonth = hijriPart("hijri_month");
      const interval = dateInterval();
      const datedSource = `NULLIF(trim(CAST(pub_date AS VARCHAR)), '') IS NOT NULL`;
      const validSource = `_iwac_date_start IS NOT NULL AND _iwac_date_end >= _iwac_date_start`;
      const datedRows = (conditions: string[]) => `(
        SELECT *, (${interval.start}) AS _iwac_date_start, (${interval.end}) AS _iwac_date_end
        FROM ${viewName(subset)} ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      )`;
      let bucketExpr: string;
      if (!hijri) {
        const format = granularity === "month" ? "%Y-%m" : "%Y";
        bucketExpr = `CASE WHEN ${validSource} AND strftime(_iwac_date_start, '${format}') = strftime(_iwac_date_end, '${format}')
          THEN strftime(_iwac_date_start, '${format}') END`;
      } else if (granularity === "lunar_month") {
        bucketExpr = hijriMonth;
      } else if (granularity === "month") {
        bucketExpr = `${hijriYear} || '-' || ${hijriMonth}`;
      } else {
        bucketExpr = hijriYear;
      }
      if (hijri) bucketExpr = `CASE WHEN ${validSource} AND _iwac_date_start = _iwac_date_end THEN ${bucketExpr} END`;
      const groupSel = groupBy ? `, ${q(groupBy)} AS grp` : "";
      // `c_dated` splits the NULL-bucket rows: on the Hijri calendar a missing
      // bucket means EITHER no date at all OR a date too imprecise to convert,
      // and collapsing the two would let a lunar total read as the subset
      // total. One query answers both.
      const rows = await query(
        `SELECT ${bucketExpr} AS bucket${groupSel}, COUNT(*) AS c,
                COUNT(*) FILTER (WHERE ${datedSource}) AS c_dated,
                COUNT(*) FILTER (WHERE ${validSource}) AS c_valid
         FROM ${datedRows(where)}
         GROUP BY ALL ORDER BY bucket`,
        params,
      );

      let dated = 0;
      let undated = 0;
      let imprecise = 0;
      let invalid = 0;
      let pipeGroups = false;
      const flat: Record<string, number> = {};
      const grouped: Record<string, Record<string, number>> = {};
      for (const r of rows) {
        const n = Number(r.c);
        const bucket = r.bucket == null ? null : String(r.bucket);
        if (bucket === null) {
          // Rows here carry a pub_date the calendar could not bucket — on the
          // Hijri side that is an imprecise date, not a missing one.
          const withDate = Number(r.c_dated ?? 0);
          const withValidDate = Number(r.c_valid ?? 0);
          imprecise += withValidDate;
          invalid += withDate - withValidDate;
          undated += n - withDate;
          continue;
        }
        dated += n;
        if (groupBy) {
          const g = groupName(r.grp);
          if (g.includes("|")) pipeGroups = true;
          grouped[g] ??= {};
          grouped[g][bucket] = (grouped[g][bucket] ?? 0) + n;
        } else {
          flat[bucket] = (flat[bucket] ?? 0) + n;
        }
      }

      const payload: z.output<typeof TEMPORAL_OUTPUT> & ChartPayload<"temporal" | "lunar"> & Record<string, unknown> = {
        // Which chart the MCP App should draw. Costs a handful of tokens and
        // is the app's only reliable dispatch signal; see tools/appUi.ts.
        view: granularity === "lunar_month" ? VIEW.lunar : VIEW.temporal,
        subset,
        granularity,
        ...(hijri ? { calendar: "hijri" } : {}),
        ...(groupBy ? { group_by: groupBy } : {}),
        filters: echo,
        total_matches: dated + undated + imprecise + invalid,
        dated_count: dated,
        undated_count: undated,
        ...(imprecise ? { imprecise_date_count: imprecise } : {}),
        ...(invalid ? { invalid_date_count: invalid } : {}),
        // The keys are zero-padded numbers so they sort; the model (and the
        // chart) should show names. Sending the table beats making either
        // hard-code a transliteration that would drift from the collection's.
        ...(granularity === "lunar_month"
          ? {
              month_labels: Object.fromEntries(HIJRI_MONTHS.map((m, i) => [String(i + 1).padStart(2, "0"), m])),
            }
          : {}),
        ...(groupBy ? { distribution_by_group: grouped } : { distribution: flat }),
      };
      const notes: string[] = [];
      const emptyNote = await emptySelectionNote(subset, schema, payload.total_matches, args);
      if (emptyNote) notes.push(emptyNote);
      if (selected.note) notes.push(selected.note);
      if (args.keyword && !readsAll) {
        // Lunar months are pooled across every year, so the decades cancel out.
        const by = [...(granularity === "lunar_month" ? [] : ["decade" as const]), ...(groupBy ? [groupBy] : [])];
        const uneven = await unevenTextNote(
          subset, schema, by, selected.others, "compare with a subject tag, or among readable items with normalize_by=searchable",
        );
        if (uneven) notes.push(uneven);
      }
      if (args.normalize_by) {
        const baselineExact = Object.fromEntries(
          Object.entries(args.exact ?? {}).filter(([k]) => k === "country" || k === "country_raw" || k === "newspaper"),
        );
        const baseline = aggregateFilters(subset, schema, {
          country: country.canonical,
          newspaper: args.newspaper,
          date_from: args.date_from,
          date_to: args.date_to,
          exact: baselineExact,
          hijri_month: args.hijri_month,
          hijri_year: args.hijri_year,
        });
        if (baseline.err) return errorResult(baseline.err);
        if (args.normalize_by === "searchable") {
          const body = bodyColumn(subset, schema);
          if (!body) return errorResult({ error: `No full-text column on ${subset}` });
          baseline.where.push(`NULLIF(trim(CAST(${q(body)} AS VARCHAR)), '') IS NOT NULL`);
        }
        const baseRows = await query(
          `SELECT ${bucketExpr} AS bucket${groupSel}, COUNT(*) AS c FROM ${datedRows(baseline.where)}
          GROUP BY ALL ORDER BY bucket`,
          baseline.params,
        );
        const denominators: Record<string, Record<string, number>> = {};
        for (const r of baseRows) {
          if (r.bucket == null) continue;
          const g = groupBy ? groupName(r.grp) : "all";
          const bucket = String(r.bucket);
          denominators[g] ??= {};
          denominators[g][bucket] = (denominators[g][bucket] ?? 0) + Number(r.c);
        }
        payload.normalize_by = args.normalize_by;
        payload.denominators = denominators;
        payload.share_percent = sharePercent(groupBy ? grouped : { all: flat }, denominators);
        payload.denominator_filters = baseline.echo;
        notes.push(
          "Shares describe IWAC holdings, not population prevalence. The denominator retains country, outlet, dates and lunar filters, but removes thematic filters.",
        );
      }
      if (pipeGroups) {
        notes.push(
          `Some ${groupBy} values are multi-valued (pipe-joined, e.g. 'Niger|Nigeria') and are grouped by the stored string.`,
        );
      }
      if (imprecise) {
        notes.push(
          `${imprecise} matching item(s) have dates too imprecise or otherwise unavailable for one ${hijri ? "Hijri" : "Gregorian"} ${granularity === "lunar_month" ? "month" : granularity} bucket ` +
            "and are excluded from the distribution: they are absent from these counts, not zero.",
        );
      }
      if (invalid) notes.push(`${invalid} matching item(s) have invalid or unsupported source dates and are excluded.`);
      if (granularity === "lunar_month") {
        notes.push(
          "Counts are pooled across all Hijri years, so this shows the lunar cycle, not a trend over time. " +
            "It deliberately mixes Gregorian seasons: do not read it as seasonality.",
        );
      }
      let chartNote = "";
      const folded = groupBy ? foldSmallGroups(grouped, payload.denominators) : undefined;
      if (folded) {
        // The chart is sent every group, so the sentence below would be untrue
        // there. Never empty: an empty string is dropped from the payload.
        chartNote = notes.join(" ") || "Every group is in the table and the CSV.";
        const noShares = folded.denominators && !folded.shares;
        notes.unshift(
          `To fit one answer, only the ${folded.kept === 1 ? "largest group is" : `${folded.kept} largest groups are`} listed and the other ${folded.others} are summed as ` +
            `"${OTHER_GROUPS}"${noShares ? ", without percentages" : ""} (the chart's table and CSV have them all). ` +
            `Filter by ${groupBy}, or use granularity=year, for the rest.`,
        );
      }
      if (notes.length) payload.note = notes.join(" ");
      if (!folded) return chartResult(payload);
      const { distribution_by_group, denominators, share_percent } = payload;
      return viewResult(
        {
          ...payload, distribution_by_group: folded.counts,
          ...(folded.denominators
            ? {
                denominators: folded.denominators,
                share_percent: folded.shares ? sharePercent(folded.counts, folded.denominators) : undefined,
              }
            : {}),
        },
        { distribution_by_group, note: chartNote, ...(denominators ? { denominators, share_percent } : {}) },
      );
    },
  );
}
