// The order of a keyword's results.
//
// Newest first said nothing about relevance: of the first ten articles for a
// subject's own name, 57% carried its tag, and "hadj" listed ten articles that
// mention someone called El Hadj. A keyword's results are now ordered by where
// it occurs: the curated tag, then title, abstract and full text, newest first
// among equals. In the authority index, names come first and the entries most
// cited lead among equals. The weights only order one answer, so they are never
// returned as a score; the answer says which order it is in.
import { z } from "zod";
import { q, type Bindable } from "../../db.js";
import type { Subset } from "../../config.js";
import { tagNamed } from "./authority.js";
import { HEAVY_COL, TEXT_COLS, TEXT_WEIGHTS } from "./fields.js";
import { indexFreqOrder, keywordTerms, pipeValueIn, pubDateOrder } from "./filters.js";
import { foldedCopy } from "./foldedText.js";
import { foldKey, foldText, foldTextSql, substringMatch, termPattern, wordStartPattern } from "./fold.js";

const SORTS = ["relevance", "newest", "oldest"] as const;
export type Sort = (typeof SORTS)[number];

/** The `sort` input of the searches over the larger subsets. */
export const sortParam = () => z.enum(SORTS).optional().describe("Default: relevance with a keyword, else newest");

/** What a match is worth, in points: whole numbers, so that items with the same
 * matches tie exactly, whatever order the sum is taken in. The tag typed (or, in
 * the index, the name) is worth a fixed number; a match elsewhere that number
 * times its column's weight (fields.ts); an occurrence in the full text its own. */
const NAMED = 100;
const MATCH = 20;
/** A match inside a word ("Zacharia" for "charia"), or one that ignores the
 * accents typed ("jeunes" for "jeûne"). */
const LOOSE = 5;
const OCCURRENCE = 4;
/** How many occurrences count. */
const MAX_OCCURRENCES = 5;
/** Below this length a term is counted in the text only where a word starts with
 * it ("OCI" is in every "association"). Looking for the start of a word reads
 * the text 13 times slower than looking for the term alone. */
const SHORT_TERM = 5;

/** Words that say nothing about a subject, folded (foldKey). An item must hold
 * them like any other word typed, but they do not count toward its rank. */
const FUNCTION_WORDS = new Set(
  ("a au aux avec ce ces cette comment dans de des du elle elles en est et il ils la le les leur leurs mais ne nos notre nous on ont ou par " +
    "pas plus pour pourquoi quand que quel quelle quelles quels qui sa sans se ses si son sont sous sur un une vos votre vous y " +
    "an and are as at by for from how in is it its of or that the this to was were what which who with").split(" "),
);

/** What a keyword gives relevance to judge by. */
export interface RankedKeyword {
  /** The terms matched (filters.ts keywordTerms), or the keyword and its aliases. */
  terms: readonly string[];
  /** One of the terms is enough: they are a keyword and its aliases. */
  any?: boolean;
  /** The tag the keyword names, when it names one (authority.ts tagNamed). */
  tag?: string;
  /** False where the full text was not searched, so its occurrences do not count. */
  fullText?: boolean;
}

/** A keyword as the tools without a shared selection rank by it. */
export async function rankedKeyword(subset: Subset, keyword: string | undefined): Promise<RankedKeyword | undefined> {
  const terms = keywordTerms(keyword);
  return keyword && terms.length ? { terms, tag: await tagNamed(subset, keyword) } : undefined;
}

/** The terms to rank by: each once, without the function words when others remain. */
function rankingTerms(terms: readonly string[]): string[] {
  const distinct = [...new Map(terms.map((term) => [foldKey(term), term])).entries()].filter(([key]) => key);
  const telling = distinct.filter(([key]) => !FUNCTION_WORDS.has(key));
  return (telling.length ? telling : distinct).map(([, term]) => term);
}

/** A SQL expression with the values of its placeholders, in their order. */
interface Points {
  sql: string;
  params: Bindable[];
}

const joined = (parts: readonly Points[], sql: (parts: string[]) => string): Points => ({
  sql: sql(parts.map((part) => part.sql)),
  params: parts.flatMap((part) => part.params),
});
const total = (parts: readonly Points[]): Points => joined(parts, (sql) => sql.join(" + "));
const best = (parts: readonly Points[]): Points => joined(parts, (sql) => (sql.length > 1 ? `greatest(${sql.join(", ")})` : sql.join("")));

/**
 * SQL: the relevance of a row that already matches `keyword`.
 *
 * What is read without its accents comes from the folded copy where there is
 * one, in a single look that returns a number. One subquery per term, each
 * returning the text, kept that text in memory once per term: nine words over
 * the periodicals overran a 1 GB limit, and folding the abstracts again for
 * every term took longer than the search itself.
 */
function relevanceSql(
  subset: Subset,
  schema: Set<string>,
  { terms, any = false, tag, fullText = true }: RankedKeyword,
): Points {
  const copy = foldedCopy(subset);
  const folded = (column: string): string => (copy ? q(column) : foldTextSql(q(column)));
  const fromRow: Points[] = [];
  const fromFolded: Points[] = [];
  const ranking = rankingTerms(terms);

  const names = [...new Set([...ranking, terms.join(" "), tag ?? ""].map(foldKey).filter(Boolean))];
  for (const column of subset === "index" ? ["Titre", "Titre alternatif"] : ["subject"])
    if (schema.has(column))
      fromRow.push({ sql: `${NAMED} * CAST(${pipeValueIn(q(column), names.length)} AS INTEGER)`, params: names });

  for (const term of ranking) {
    const match = substringMatch(term);
    const typed = term.normalize("NFC").toLowerCase();
    // An accent typed counts, and only the row's own text still has any.
    const accented = typed !== foldText(term);
    const pattern = wordStartPattern(accented ? typed : foldText(term));
    const fields: Points[] = [];
    for (const [weight, present] of TEXT_WEIGHTS[subset]) {
      const columns = present.filter((column) => schema.has(column));
      if (!columns.length) continue;
      const [whole, loose] = [weight * MATCH, weight * LOOSE];
      const cells = (cell: (column: string) => string, params: Bindable[]): Points =>
        best(columns.map((column) => ({ sql: `CASE ${cell(column)} ELSE 0 END`, params })));
      if (!accented)
        fields.push(
          cells(
            (c) => `WHEN ${match.folded(folded(c))} THEN CASE WHEN regexp_matches(${folded(c)}, ?) THEN ${whole} ELSE ${loose} END`,
            [match.param, pattern],
          ),
        );
      else if (!copy)
        fields.push(
          cells((c) => `WHEN regexp_matches(lower(${q(c)}), ?) THEN ${whole} WHEN ${match.sql(q(c))} THEN ${loose}`, [pattern, match.param]),
        );
      else {
        // The same points in two parts: a match with its accents is one without them too.
        fields.push(cells((c) => `WHEN ${match.folded(folded(c))} THEN ${loose}`, [match.param]));
        fromRow.push(cells((c) => `WHEN regexp_matches(lower(${q(c)}), ?) THEN ${whole - loose}`, [pattern]));
      }
    }
    // An index entry counts by its best field. Added up, a description that
    // repeats the word put a prison cited 8 times above a mosque cited 85.
    if (subset === "index" && fields.length) fromFolded.push(best(fields));
    else fromFolded.push(...fields);
  }

  const heavy = HEAVY_COL[subset];
  if (fullText && heavy !== undefined && schema.has(heavy))
    for (const term of ranking) {
      const plain = foldText(term);
      if (FUNCTION_WORDS.has(foldKey(term))) continue;
      const count = `coalesce(${OCCURRENCE} * least(${MAX_OCCURRENCES}, len(regexp_extract_all(${folded(heavy)}, ?))), 0)`;
      const pattern = plain.length < SHORT_TERM ? wordStartPattern(plain) : termPattern(plain);
      const match = substringMatch(term);
      fromFolded.push(
        copy
          ? { sql: `CASE WHEN ${match.folded(folded(heavy))} THEN ${count} ELSE 0 END`, params: [match.param, pattern] }
          : // No CASE here: DuckDB folds the text once for every count without one.
            { sql: count, params: [pattern] },
      );
    }

  if (copy && fromFolded.length) {
    // DuckDB works a subquery out for the whole table before it looks a row up,
    // so the keyword is tested again: the rows it leaves out are never ranked.
    const searched = TEXT_COLS[subset].filter((column) => schema.has(column) && (fullText || column !== heavy));
    const holds = joined(
      terms.map(substringMatch).map((match) => ({
        sql: `(${searched.map((column) => match.folded(q(column))).join(" OR ")})`,
        params: searched.map(() => match.param),
      })),
      (sql) => sql.join(any ? " OR " : " AND "),
    );
    const looked = joined([total(fromFolded), holds], ([sql, kept]) => `coalesce((SELECT ${sql} FROM ${copy} WHERE __id = "o:id" AND (${kept})), 0)`);
    return total([...fromRow, looked]);
  }
  const parts = [...fromRow, ...fromFolded];
  return parts.length ? total(parts) : { sql: "0", params: [] };
}

/** An ORDER BY clause, its parameters, and what the answer calls it. */
export interface ListOrder {
  sql: string;
  params: Bindable[];
  name: Sort | "frequency";
}

/**
 * The order of a search's results: the one asked for, or relevance when there
 * is a keyword to judge by and newest first when there is none. The index
 * ranks equals by how often records name them, everything else by date.
 */
export function searchOrder(subset: Subset, schema: Set<string>, sort: Sort | undefined, keyword?: RankedKeyword): ListOrder {
  const wanted = sort ?? "relevance";
  if (wanted === "oldest" && schema.has("pub_date"))
    return { sql: `ORDER BY NULLIF(TRIM(CAST(pub_date AS VARCHAR)), '') ASC NULLS LAST, "o:id"`, params: [], name: "oldest" };
  const base = subset === "index" ? indexFreqOrder(schema) : pubDateOrder(schema);
  if (wanted !== "relevance" || !keyword?.terms.length)
    return { sql: base, params: [], name: subset === "index" ? "frequency" : "newest" };
  const relevance = relevanceSql(subset, schema, keyword);
  return {
    sql: `ORDER BY (${relevance.sql}) DESC${base ? `, ${base.replace(/^ORDER BY /, "")}` : `, "o:id"`}`,
    params: relevance.params,
    name: "relevance",
  };
}
