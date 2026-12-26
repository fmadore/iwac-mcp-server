import type { Subset } from "../config.js";
import { q, type Row } from "../db.js";
import { requestProvenance } from "../provenance.js";
import type { FamilyNames } from "./shared/authority.js";
import { TITLE_COL } from "./shared/fields.js";
import { validateDateBounds } from "./shared/filters.js";
import { foldKey } from "./shared/fold.js";
import { canonicalUrlSql } from "./shared/urls.js";

export const EXPORT_MODES = ["manifest", "csl_json", "bibtex"] as const;
export type ExportMode = (typeof EXPORT_MODES)[number];
export const isExportMode = (mode: string): mode is ExportMode => (EXPORT_MODES as readonly string[]).includes(mode);

/** Select citation metadata only. Body, model annotations and vectors never enter an export. */
export function citationProjection(subset: Subset, schema: Set<string>): string {
  const fields = new Map([
    ["o:id", "id"], [TITLE_COL[subset], "title"], ["pub_date", "date"],
    ...["author", "creator", "editor", "newspaper", "publisher", "book_title", "is_part_of", "type", "doi",
      "volume", "issue", "page_start", "page_end", "edition", "language",
      // On the other subsets these describe the scan or the holding, not the publication.
      ...(subset === "references" ? ["provenance", "nb_pages", "chapter", "review_of"] : []),
    ].map((field): [string, string] => [field, field]),
  ]);
  const columns = [...fields].filter(([field]) => schema.has(field)).map(([field, alias]) => `${q(field)} AS ${q(alias)}`);
  // The canonical page, derived like every result's (shared/urls.ts), not the stored `iwac_url`.
  if (schema.has("o:id")) columns.splice(1, 0, `${canonicalUrlSql(schema)} AS ${q("url")}`);
  return columns.join(", ");
}

const value = (row: Row, field: string): string | undefined => {
  const stored = row[field];
  return stored === undefined || stored === null || !String(stored).trim() ? undefined : String(stored).trim();
};
const values = (row: Row, field: string): string[] => (value(row, field) ?? "").split("|").map((part) => part.trim()).filter(Boolean);
/** Several values of one field, as a reference list prints them (co-publishers). */
const joined = (row: Row, field: string): string | undefined => values(row, field).join("; ") || undefined;

export type CitedName = { family: string; given: string } | { literal: string };

/**
 * A stored name in CSL's parts, when the authority index records its family
 * name. The given part is whatever else the name says ("Yao Hervé" Kingbêwé),
 * so splitting neither adds nor drops a word, and it works for a name written
 * family first. Anything else (an organisation, initials, a name the index does
 * not split) stays one literal, which no citation style will invert.
 */
function citedName(name: string, families: FamilyNames): CitedName {
  const family = foldKey(families.get(foldKey(name)) ?? "");
  const words = name.split(/\s+/);
  const size = family.split(/\s+/).length;
  if (family && size < words.length && !/,|\band\b/i.test(name)) {
    const last = words.slice(-size).join(" ");
    if (foldKey(last) === family) return { family: last, given: words.slice(0, -size).join(" ") };
    const first = words.slice(0, size).join(" ");
    if (foldKey(first) === family) return { family: first, given: words.slice(size).join(" ") };
  }
  return { literal: name };
}

/** "206|207" is one double issue: print the run, not the separator. */
function issueNumber(row: Row): string | undefined {
  const parts = values(row, "issue");
  const run = parts.length > 1 && parts.every((part, i) => /^\d+$/.test(part) && Number(part) === Number(parts[0]) + i);
  return run ? `${parts[0]}-${parts.at(-1)}` : parts.join(", ") || undefined;
}

/** ISO 639 codes for the collection's language labels: citation styles read
 * the code to decide how to capitalize a title, and ignore "Français". */
const LANGUAGE_CODES: Record<string, string> = {
  Français: "fr", Anglais: "en", Arabe: "ar", Allemand: "de", Espagnol: "es", Italien: "it", Slovène: "sl",
  Haoussa: "ha", Mooré: "mos", Dioula: "dyu", Ewé: "ee", Kabyè: "kbp", Dendi: "ddn",
};
/** The same languages by the names babel knows, for BibTeX's `langid`: it tells
 * biblatex how to hyphenate a title. (`language` would print the name in every
 * entry of the bibliography.) */
const BABEL_NAMES: Record<string, string> = {
  fr: "french", en: "english", ar: "arabic", de: "german", es: "spanish", it: "italian", sl: "slovene",
};
/** CSL holds one language, so an item in several has none rather than a guess. */
function languageCode(row: Row): string | undefined {
  const [only, ...others] = values(row, "language");
  return only === undefined || others.length ? undefined : (LANGUAGE_CODES[only] ?? only);
}

/** Preserve date precision; omit ranges/malformed dates instead of guessing. */
function issued(stored: string | undefined): { "date-parts": number[][] } | undefined {
  if (!stored || !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(stored) || validateDateBounds(stored).err) return undefined;
  return { "date-parts": [stored.split("-").map(Number)] };
}

function citationType(subset: Subset, row: Row): string {
  if (subset === "articles") return "article-newspaper";
  if (subset === "images") return "graphic";
  // A record without a type that names its book is a part of that book.
  const stored = value(row, "type") ?? (value(row, "book_title") ? "Chapitre de livre" : "");
  // The data qualifies its degree labels ("Thèse de doctorat", "Mémoire de
  // maitrise", "Mémoire de licence"); a bare "Thèse" or "Mémoire" never occurs.
  if (/^(?:Thèse|Mémoire)(?:\s|$)/u.test(stored)) return "thesis";
  const known: Record<string, string> = {
    "Article de revue": "article-journal", Livre: "book", "Chapitre de livre": "chapter", Rapport: "report",
    "Communication scientifique": "paper-conference", "Compte rendu de livre": "review-book",
    "Article d'encyclopédie": "entry-encyclopedia", "Article de blog": "post-weblog", "Working paper": "report",
    "Enregistrement vidéo": "motion_picture",
  };
  return known[stored] ?? "document";
}

/**
 * On these types the dataset's `publisher` names what the text appeared in: the
 * journal of all 457 journal articles and 18 reviews, the site of a blog post.
 * Exported as a publisher, it left every one of them without a journal.
 */
const APPEARED_IN_PUBLISHER = new Set(["article-journal", "review-book", "post-weblog"]);

export function citationItem(subset: Subset, row: Row, families: FamilyNames = new Map()): Row {
  const type = citationType(subset, row);
  const item: Row = { id: String(row.id), type, URL: value(row, "url") };
  const people = (field: string): CitedName[] | undefined => {
    const names = values(row, field).map((name) => citedName(name, families));
    return names.length ? names : undefined;
  };
  const publisher = joined(row, "publisher");
  const serial = APPEARED_IN_PUBLISHER.has(type);
  // A talk has no container: `is_part_of` names the event it was given at.
  const talk = type === "paper-conference";
  const fields: Record<string, unknown> = {
    // "Titre|Title" holds two parallel titles; " | " is the punctuation of one.
    title: value(row, "title")?.replace(/(?<=\S)\|(?=\S)/g, " / "), author: people("author") ?? people("creator"),
    // A thesis lists its supervisors under `editor`; they did not edit it.
    editor: type === "thesis" ? undefined : people("editor"), issued: issued(value(row, "date")),
    "container-title":
      value(row, "newspaper") ?? value(row, "book_title") ?? (serial ? (publisher ?? value(row, "is_part_of")) : talk ? undefined : value(row, "is_part_of")),
    "event-title": talk ? value(row, "is_part_of") : undefined,
    "reviewed-title": joined(row, "review_of"),
    publisher: serial ? undefined : publisher,
    [talk ? "event-place" : "publisher-place"]: joined(row, "provenance"),
    DOI: value(row, "doi"), volume: value(row, "volume"),
    // A report's number is not a journal issue.
    [type === "report" ? "number" : "issue"]: issueNumber(row),
    edition: value(row, "edition"), "chapter-number": value(row, "chapter"), language: languageCode(row),
    page: [...new Set([value(row, "page_start"), value(row, "page_end")])].filter(Boolean).join("-") || undefined,
    "number-of-pages": value(row, "nb_pages"),
  };
  for (const [key, field] of Object.entries(fields)) if (field !== undefined) item[key] = field;
  // CSL's genre carries the degree; the stored label is kept as written.
  if (type === "thesis" || value(row, "type") === "Working paper") item.genre = value(row, "type");
  // Keep a non-machine-readable date as supplied, without synthesizing a year.
  if (value(row, "date") && !fields.issued) item.note = `Stored date: ${value(row, "date")}`;
  return item;
}

/** Escape syntax per character so replacements never re-escape one another. */
function bibEscape(text: string): string {
  const escapes: Record<string, string> = {
    "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "%": "\\%", "&": "\\&", "#": "\\#",
    _: "\\_", $: "\\$", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}",
  };
  return [...text.replace(/[\r\n]+/g, " ")].map((char) => escapes[char] ?? char).join("");
}

/**
 * `url` and `doi` are verbatim fields in biblatex (and inside `\url{}`), so
 * LaTeX escapes would end up in the link: `afrique_ouest` became
 * `afrique\_ouest` in every IWAC url. Keep them as written, but still strip
 * line breaks and percent-encode the three characters that could close the
 * field or start a command, which keeps hostile metadata inert.
 */
function bibVerbatim(text: string): string {
  return text.replace(/[\r\n]+/g, "").replace(/[{}\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const BIB_TYPES: Record<string, string> = {
  book: "book", chapter: "incollection", "entry-encyclopedia": "incollection", "article-journal": "article",
  "article-newspaper": "article", "review-book": "article", report: "techreport",
};

/** The BibTeX entry type. It names the degree, so only a label that does
 * ("Thèse de doctorat", not a bare "Thèse") leaves `misc`. */
function bibType(item: Row): string {
  const degree = item.type === "thesis" ? String(item.genre ?? "") : "";
  if (degree.startsWith("Thèse de doctorat")) return "phdthesis";
  if (/^Mémoire de (?:maîtrise|maitrise|master|licence)/.test(degree)) return "mastersthesis";
  return BIB_TYPES[String(item.type)] ?? "misc";
}

const bibName = (name: CitedName): string =>
  "literal" in name ? `{${bibEscape(name.literal)}}` : `${bibEscape(name.family)}, ${bibEscape(name.given)}`;

export function bibliography(items: Row[]): string {
  return items.map((item) => {
    const type = bibType(item);
    const fields: [string, string][] = [];
    for (const key of ["author", "editor"]) {
      const names = item[key] as CitedName[] | undefined;
      if (names) fields.push([key, names.map(bibName).join(" and ")]);
    }
    const container = type === "article" ? "journal" : type === "incollection" ? "booktitle" : "howpublished";
    const mapping = {
      title: "title", "container-title": container, "event-title": "howpublished",
      publisher: type.endsWith("thesis") ? "school" : type === "techreport" ? "institution" : "publisher",
      "publisher-place": "address", "event-place": "address", DOI: "doi", URL: "url", volume: "volume", issue: "number",
      number: "number", "chapter-number": "chapter", page: "pages", "number-of-pages": "pagetotal", edition: "edition", note: "note",
    };
    for (const [key, target] of Object.entries(mapping))
      if (item[key]) {
        const text = (key === "URL" || key === "DOI" ? bibVerbatim : bibEscape)(String(item[key]));
        fields.push([target, key === "page" ? text.replace("-", "--") : text]);
      }
    const langid = BABEL_NAMES[String(item.language)];
    if (langid) fields.push(["langid", langid]);
    // The default wording of these two entry types ("Master's thesis",
    // "Technical Report") would misname the work, so it is given here.
    if (item.genre === "Mémoire de licence" || item.genre === "Working paper") fields.push(["type", bibEscape(String(item.genre))]);
    const date = (item.issued as { "date-parts": number[][] } | undefined)?.["date-parts"][0];
    if (date) {
      fields.push(["year", String(date[0])]);
      // `date` also preserves month/day for biblatex-aware consumers.
      fields.push(["date", date.map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-")]);
    }
    const key = `iwac-${String(item.id).replace(/[^a-zA-Z0-9:-]/g, "-")}`;
    return `@${type}{${key},\n${fields.map(([field, text]) => `  ${field} = {${text}}`).join(",\n")}\n}`;
  }).join("\n\n");
}

export function researchExport(
  mode: ExportMode,
  subset: Subset,
  rows: Row[],
  filters: Record<string, unknown>,
  pagination: { offset: number; limit: number; total_matches: number },
  families?: FamilyNames,
) {
  const manifest = {
    export_version: "iwac-corpus-v1", subset, selection: filters,
    ...pagination, returned: rows.length, has_more: pagination.offset + rows.length < pagination.total_matches,
    order: "pub_date descending NULLS LAST when available, then item ID",
    records: rows.map(({ id, url, title, date }) => ({ id, url, ...(title ? { title } : {}), ...(date ? { date } : {}) })),
    provenance: requestProvenance("explore_corpus", { mode, subset, selection: filters, offset: pagination.offset, limit: pagination.limit }),
    note:
      "This manifest identifies this page only. Compare snapshot_id across pages; restart the export if it changes." +
      (mode === "manifest" ? "" : " Citation fields are stored metadata, not verified bibliographic corrections. A name is split into family and given name where the authority index records the family name, and kept whole otherwise."),
  };
  const citations = rows.map((row) => citationItem(subset, row, families));
  // One citation per line: readable, and a page costs a fifth fewer tokens than indented JSON.
  const csl = () => `[\n${citations.map((citation) => JSON.stringify(citation)).join(",\n")}\n]`;
  const content = mode === "bibtex" ? bibliography(citations) : mode === "csl_json" ? csl() : JSON.stringify(manifest, null, 2);
  return { ...exportFile(mode, subset, String(pagination.offset)), content, ...(mode !== "manifest" ? { manifest } : {}) };
}

/** Format, media type and file name of an export; `label` tells pages apart
 * (their offset) from a linked whole-selection export ("all"). */
export function exportFile(mode: ExportMode, subset: Subset, label: string) {
  return {
    format: mode,
    mime_type: mode === "bibtex" ? "application/x-bibtex" : mode === "csl_json" ? "application/vnd.citationstyles.csl+json" : "application/json",
    filename: `iwac-${subset}-${label}-${mode}.${mode === "bibtex" ? "bib" : "json"}`,
  };
}
