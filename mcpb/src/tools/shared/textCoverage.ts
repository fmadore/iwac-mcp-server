// How much text a keyword can read, by decade, country and newspaper.
//
// The public dataset carries an item's full text only where its source is
// public. That follows the newspaper (26 have it for every article and 33 for
// none, December 2026), and through it the country (84% of Togo's articles,
// none of Niger's) and the period (95% for the 2000s, 3% for the 2020s, when
// the press moved to news sites). Keyword counts set side by side along any of
// these lines compare readable text first: a trend falls after 2015 whatever
// the press wrote. Titles, tags and abstracts exist for nearly every item, so
// a tag does not have the problem. Answers that invite such a comparison give
// the shares.
import { config, type Subset } from "../../config.js";
import { query, queryOne, viewName, type Bindable } from "../../db.js";
import { HAS_HEAVY_TEXT } from "./fields.js";
import { sourceYears } from "./filters.js";

interface Filters {
  where: string[];
  params: Bindable[];
}

const NO_FILTERS: Filters = { where: [], params: [] };

/**
 * SQL for "this row carries full text", or undefined when the subset cannot
 * say. The public dataset flags it, which is far cheaper than reading the text;
 * in the private mirror that flag still describes the source, so the text is
 * read.
 */
export function hasTextSql(schema: Set<string>): string | undefined {
  if (config.privateDataset) return schema.has("OCR") ? `length(trim(COALESCE("OCR", ''))) > 0` : undefined;
  return schema.has("OCR_is_public") ? `"OCR_is_public"` : undefined;
}

const GROUPS = {
  decade: { column: "pub_date", sql: `substr(${sourceYears().bucket}, 1, 3) || '0s'`, order: "grp" },
  country: { column: "country", sql: `trim(unnest(str_split(coalesce("country", ''), '|')))`, order: "total DESC, grp" },
  newspaper: { column: "newspaper", sql: `trim("newspaper")`, order: "total DESC, grp" },
} as const;
export type TextGroup = keyof typeof GROUPS;

export interface TextShare {
  group: string;
  total: number;
  withText: number;
}

/** Items and items with full text, per decade, country or newspaper. */
export async function textShares(
  subset: Subset,
  schema: Set<string>,
  by: TextGroup,
  { where, params }: Filters = NO_FILTERS,
): Promise<TextShare[]> {
  const text = hasTextSql(schema);
  const { column, sql, order } = GROUPS[by];
  if (!text || !schema.has(column)) return [];
  const rows = await query(
    `SELECT grp, COUNT(*) AS total, COUNT(*) FILTER (WHERE has_text) AS with_text
     FROM (SELECT ${sql} AS grp, ${text} AS has_text FROM ${viewName(subset)} ${where.length ? `WHERE ${where.join(" AND ")}` : ""})
     WHERE NULLIF(grp, '') IS NOT NULL GROUP BY 1 ORDER BY ${order}`,
    params,
  );
  return rows.map((r) => ({ group: String(r.grp), total: Number(r.total), withText: Number(r.with_text) }));
}

export const textPercent = ({ total, withText }: TextShare): number => Math.round((100 * withText) / total);

/** `{group: percent}`, as the statistics tools return it. */
export const textPercents = (shares: readonly TextShare[]): Record<string, number> =>
  Object.fromEntries(shares.map((s) => [s.group, textPercent(s)]));

/** The private mirror carries nearly every text, and some subsets have none to search. */
const textIsPartial = (subset: Subset) => !config.privateDataset && HAS_HEAVY_TEXT[subset];

/** Below this difference (in points) between groups, keyword counts are left without a warning. */
const EVEN_WITHIN = 10;

/**
 * The warning for keyword counts set side by side `by` these groups, among the
 * items `filters` leaves. Undefined where the text is spread evenly.
 */
export async function unevenTextNote(
  subset: Subset,
  schema: Set<string>,
  by: readonly TextGroup[],
  filters?: Filters,
  advice = "compare with a subject tag instead",
): Promise<string | undefined> {
  if (!textIsPartial(subset)) return undefined;
  const parts: string[] = [];
  for (const group of by) {
    const shares = await textShares(subset, schema, group, filters);
    const percents = shares.map(textPercent);
    const [low, high] = [Math.min(...percents), Math.max(...percents)];
    if (shares.length < 2 || high - low < EVEN_WITHIN) continue;
    if (group !== "newspaper") {
      parts.push(`by ${group} ${shares.map((s) => `${s.group} ${textPercent(s)}%`).join(", ")}`);
      continue;
    }
    // 64 newspapers are too many to list. The tool that lists them covers the articles only.
    const [one, many, list] = subset === "articles" ? ["newspaper", "newspapers", " (get_newspaper_stats lists each)"] : ["series", "series", ""];
    const none = shares.filter((s) => !s.withText).length;
    parts.push((none ? `${none} of ${shares.length} ${many} have none` : `by ${one} from ${low}% to ${high}%`) + list);
  }
  return parts.length
    ? `The share of items with full text here is uneven: ${parts.join("; ")}. Keyword counts follow it, so ${advice}.`
    : undefined;
}

/** From this share on, a selection's text counts as complete. */
const NEARLY_ALL = 0.95;

/** How much text a keyword could read among the items `filters` leaves, unless that is nearly all. */
export async function selectionTextNote(subset: Subset, schema: Set<string>, { where, params }: Filters): Promise<string | undefined> {
  const text = hasTextSql(schema);
  if (!text || !textIsPartial(subset)) return undefined;
  const row = await queryOne(
    `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE ${text}) AS with_text FROM ${viewName(subset)}
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`,
    params,
  );
  const total = Number(row?.total ?? 0);
  const withText = Number(row?.with_text ?? 0);
  if (!total || withText / total >= NEARLY_ALL) return undefined;
  const what = subset === "audiovisual" ? "a transcription" : "full text";
  return withText
    ? `Only ${withText} of the ${total} items under the other filters carry ${what} here; in the rest the keyword was matched by title, tags and summary.`
    : `None of the ${total} items under the other filters carries ${what} here, so the keyword was matched by title, tags and summary only.`;
}
