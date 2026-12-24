import { q, type Bindable } from "../../db.js";
import type { Subset } from "../../config.js";
import { TEXT_COLS } from "./fields.js";
import { foldedCopy } from "./foldedText.js";
import { foldedEquals, foldKey, foldSql, substringMatch } from "./fold.js";

// -----------------------------------------------------------------------------
// WHERE-clause helpers (all matching is accent- and case-insensitive)
// -----------------------------------------------------------------------------

export type KeywordMode = "literal" | "all_terms";

/** Most terms one keyword may split into, so a pasted paragraph cannot build
 * a WHERE clause of hundreds of LIKE scans. */
export const MAX_KEYWORD_TERMS = 12;

const PHRASE = /"([^"]*)"|“([^”]*)”|„([^“”]*)[“”]|«([^»]*)»/;
const PHRASE_OR_WORD = new RegExp(`${PHRASE.source}|\\S+`, "g");

/** Whether a keyword contains a "quoted phrase" (see keywordTerms). */
export const hasQuotedPhrase = (keyword: string): boolean => PHRASE.test(keyword);

/**
 * The substrings a keyword requires, all of which must occur in a record.
 *
 * The default (no mode) is the rule every IWAC search shares with the unified
 * `search` and with the AMIRA server: every word must occur, anywhere in the
 * record's text, and a "quoted phrase" must occur as written. Before v5 the
 * search_* tools matched the whole keyword as ONE substring, so
 * `pèlerinage Mecque` found only that exact sequence; that is `literal` now.
 * `all_terms` splits on whitespace and ignores quotes, as it always has.
 * A one-word keyword means the same thing in every mode.
 *
 * “…”, „…“ and « … » delimit a phrase too: they are what French typography,
 * word processors and models write. A quotation mark without its pair is
 * dropped rather than searched for as a character of the word beside it.
 */
export function keywordTerms(keyword: string | undefined, mode?: KeywordMode): string[] {
  const text = keyword?.trim() ?? "";
  if (!text) return [];
  if (mode === "literal") return [text];
  if (mode === "all_terms") return text.split(/\s+/);
  const terms: string[] = [];
  for (const match of text.matchAll(PHRASE_OR_WORD)) {
    const phrase = match[1] ?? match[2] ?? match[3] ?? match[4];
    const term = (phrase ?? match[0].replace(/^["“”„«»]+|["“”„«»]+$/g, "")).trim();
    if (term) terms.push(term);
  }
  return terms;
}

/** The refusal for a keyword that has text but no term, such as `""`: adding
 * no predicate would return the whole subset while the echo still shows the
 * keyword (D7's silent-widening trap). A blank keyword stays "no keyword". */
export const EMPTY_KEYWORD_ERROR = "keyword has no search term (an empty quoted phrase?), so nothing would be filtered";

/** True when `keyword` holds text but nothing to look for: no term at all, or
 * only accents without a letter, which match every item. */
export function keywordHasNoTerms(keyword: string | undefined, terms: readonly string[]): boolean {
  return !!keyword?.trim() && !terms.some(foldKey);
}

/** Require every term of `keyword` (see keywordTerms) in the subset's text. Returns
 * an error message when the keyword splits into too many terms, or into none. */
export function allTermsFilter(
  subset: Subset,
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  keyword: string | undefined,
): string | undefined {
  const terms = keywordTerms(keyword);
  if (terms.length > MAX_KEYWORD_TERMS)
    return `A keyword matches at most ${MAX_KEYWORD_TERMS} terms; quote a phrase or narrow it`;
  if (keywordHasNoTerms(keyword, terms)) return EMPTY_KEYWORD_ERROR;
  for (const term of terms) keywordFilter(subset, schema, where, params, term);
  return undefined;
}

/**
 * Append ONE literal-substring predicate, OR-ed across the subset's searchable
 * columns (`cols`, by default all of TEXT_COLS) that this dataset revision has,
 * accent- and case-insensitive. Read from the folded copy once a caller had it
 * built (foldedText.ts prepareFoldedText); the answer is the same either way.
 */
export function keywordFilter(
  subset: Subset,
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  term: string,
  cols: readonly string[] = TEXT_COLS[subset],
): void {
  const present = cols.filter((col) => schema.has(col));
  if (!term || !present.length) return;
  const match = substringMatch(term);
  const copy = foldedCopy(subset);
  const any = present.map((col) => (copy ? match.folded(q(col)) : match.sql(q(col)))).join(" OR ");
  where.push(copy ? `"o:id" IN (SELECT __id FROM ${copy} WHERE ${any})` : `(${any})`);
  params.push(...present.map(() => match.param));
}

/** Append an accent-insensitive whole-value `col = value` to a WHERE list, if the column exists. */
export function equalsFilterIfExists(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  column: string,
  rawValue: string | undefined,
): void {
  // Trimmed first: a whitespace-only value would otherwise match empty cells.
  const value = rawValue?.trim();
  if (!value || !schema.has(column)) return;
  where.push(foldedEquals(q(column)));
  params.push(value);
}

/** Append an accent-insensitive `col LIKE %value%` to a WHERE list, if the column exists. */
export function likeFilterIfExists(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  column: string,
  rawValue: string | undefined,
): void {
  const value = rawValue?.trim();
  if (!value || !schema.has(column)) return;
  const match = substringMatch(value);
  where.push(match.sql(q(column)));
  params.push(match.param);
}

/**
 * Append "one of the `|`-separated names holds every word of `value`": the
 * collection writes "Frédérick Madore", a bibliography "Madore, Frédérick".
 * The words must share one name, so a co-author's first name never combines
 * with another's surname.
 */
export function personFilterIfExists(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  column: string,
  rawValue: string | undefined,
): void {
  if (!rawValue?.trim() || !schema.has(column)) return;
  const words = rawValue.split(/[\s,]+/).filter(Boolean);
  if (!words.length) {
    where.push("FALSE"); // "," names nobody; without a condition it returned everyone.
    return;
  }
  if (words.length > MAX_KEYWORD_TERMS) {
    likeFilterIfExists(schema, where, params, column, rawValue);
    return;
  }
  const matches = words.map(substringMatch);
  where.push(
    `len(list_filter(str_split(coalesce(${q(column)}, ''), '|'), ` +
      `lambda x: ${matches.map((match) => match.sql("x")).join(" AND ")})) > 0`,
  );
  params.push(...matches.map((match) => match.param));
}

/**
 * Pipe-separated field filter: exact match against one `|`-split segment,
 * accent/case-folded. Use for controlled multi-value fields such as country,
 * subject, spatial, language, countries, and `Titre alternatif`. A substring
 * predicate would make `Mosquée` match `Construction mosquée`, or `state` match
 * `Islamic State in the Greater Sahara`, which turns curated filters into noisy
 * keyword searches — and, for country specifically, would conflate Niger with
 * Nigeria (references store "Niger|Nigeria", and audiovisual now spans Burkina
 * Faso, Togo, Benin and Nigeria, so both sides of that pair carry rows).
 * Single-valued columns like `articles.country` behave identically, which is why
 * country needs no predicate of its own.
 */
export function pipeValueFilterIfExists(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  column: string,
  rawValue: string | undefined,
): void {
  const value = rawValue?.trim();
  if (!value || !schema.has(column)) return;
  where.push(pipeValueEquals(q(column)));
  params.push(value);
}

/**
 * An external identifier pasted as a keyword: a Wikidata QID, an ORCID iD, an
 * OpenAlex author (`A…`) or work (`W…`) id, or a DOI, bare or as its URL. The
 * dataset stores them bare in pipe-separated `wikidata` / `orcid` / `openalex` /
 * `doi` columns, so the URL forms an agent copies from another tool are cut down
 * to that bare id here. Returns null for anything else, which keeps the ordinary
 * name/keyword matching untouched.
 */
export function externalIdKey(raw: string | undefined): { column: string; value: string } | null {
  let value = raw?.replaceAll('"', "").trim() ?? "";
  if (!value || /\s/.test(value)) return null;
  const doi = value.match(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)?(10\.\d{4,9}\/\S+)$/i);
  if (doi?.[1]) return { column: "doi", value: doi[1] };
  if (/^https?:\/\//i.test(value)) value = value.replace(/[/#?]+$/, "").split(/[/#]/).pop() ?? "";
  if (/^Q\d+$/i.test(value)) return { column: "wikidata", value: value.toUpperCase() };
  if (/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/i.test(value)) return { column: "orcid", value: value.toUpperCase() };
  if (/^[AW]\d{5,}$/i.test(value)) return { column: "openalex", value: value.toUpperCase() };
  return null;
}

/**
 * The predicate for an `externalIdKey` match: the id equals one pipe-separated
 * value of its column. Null when the column is absent from this dataset
 * revision, so an older pinned revision falls back to plain keyword matching.
 */
export function externalIdFilter(
  schema: Set<string>,
  key: { column: string; value: string } | null,
): { sql: string; param: string } | null {
  if (!key || !schema.has(key.column)) return null;
  return { sql: pipeValueEquals(q(key.column)), param: key.value };
}

export function pipeValueEquals(colExpr: string): string {
  return (
    `list_contains(list_transform(str_split(coalesce(${colExpr}, ''), '|'), ` +
    `lambda x: ${foldSql("x")}), ${foldSql("?")})`
  );
}

/** pipeValueEquals for any one of `count` values, splitting the cell once. */
export function pipeValueIn(colExpr: string, count: number): string {
  if (count === 1) return pipeValueEquals(colExpr);
  return (
    `list_has_any(list_transform(str_split(coalesce(${colExpr}, ''), '|'), ` +
    `lambda x: ${foldSql("x")}), [${Array.from({ length: count }, () => foldSql("?")).join(", ")}])`
  );
}

/** First 4-digit run of a date-ish string ("2015", "2015-06-01") as a year int. */
function parseYear(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = v.trim().match(/\d{4}/);
  return m ? Number(m[0]) : undefined;
}

/**
 * Year-granularity date range on a VARCHAR `pub_date` column (references &
 * publications store it as a string, often a bare year like "1912"). Compares the
 * leading 4-digit year numerically, so it works for both "YYYY" and "YYYY-MM-DD"
 * and ignores empty/garbage values.
 */
export function yearRangeFilter(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  dateFrom: string | undefined,
  dateTo: string | undefined,
  column = "pub_date",
): void {
  if (!schema.has(column)) return;
  // Overlap, as dateInterval reads it: "1995/1997" is in 1996.
  const years = sourceYears(column);
  const fy = parseYear(dateFrom);
  const ty = parseYear(dateTo);
  if (fy !== undefined) {
    where.push(`${years.last} >= ?`);
    params.push(fy);
  }
  if (ty !== undefined) {
    where.push(`${years.first} <= ?`);
    params.push(ty);
  }
}

/**
 * Pad a partial date bound ("1995", "1995-06") to a full YYYY-MM-DD day.
 *
 * Three-way result: `undefined` = no bound given, `null` = given but
 * unparseable, string = usable. The null case exists so callers can REJECT a
 * bad bound — see `validateDateBounds`.
 */
export function normalizeDateBound(v: string | undefined, kind: "from" | "to"): string | undefined | null {
  if (!v?.trim()) return undefined;
  const m = v
    .trim()
    .match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/);
  if (!m) return null;
  if (/[T ]/.test(v.trim()) && (!m[3] || !Number.isFinite(Date.parse(v.trim())))) return null;
  const pad = (s: string) => s.padStart(2, "0");
  const mo = m[2] ? pad(m[2]) : kind === "from" ? "01" : "12";
  const year = Number(m[1]);
  const days = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  const last = days[Number(mo) - 1];
  const d = m[3] ? pad(m[3]) : kind === "from" ? "01" : String(last);
  // An out-of-range month or day would compare lexicographically against real
  // dates and quietly select the wrong rows, so it is a bad bound, not a bound.
  if (year < 1 || !last || Number(d) < 1 || Number(d) > last) return null;
  return `${m[1]}-${mo}-${d}`;
}

export interface DateValidation {
  err?: { error: string; valid_format: string };
}

/**
 * Reject unparseable `date_from` / `date_to` instead of dropping them.
 *
 * Dropping was the old behaviour and it was the dangerous kind of wrong: a
 * typo'd bound widened the query to the WHOLE corpus while the payload's
 * `filters` still echoed the bad value back, so the answer read as filtered to
 * anything consuming it. An enum typo has always failed loudly with
 * `valid_values`; dates now fail the same way.
 *
 * Callers run this BEFORE building filters, so both the day-granularity
 * (`dateRangeFilter`) and year-granularity (`yearRangeFilter`) paths are
 * covered by one check and cannot disagree about what parses.
 */
export function validateDateBounds(dateFrom?: string, dateTo?: string): DateValidation {
  for (const [field, raw, kind] of [
    ["date_from", dateFrom, "from"],
    ["date_to", dateTo, "to"],
  ] as const) {
    if (normalizeDateBound(raw, kind) === null) {
      return {
        err: {
          error: `Invalid ${field}: ${raw}`,
          valid_format: "YYYY, YYYY-MM or YYYY-MM-DD (a full ISO timestamp is also accepted)",
        },
      };
    }
  }
  const from = normalizeDateBound(dateFrom, "from");
  const to = normalizeDateBound(dateTo, "to");
  if (from && to && from > to)
    return { err: { error: "date_from is after date_to", valid_format: "An inclusive chronological interval" } };
  return {};
}

/** Parse one ISO source-date component without assigning false precision. */
function datePartBounds(raw: string): { start: string; end: string } {
  const validDay = `(regexp_full_match(${raw}, '[0-9]{4}-[0-9]{2}-[0-9]{2}') OR
    (regexp_full_match(${raw}, '[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}(:[0-9]{2})?)?')
      AND TRY_CAST(${raw} AS TIMESTAMP) IS NOT NULL))`;
  const start = `CASE WHEN substr(${raw}, 1, 4) = '0000' THEN NULL
    WHEN regexp_full_match(${raw}, '[0-9]{4}') THEN TRY_CAST(${raw} || '-01-01' AS DATE)
    WHEN regexp_full_match(${raw}, '[0-9]{4}-[0-9]{2}') THEN TRY_CAST(${raw} || '-01' AS DATE)
    WHEN ${validDay} THEN TRY_CAST(substr(${raw}, 1, 10) AS DATE) END`;
  const end = `CASE WHEN substr(${raw}, 1, 4) = '0000' THEN NULL
    WHEN regexp_full_match(${raw}, '[0-9]{4}') THEN TRY_CAST(${raw} || '-12-31' AS DATE)
    WHEN regexp_full_match(${raw}, '[0-9]{4}-[0-9]{2}') THEN last_day(TRY_CAST(${raw} || '-01' AS DATE))
    ELSE (${start}) END`;
  return { start, end };
}

/**
 * The first and last calendar year a source date covers, read through
 * dateInterval, so every year-level grouping and filter treats a cross-year
 * slash range ("1995/1997") and an unparseable value the same way. `bucket` is
 * the first year as a 4-character string (the key year charts group by); all
 * three are NULL for a date that does not parse.
 */
export function sourceYears(column = "pub_date"): { first: string; last: string; bucket: string } {
  const { start, end } = dateInterval(column);
  return {
    first: `year(${start})`,
    last: `year(${end})`,
    bucket: `lpad(CAST(year(${start}) AS VARCHAR), 4, '0')`,
  };
}

/** Partial source dates and slash-separated ranges denote inclusive intervals.
 * Invalid or reversed intervals are excluded by callers; a year never acquires
 * the precision of a day simply because a date filter was requested. */
export function dateInterval(column = "pub_date"): { start: string; end: string } {
  const raw = `trim(CAST(${q(column)} AS VARCHAR))`;
  const single = datePartBounds(raw);
  const first = datePartBounds(`trim(split_part(${raw}, '/', 1))`);
  const last = datePartBounds(`trim(split_part(${raw}, '/', 2))`);
  const isRange = `len(string_split(${raw}, '/')) = 2`;
  return {
    start: `CASE WHEN ${isRange} THEN (${first.start}) ELSE (${single.start}) END`,
    end: `CASE WHEN ${isRange} THEN (${last.end}) ELSE (${single.end}) END`,
  };
}

/**
 * Day-granularity date range for `articles.pub_date`. The column's *type* has
 * changed across dataset revisions (TIMESTAMPTZ → VARCHAR), and a bare
 * `pub_date >= CAST(? AS TIMESTAMPTZ)` throws a Binder Error on the VARCHAR
 * revision. Parse each value into a calendar interval and test overlap; this
 * includes year/month-only records without pretending their precision is a day.
 */
export function dateRangeFilter(
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  dateFrom: string | undefined,
  dateTo: string | undefined,
  column = "pub_date",
): void {
  if (!schema.has(column)) return;
  const interval = dateInterval(column);
  const from = normalizeDateBound(dateFrom, "from");
  const to = normalizeDateBound(dateTo, "to");
  if (from || to) where.push(`(${interval.start}) <= (${interval.end})`);
  if (from) {
    where.push(`(${interval.end}) >= CAST(? AS DATE)`);
    params.push(from);
  }
  if (to) {
    where.push(`(${interval.start}) <= CAST(? AS DATE)`);
    params.push(to);
  }
}

// -----------------------------------------------------------------------------
// Reusable ORDER BY fragments
// -----------------------------------------------------------------------------

/** Newest-first ordering used by every date-bearing subset (empty if no pub_date). */
export function pubDateOrder(schema: Set<string>): string {
  return schema.has("pub_date") ? `ORDER BY pub_date DESC NULLS LAST, "o:id"` : "";
}

/** Frequency-first ordering used by the index list/search tools. */
export function indexFreqOrder(schema: Set<string>): string {
  return schema.has("frequency") ? `ORDER BY frequency DESC NULLS LAST, ${q("Titre")}` : `ORDER BY ${q("Titre")}`;
}
