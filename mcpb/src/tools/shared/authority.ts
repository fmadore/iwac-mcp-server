// Tags under their other names.
//
// An item carries one name per subject, its authority record's title: "Hadj",
// "Aïd al-Adha (Tabaski)", "Mawlid". Readers and the press say Pèlerinage,
// Tabaski, Maouloud, and a whole-value tag filter answered "0 articles" for
// subjects tagged on hundreds or thousands of them (99 of 100 alternate names
// sampled in December 2026). The curated index already lists those names in
// `Titre alternatif`, so a filter reads the tag through it and says that it did.
import { ensureView, q, query, queryScalarSingle, viewGeneration, viewName, type Bindable } from "../../db.js";
import type { Subset } from "../../config.js";
import { isDatasetAccessError } from "../../hf.js";
import { requestSignal } from "../../request.js";
import { pipeValueEquals, pipeValueIn } from "./filters.js";
import { foldedEquals, foldKey, foldSql } from "./fold.js";

interface NamedRecord {
  title: string;
  /** The name is the record's own title, not one of its alternate titles. */
  byTitle: boolean;
  /** A record of a real type, not one of the generic notices. */
  typed: boolean;
}

/**
 * The generic record type. A few of these are tags ("Diplomatie"), but several
 * only repeat another record's alternate name: "Imam" beside the tag "Imamat",
 * "Femme" beside "Femmes". So a title match on one does not settle a reading.
 */
const GENERIC_TYPE = "Notices d'autorité";

const carriedByView = new Map<Subset, { generation: number; tags: ReadonlySet<string> }>();

/** The tags the items of a subset carry, as comparison keys. */
async function carriedTags(subset: Subset): Promise<ReadonlySet<string>> {
  if (!(await ensureView(subset)).has("subject")) return new Set();
  const generation = viewGeneration(subset);
  const known = carriedByView.get(subset);
  if (known?.generation === generation) return known.tags;
  const rows = await query(
    `SELECT DISTINCT ${foldSql("tag")} AS tag FROM
     (SELECT unnest(str_split(coalesce("subject", ''), '|')) AS tag FROM ${viewName(subset)})`,
  );
  const tags = new Set(rows.map((r) => String(r.tag)));
  carriedByView.set(subset, { generation, tags });
  return tags;
}

/**
 * The records a name belongs to whose title is a tag of `subset`, or null when
 * the index cannot be read. The others are not tags there: "Dahomey" also names
 * the place Bénin, and a record nothing is tagged with holds the title
 * "Économie islamique", another name for the 229 articles on "Finance islamique".
 */
async function recordsNamed(subset: Subset, name: string): Promise<NamedRecord[] | null> {
  try {
    const schema = await ensureView("index");
    if (!schema.has("Titre") || !schema.has("Titre alternatif")) return [];
    const byTitle = foldedEquals(q("Titre"));
    const [rows, tags] = await Promise.all([
      query(
        `SELECT "Titre" AS title, ${foldSql(q("Titre"))} AS tag, ${byTitle} AS by_title, ${schema.has("Type") ? `coalesce("Type", '')` : "''"} AS type
         FROM ${viewName("index")} WHERE ${byTitle} OR ${pipeValueEquals(q("Titre alternatif"))} ORDER BY "o:id"`,
        [name, name, name],
      ),
      carriedTags(subset),
    ]);
    return rows.filter((r) => tags.has(String(r.tag))).map((r) => ({
      title: String(r.title ?? "").trim(),
      byTitle: r.by_title === true,
      typed: r.type !== GENERIC_TYPE,
    }));
  } catch (err) {
    // The index only widens a filter the subset can already answer: losing it
    // must not cost the answer. A cancelled call or a refused token still ends.
    requestSignal()?.throwIfAborted();
    if (isDatasetAccessError(err)) throw err;
    console.error(`[iwac] warning: authority index unavailable, tag names not resolved: ${(err as Error).message}`);
    return null;
  }
}

/** Distinct titles, by the server's own notion of the same text. */
function distinctTitles(records: NamedRecord[]): string[] {
  return [...new Map(records.filter((r) => r.title).map((r) => [foldKey(r.title), r.title])).values()];
}

const quoted = (titles: string[]): string => titles.map((t) => `"${t}"`).join(", ");

/** How a `subject` filter reads the value it was given. */
export interface TagReading {
  /** Titles matched besides the value as typed. */
  titles: string[];
  /** What the answer must say about that, if anything. */
  note?: string;
}

/**
 * Read a tag filter through the authority index. Another name for exactly one
 * tag also matches that tag; a name several tags share ("AIMB", "JEM") is left
 * as typed and its candidates are named, never guessed.
 */
export async function readTag(subset: Subset, value: string): Promise<TagReading> {
  const name = value.trim();
  const records = await recordsNamed(subset, name);
  if (!records)
    return {
      titles: [],
      note: `The authority index could not be read, so "${name}" was matched only as typed, not under the tag's other names.`,
    };
  if (records.some((r) => r.byTitle && r.typed)) return { titles: [] };
  const titles = distinctTitles(records.filter((r) => !r.byTitle));
  if (titles.length === 1)
    return { titles, note: `"${name}" is another name for the tag ${quoted(titles)}, which is matched too.` };
  if (titles.length > 1)
    return { titles: [], note: `"${name}" is another name for several tags: ${quoted(titles)}. Filter by one of these.` };
  return { titles: [] };
}

/** The one tag of `subset` a keyword names, by title or by another name, if any. */
export async function tagNamed(subset: Subset, keyword: string): Promise<string | undefined> {
  const name = keyword.replace(/["“”„«»]/g, "").trim();
  const records = name ? ((await recordsNamed(subset, name)) ?? []) : [];
  const readings = [
    records.filter((r) => r.byTitle && r.typed),
    records.filter((r) => !r.byTitle && r.typed),
    records.filter((r) => r.byTitle),
  ];
  const titles = distinctTitles(readings.find((r) => r.length) ?? []);
  return titles.length === 1 ? titles[0] : undefined;
}

/**
 * What to say when a keyword names a curated `tag`: how many items the tag
 * selects under the search's `others` filters. A word search and a tag answer
 * different questions, and callers kept counting the word when they meant the
 * subject (707 Togo articles contain "hadj"; 150 carry the tag).
 */
export async function tagHint(
  subset: Subset,
  schema: Set<string>,
  tag: string | undefined,
  others: { where: string[]; params: Bindable[] },
): Promise<string | undefined> {
  if (!tag || !schema.has("subject")) return undefined;
  const where = [...others.where, pipeValueEquals(q("subject"))].join(" AND ");
  const n = Number(
    await queryScalarSingle<number | bigint>(`SELECT COUNT(*) FROM ${viewName(subset)} WHERE ${where}`, [...others.params, tag]),
  );
  return n
    ? `The curated tag "${tag}" marks ${n} item${n === 1 ? "" : "s"} under the other filters: subject="${tag}" selects ${n === 1 ? "it" : "them"}.`
    : undefined;
}

/**
 * The `subject` predicate of a tool that builds its own WHERE clause (the
 * others go through selectionFilters). Returns the note its answer must carry.
 */
export async function subjectFilter(
  subset: Subset,
  schema: Set<string>,
  where: string[],
  params: Bindable[],
  value: string | undefined,
): Promise<string | undefined> {
  const name = value?.trim();
  if (!name || !schema.has("subject")) return undefined;
  const { titles, note } = await readTag(subset, name);
  where.push(pipeValueIn(q("subject"), 1 + titles.length));
  params.push(name, ...titles);
  return note;
}

/**
 * SQL listing every name a subject filter on `subset` accepts, as `value`, with
 * the `title` of its tag and the number `n` of items that carry it: the tags in
 * use, and the other names their authority records list.
 */
export async function tagNamesSql(subset: Subset): Promise<string> {
  const tags = `SELECT trim(tag) AS title, COUNT(*) AS n FROM
    (SELECT unnest(str_split(coalesce("subject", ''), '|')) AS tag FROM ${viewName(subset)}) GROUP BY 1`;
  const index = await ensureView("index").catch(() => new Set<string>());
  requestSignal()?.throwIfAborted();
  if (!index.has("Titre") || !index.has("Titre alternatif")) return `SELECT title AS value, title, n FROM (${tags})`;
  return `WITH tags AS (${tags})
    SELECT title AS value, title, n FROM tags UNION ALL
    SELECT trim(name), title, n FROM
      (SELECT "Titre" AS record, unnest(str_split(coalesce("Titre alternatif", ''), '|')) AS name FROM ${viewName("index")})
      JOIN tags ON ${foldSql("record")} = ${foldSql("title")}`;
}

/**
 * Titles the press puts before a name and the records leave out: "Cheikh
 * Aboubacar Fofana" is filed as "Aboubacar Fofana". Folded (foldKey).
 */
const NAME_TITLES = new Set(
  ("cheikh cheick cheik sheikh sheik shaykh hadj hadji hadja hajj hajji hajja elhadj elhadji el-hadj el-hadji alhaji alhadji " +
    "al-hajj imam oustaz oustadh ustaz ustadh mallam malam maitre docteur dr professeur prof pr monseigneur mgr monsieur madame " +
    "m mr mme mlle president presidente ministre general colonel capitaine").split(" "),
);

/** `name` without quotation marks, which are no part of it. */
export const unquoted = (name: string): string => name.replace(/["“”„«»]/g, " ").trim();

/** `name` without such titles, or undefined when it holds none, or nothing else. */
export function withoutTitles(name: string): string | undefined {
  const words = unquoted(name).split(/\s+/);
  const kept = words.filter((word, i) => {
    const key = foldKey(word).replace(/\.$/, "");
    const next = foldKey(words[i + 1] ?? "");
    // "El Hadj": the article goes with the title.
    if (key === "el" || key === "al") return !/^ha(d|j)j/.test(next);
    // "Président de la République" is an office, not a title before a name.
    return !NAME_TITLES.has(key) || /^(de|du|des)$|^d'/.test(next);
  });
  return kept.length && kept.length < words.length ? kept.join(" ") : undefined;
}

/** Folded person name → the family name its authority record gives. */
export type FamilyNames = ReadonlyMap<string, string>;

const familyNamesByGeneration = new Map<number, FamilyNames>();

/**
 * The family names the index records (about 2,000 people), for citation
 * exports. A name two records split differently is left out. Without a usable
 * index the map is empty, and every exported name stays whole.
 */
export async function familyNames(): Promise<FamilyNames> {
  try {
    const schema = await ensureView("index");
    if (!["Titre", "Type", "Nom"].every((column) => schema.has(column))) return new Map();
    const generation = viewGeneration("index");
    const known = familyNamesByGeneration.get(generation);
    if (known) return known;
    const rows = await query(
      `SELECT ${foldSql(q("Titre"))} AS name, any_value(trim("Nom")) AS family FROM ${viewName("index")}
       WHERE "Type" = 'Personnes' AND NULLIF(trim("Nom"), '') IS NOT NULL
       GROUP BY 1 HAVING COUNT(DISTINCT ${foldSql(q("Nom"))}) = 1`,
    );
    const names = new Map(rows.map((r) => [String(r.name), String(r.family)]));
    familyNamesByGeneration.clear();
    familyNamesByGeneration.set(generation, names);
    return names;
  } catch (err) {
    requestSignal()?.throwIfAborted();
    if (isDatasetAccessError(err)) throw err;
    console.error(`[iwac] warning: authority index unavailable, names exported whole: ${(err as Error).message}`);
    return new Map();
  }
}
