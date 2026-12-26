import { query, queryScalarSingle, viewName, type Bindable, type Row } from "../../db.js";
import type { Subset } from "../../config.js";
import { tagNamesSql, unquoted, withoutTitles } from "./authority.js";
import { labelledBy } from "./fields.js";
import { equalsFilterIfExists, MAX_KEYWORD_TERMS } from "./filters.js";
import { foldedEquals, foldSql, foldText, foldTextSql, substringMatch, wholeWordPattern } from "./fold.js";
import { type ResolvedLimit, limitWarning } from "./limits.js";
import type { ListOrder } from "./relevance.js";

// -----------------------------------------------------------------------------
// Pagination
// -----------------------------------------------------------------------------

export interface PaginationEnvelope<T> {
  count: number;
  total_matches: number;
  offset: number;
  limit: number;
  /** The order of `results`, on the searches that can be asked for one. */
  order?: ListOrder["name"];
  has_more: boolean;
  next_offset?: number;
  requested_limit?: number;
  limit_warning?: string;
  /** True when the page stopped short of `limit` to stay within PAGE_CHAR_BUDGET. */
  response_limited?: boolean;
  /** The model behind the AI labels on article rows. */
  sentiment_model?: string;
  /** Optional semantics note a tool can attach (e.g. list_locations' mentioned-in caveat). */
  note?: string;
  /** Set on a filtered list that matched nothing (see EMPTY_FILTER_HINT). */
  hint?: string;
  results: T[];
}

/**
 * Serialized size budget for the rows of one page. Hosts move large tool
 * results out of the conversation (Claude Code stores any text result over
 * 50,000 characters in a file) and the token gate's worst cases are set by
 * rows, not by the envelope. The budget holds for any future dataset revision,
 * however long a row's fields grow; the AMIRA server pages the same way.
 */
export const PAGE_CHAR_BUDGET = 40_000;

/** The hint a filtered list that matched nothing carries: a bare empty list
 * reads as "the collection holds nothing", when one filter may exclude all. */
export const EMPTY_FILTER_HINT =
  "No record matches all these filters. Drop or broaden them one at a time to find the one that excludes everything.";

function rowChars(row: unknown): number {
  return JSON.stringify(row, (_key, value) => (typeof value === "bigint" ? Number(value) : value)).length + 1;
}

/** The rows of a page up to the one that would pass PAGE_CHAR_BUDGET. The first
 * always stays, so a page can never come back empty while matches remain. */
export function withinPageBudget<T>(rows: T[]): T[] {
  let chars = 0;
  const end = rows.findIndex((row, i) => {
    chars += rowChars(row);
    return i > 0 && chars > PAGE_CHAR_BUDGET;
  });
  return end < 0 ? rows : rows.slice(0, end);
}

export async function paginated<T>(
  countSql: string,
  countParams: Bindable[],
  pageSql: string,
  pageParams: Bindable[],
  offset: number,
  limit: ResolvedLimit,
  transform?: (row: T) => void,
): Promise<PaginationEnvelope<T>> {
  // Independent scans of the same view: run them side by side (db.ts gives
  // each its own connection) rather than paying for both in turn.
  const [rawTotal, rows] = await Promise.all([
    queryScalarSingle<number | bigint>(countSql, countParams),
    query(pageSql, pageParams),
  ]);
  const total = Number(rawTotal ?? 0);
  // Shape the rows first: the budget must measure what the caller returns,
  // not columns it reads and then drops (#71).
  const shaped = rows as unknown as T[];
  if (transform) shaped.forEach(transform);
  const results = withinPageBudget(shaped);
  const limited = results.length < rows.length;
  const hasMore = offset + results.length < total;
  const env: PaginationEnvelope<T> = {
    count: results.length,
    total_matches: total,
    offset,
    limit: limit.value,
    has_more: hasMore,
    results,
  };
  if (hasMore) env.next_offset = offset + results.length;
  if (limited) env.response_limited = true;
  Object.assign(env, limitWarning(limit));
  return env;
}

/**
 * Run the standard "filtered, ordered, paginated list" query shared by every
 * search/list tool: assemble the WHERE clause, run a COUNT and a page query
 * against the subset's view, and return a pagination envelope. `cols` and the
 * order are subset-specific and supplied by the caller: a search passes the
 * `order` searchOrder built, which the envelope names; a list its ORDER BY.
 */
export async function runListQuery<T = Row>(opts: {
  subset: Subset;
  where: string[];
  params: Bindable[];
  cols: string;
  order: ListOrder | string;
  limit: ResolvedLimit;
  offset: number;
  /** Reshapes each row in place before the page budget measures it. */
  transform?: (row: T) => void;
}): Promise<PaginationEnvelope<T>> {
  const { subset, where, params, cols, limit, offset, transform } = opts;
  const order = typeof opts.order === "string" ? { sql: opts.order, params: [], name: undefined } : opts.order;
  const view = viewName(subset);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const countSql = `SELECT COUNT(*) FROM ${view} ${whereSql}`;
  const pageSql = `SELECT ${cols} FROM ${view} ${whereSql} ${order.sql} LIMIT ${limit.value} OFFSET ${offset}`;
  const env = await paginated<T>(countSql, params, pageSql, [...params, ...order.params], offset, limit, transform);
  if (order.name) env.order = order.name;
  Object.assign(env, labelledBy(env.results));
  if (env.total_matches === 0 && where.length) env.hint = EMPTY_FILTER_HINT;
  return env;
}

/**
 * Up to five values the filter would accept that are close to `value`, for a
 * filter that matched nothing: "Ramadhan" → "Ramadan", "aïd" → "Aïd el-Fitr".
 * Empty when nothing is close, and when the value itself is stored: then
 * another filter excluded everything, and repeating the value back as a
 * suggestion says nothing.
 */
async function nearMissValues(
  subset: Subset,
  schema: Set<string>,
  field: "subject" | "newspaper",
  value: string | undefined,
): Promise<string[]> {
  if (!value?.trim() || !schema.has(field)) return [];
  // A tag is matched whole, a newspaper as a substring.
  return field === "subject"
    ? closeNames(await tagNamesSql(subset), value)
    : closeNames(
        `SELECT trim("newspaper") AS value, value AS title, COUNT(*) AS n FROM ${viewName(subset)} GROUP BY 1`,
        value,
        substringMatch(value.trim()),
      );
}

/** The names of the authority index, of one `type` if given, close to one it
 * does not hold: the press spells most of them several ways. */
export async function closeIndexNames(schema: Set<string>, name: string, type?: string): Promise<string[]> {
  if (!name.trim() || !schema.has("Titre")) return [];
  const where: string[] = [];
  const params: Bindable[] = [];
  equalsFilterIfExists(schema, where, params, "Type", type);
  const entry =
    `trim("Titre") AS title, ${schema.has("frequency") ? "frequency" : "0"} AS n FROM ${viewName("index")}` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "");
  const names = [`SELECT trim("Titre") AS value, ${entry}`];
  if (schema.has("Titre alternatif")) names.push(`SELECT trim(unnest(str_split(coalesce("Titre alternatif", ''), '|'))), ${entry}`);
  return closeNames(names.join(" UNION ALL "), name, undefined, names.flatMap(() => params));
}

/** The Jaro-Winkler similarity, on folded text, from which a spelling is close. */
const CLOSE = 0.85;
/** What holding every word typed is worth beside it: "Aïd el-Fitr" before "AICD" for "aïd". */
const HOLDS_WORDS = 0.95;

/**
 * The titles of the five records whose `names` are closest to the one typed,
 * most used first among equals; none when `own` says it is one of them. `names`
 * is SQL listing each name as `value`, with its record's `title` and usage `n`.
 */
async function closeNames(
  names: string,
  value: string,
  substring?: ReturnType<typeof substringMatch>,
  namesParams: readonly Bindable[] = [],
): Promise<string[]> {
  const typed = value.trim();
  const own = substring ? { sql: substring.sql("value"), param: substring.param } : { sql: foldedEquals("value"), param: typed };
  // "Président Compaoré" is close to Compaoré, not to every president.
  const name = withoutTitles(typed) ?? unquoted(typed);
  if (!name) return [];
  const words = name.split(/\s+/).slice(0, MAX_KEYWORD_TERMS).map((word) => wholeWordPattern(foldText(word)));
  const holds = words.map(() => `regexp_matches(${foldTextSql("value")}, ?)`).join(" AND ");
  const rows = await query(
    `SELECT title, bool_or(own) AS own FROM (
       SELECT title, n, ${own.sql} AS own,
              greatest(jaro_winkler_similarity(${foldSql("value")}, ${foldSql("?")}), CASE WHEN ${holds} THEN ${HOLDS_WORDS} ELSE 0 END) AS score
       FROM (${names}) WHERE value <> ''
     ) GROUP BY title HAVING bool_or(own) OR max(score) >= ${CLOSE}
     ORDER BY bool_or(own) DESC, max(score) DESC, max(n) DESC, title LIMIT 5`,
    [own.param, name, ...words, ...namesParams],
  );
  return rows[0]?.own ? [] : rows.map((row) => String(row.title));
}

/** `{ did_you_mean }` for the free-text filters of a search that matched
 * nothing, or `{}` when no stored value is close to any of them. */
export async function didYouMean(
  subset: Subset,
  schema: Set<string>,
  filters: { subject?: string; newspaper?: string },
): Promise<{ did_you_mean?: Record<string, string[]> }> {
  const [subject, newspaper] = await Promise.all([
    nearMissValues(subset, schema, "subject", filters.subject),
    nearMissValues(subset, schema, "newspaper", filters.newspaper),
  ]);
  const found = Object.fromEntries(
    Object.entries({ subject, newspaper }).filter(([, values]) => values.length),
  );
  return Object.keys(found).length ? { did_you_mean: found } : {};
}

/**
 * What an aggregate that counted nothing says in its `note`: the hint a list
 * carries as `hint` and `did_you_mean`. A chart of nothing otherwise reads as
 * an absence in the collection when one misspelt filter excluded everything.
 */
export async function emptySelectionNote(
  subset: Subset,
  schema: Set<string>,
  total: number,
  filters: { subject?: string; newspaper?: string },
): Promise<string> {
  if (total > 0) return "";
  const { did_you_mean: near = {} } = await didYouMean(subset, schema, filters);
  const close = Object.entries(near).map(([field, values]) => ` Close stored ${field} values: ${values.join(" | ")}.`);
  return EMPTY_FILTER_HINT + close.join("");
}

/** One `note` out of the sentences that apply, or undefined for none. */
export function joinNotes(...parts: (string | undefined | false)[]): string | undefined {
  return parts.filter(Boolean).join(" ") || undefined;
}
