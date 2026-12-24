// -----------------------------------------------------------------------------
// The one definition of "the same text" (accents, case, apostrophes, ligatures)
// -----------------------------------------------------------------------------
//
// Matching happens twice: DuckDB decides which records match, and JavaScript
// then finds the passage inside the record. Both sides are built here, so a
// record a search returned can never be reported as "keyword not found".
//
// Three spellings of one word are treated as equal besides accents and case:
//   - apostrophes: the French press OCR mixes ' and ’ within one corpus, and a
//     keyboard types only the first. `l'État islamique` matched 9 articles with
//     one and 129 with the other.
//   - ligatures: "cœur" and "coeur".
//   - quotation marks delimiting a phrase (keywordTerms in filters.ts).

/** Every character read as an apostrophe. Includes ʿ and ʾ (ayn and hamza in
 * scholarly transliteration), which a keyboard also types as '. */
const APOSTROPHES = "'’‘ʼʻʿʾ`´";

/** The apostrophes other than ', quoted for SQL's translate(). */
const APOSTROPHE_VARIANTS = APOSTROPHES.slice(1);

/**
 * SQL: the comparison key of a text expression, for equality, joins and
 * similarity. Not for a substring test over OCR, where substringMatch reads
 * the same and costs one pass less.
 */
export function foldSql(expr: string): string {
  const quotes = "''".repeat(APOSTROPHE_VARIANTS.length);
  return (
    `replace(replace(translate(strip_accents(lower(trim(${expr}))), '${APOSTROPHE_VARIANTS}', '${quotes}'), ` +
    `'œ', 'oe'), 'æ', 'ae')`
  );
}

/** SQL: the text a substring is looked for in (case and accents removed; the
 * spelling variants are left to the pattern, see substringMatch). */
export const foldTextSql = (expr: string): string => `strip_accents(lower(${expr}))`;

/** What a word borders on, in lowercase text: not a digit or a Latin letter,
 * with or without an accent. RE2's \\b knows no accented letter, and \\p{L}
 * takes 3.5 ms to compile against 0.2, once per term and column. */
const BORDER = "[^a-z0-9ß-öø-ʯ]";

/** `term` where a word starts with it, over folded text: "mosquée" also finds "Mosquées". */
export const wordStartPattern = (term: string): string => `(?:^|${BORDER})${termPattern(term)}`;

/** `term` as whole words, over folded text: "aid" is in "Aïd el-Fitr", not in "Aide". */
export const wholeWordPattern = (term: string): string => `${wordStartPattern(term)}(?:$|${BORDER})`;

/** What substringMatch must turn into a regular expression: a LIKE pattern
 * cannot say "either of these spellings" without also accepting others. */
const HAS_VARIANTS = new RegExp(`[${APOSTROPHES}œæ]|oe|ae`, "i");

/**
 * A regular expression for one literal term, as DuckDB's RE2 and JavaScript
 * both read it. Everything but the spelling variants is matched as typed:
 * regex metacharacters are escaped, so "100%" or "(sic)" stay plain text.
 */
export function termPattern(term: string): string {
  let out = "";
  for (let i = 0; i < term.length; i++) {
    const c = term.charAt(i);
    const pair = (c + term.charAt(i + 1)).toLowerCase();
    if (APOSTROPHES.includes(c)) out += `[${APOSTROPHES}]`;
    else if (pair === "oe" || pair === "ae") {
      out += pair === "oe" ? "(?:œ|oe)" : "(?:æ|ae)";
      i++;
    } else if (c === "œ" || c === "Œ") out += "(?:œ|oe)";
    else if (c === "æ" || c === "Æ") out += "(?:æ|ae)";
    else out += /[\\^$.*+?()[\]{}|/]/.test(c) ? `\\${c}` : c;
  }
  return out;
}

/**
 * Escape LIKE metacharacters in a user-supplied substring so `%`, `_`, and `\`
 * match literally inside the `%...%` pattern. Without this, `keyword="100%"`
 * matches "100" followed by anything and a stray `_` matches any character —
 * silently distorted match counts, which matter when counts feed historical
 * claims.
 */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * SQL: "this column contains this term", as a predicate with one placeholder
 * plus the value to bind to it.
 *
 * ILIKE alone is accent-SENSITIVE: `pelerinage` matches 27 articles while
 * `pèlerinage` matches 1,816, and the dataset mixes conventions ("Benin"
 * unaccented vs "Côte d'Ivoire" accented), so both sides are folded. A term
 * that has more than one spelling goes through a regular expression instead of
 * LIKE; over the 16,715 articles' OCR the two cost the same (~0.85 s), where
 * folding the apostrophes of every row costs half as much again.
 */
export function substringMatch(term: string): {
  sql: (colExpr: string) => string;
  /** The same predicate over a column that already went through foldTextSql. */
  folded: (foldedExpr: string) => string;
  param: string;
} {
  const variants = HAS_VARIANTS.test(term);
  const folded = (text: string) =>
    variants ? `regexp_matches(${text}, ${foldTextSql("?")})` : `${text} LIKE ${foldTextSql("?")} ESCAPE '\\'`;
  return {
    sql: (col) => folded(foldTextSql(col)),
    folded,
    param: variants ? termPattern(term) : `%${escapeLike(term)}%`,
  };
}

/** SQL: whole-value equality on the comparison key. */
export function foldedEquals(colExpr: string): string {
  return `${foldSql(colExpr)} = ${foldSql("?")}`;
}

/**
 * Accent/case-fold a string for in-JS matching: strip_accents(lower()) on the
 * JavaScript side, with every apostrophe as '.
 *
 * Index-stability: the input is NFC-normalised, and the fold then maps each
 * UTF-16 unit to exactly one unit, so offsets into the folded string remain
 * valid in the (NFC) original — keywordExcerpts relies on this and normalises
 * its haystack before slicing. That is also why two things are left to
 * termMatcher: ligatures (œ would become two units) and the combining marks
 * that have no precomposed letter (Arabic vowel signs, ɛ̀ in Fon or Bambara),
 * which strip_accents deletes. Use foldKey where offsets do not matter.
 *
 * U+0130 (İ, dotted capital I) is mapped to a plain I before lowercasing
 * because it is the ONE code point whose toLowerCase() is longer than itself
 * ("i" + combining dot, two units). Left alone, each occurrence shifted every
 * later excerpt offset by one. DuckDB folds it to a bare "i", so this also keeps
 * the two folds in agreement.
 */
export function foldText(s: string): string {
  return s
    .normalize("NFC")
    .replace(/\u0130/g, "I")
    .toLowerCase()
    .replace(ACCENTED, (c) => c.normalize("NFD")[0] ?? c)
    .replace(APOSTROPHE_VARIANT, "'");
}

/** The blocks whose letters strip_accents reduces to a base letter: Latin
 * (French accents; the dotted letters of Arabic transliteration and Yoruba),
 * Greek, Cyrillic, and the Arabic letters carrying hamza or madda. */
const ACCENTED = /[À-ɏͰ-ӿآ-ئۀۂۓḀ-ỿἀ-῿]/g;
const APOSTROPHE_VARIANT = new RegExp(`[${APOSTROPHE_VARIANTS}]`, "g");

/** The comparison key of a string, as foldSql computes it for a column. */
export function foldKey(s: string): string {
  return foldText(s).replace(/\p{M}/gu, "").replaceAll("œ", "oe").replaceAll("æ", "ae").trim();
}

/**
 * A matcher for one literal term over text already put through foldText, with
 * the offsets still valid in that text. Null for a term with nothing to match,
 * which would otherwise succeed at every position.
 */
export function termMatcher(term: string, foldedText: string): RegExp | null {
  const needle = foldText(term).replace(/\p{M}/gu, "").trim();
  if (!needle) return null;
  const pattern = termPattern(needle);
  // Marks survive in the haystack (see foldText); let each letter carry some.
  // Only where there are any, since the check costs a step per character.
  if (!/\p{M}/u.test(foldedText)) return new RegExp(pattern, "gu");
  return new RegExp(pattern.replace(/\\.|\[[^\]]*\]|\(\?:[^)]*\)|[\s\S]/gu, "$&\\p{M}*"), "gu");
}
