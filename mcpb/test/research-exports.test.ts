import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bibliography, citationItem, citationProjection, researchExport } from "../src/tools/researchExports.js";
import { concordanceContexts } from "../src/tools/research/concordance.js";
import { comparisonTimeline } from "../src/tools/research/comparison.js";
import type { Row } from "../src/db.js";
import { at } from "./_must.js";

test("citation exports preserve known metadata without inferring missing names, dates or degree types", () => {
  const book = citationItem("references", {
    id: "references:1", url: "https://example.org/1", title: "Le Bénin", author: "Kadiri, Aïcha|Collectif",
    type: "Livre", date: "1999", publisher: "Éditions du Golfe",
  });
  assert.equal(book.type, "book");
  assert.deepEqual(book.author, [{ literal: "Kadiri, Aïcha" }, { literal: "Collectif" }]);
  assert.deepEqual(book.issued, { "date-parts": [[1999]] });
  assert.equal(book.DOI, undefined);
  const unknown = citationItem("publications", { id: "publications:2", title: "Numéro", date: "2024-02-31" });
  assert.equal(unknown.type, "document");
  assert.equal(unknown.author, undefined);
  assert.equal(unknown.issued, undefined);
  assert.equal(unknown.note, "Stored date: 2024-02-31");
  // #69: the data's labels are qualified ("Thèse de doctorat", "Mémoire de
  // maitrise"), so exact-label matching left every thesis as CSL `document`.
  // CSL `thesis` asserts no degree; genre keeps the label. BibTeX does name the
  // degree: every thesis used to be `misc`, where styles print no university, so
  // a label that states the degree now selects its entry type, and only that.
  for (const [label, entry] of [
    ["Thèse de doctorat", "phdthesis"], ["Mémoire de maitrise", "mastersthesis"], ["Mémoire de licence", "mastersthesis"],
    ["Thèse", "misc"], ["Mémoire", "misc"],
  ] as const) {
    const item = citationItem("references", { id: "references:5", type: label });
    assert.deepEqual([item.type, item.genre], ["thesis", label], label);
    assert.ok(bibliography([item]).startsWith(`@${entry}{`), `${label} is @${entry} in BibTeX`);
  }
  assert.equal(citationItem("references", { id: "references:6", type: "Thésaurus" }).type, "document");
  for (const [label, type] of [
    ["Communication scientifique", "paper-conference"], ["Compte rendu de livre", "review-book"],
    ["Article d'encyclopédie", "entry-encyclopedia"], ["Article de blog", "post-weblog"], ["Working paper", "report"],
  ]) assert.equal(citationItem("references", { id: "references:7", type: label }).type, type, label);
  assert.deepEqual(citationItem("articles", { id: "articles:4", date: "2024-02" }).issued, { "date-parts": [[2024, 2]] });
});

// December 2026: `publisher` holds the journal on articles and reviews and the
// site on blog posts, so all 485 of them were exported without a journal.
test("a citation says where the work appeared, by what the dataset's fields mean for its type", () => {
  const cite = (row: Row) => citationItem("references", { id: "references:1", ...row });
  const article = cite({
    type: "Article de revue", title: "La Tijaniyya", publisher: "Islam et sociétés au sud du Sahara", volume: "12",
    issue: "206|207", page_start: "111", page_end: "130", language: "Français",
  });
  assert.equal(article["container-title"], "Islam et sociétés au sud du Sahara");
  assert.equal(article.publisher, undefined, "a journal is not its article's publisher");
  assert.deepEqual([article.issue, article.page, article.language], ["206-207", "111-130", "fr"]);
  const bib = bibliography([article]);
  for (const field of ["journal = {Islam et sociétés au sud du Sahara}", "number = {206-207}", "pages = {111--130}", "langid = {french}"])
    assert.ok(bib.includes(field), `${field} in ${bib}`);
  // biblatex prints a `language` field in every entry.
  assert.doesNotMatch(bib, /^ {2}language/m);
  assert.doesNotMatch(bibliography([cite({ language: "Anglais|Français" }), cite({ language: "Ewé" })]), /langid/);
  assert.equal(cite({ type: "Article de revue", issue: "2|7" }).issue, "2, 7", "not every pair is one double issue");
  assert.equal(cite({ type: "Article de revue", page_start: "9", page_end: "9" }).page, "9", "one page is not a range");

  const review = cite({ type: "Compte rendu de livre", publisher: "African Affairs", review_of: "Commerce caravanier" });
  assert.deepEqual([review["container-title"], review["reviewed-title"]], ["African Affairs", "Commerce caravanier"]);
  assert.ok(bibliography([review]).startsWith("@article{"));
  const blog = cite({ type: "Article de blog", publisher: "The Conversation" });
  assert.equal(blog["container-title"], "The Conversation");
  assert.match(bibliography([blog]), /^@misc\{[\s\S]*howpublished = \{The Conversation\}/);

  // Supervisors sit in `editor` on theses; the university in `publisher`.
  const thesis = cite({
    type: "Mémoire de licence", editor: "Hamidou Diallo", publisher: "Université de Ouagadougou", provenance: "Ouagadougou", nb_pages: "112",
  });
  assert.equal(thesis.editor, undefined);
  assert.deepEqual([thesis.publisher, thesis["publisher-place"], thesis["number-of-pages"]], ["Université de Ouagadougou", "Ouagadougou", "112"]);
  const degree = bibliography([thesis]);
  for (const field of ["school = {Université de Ouagadougou}", "address = {Ouagadougou}", "type = {Mémoire de licence}"])
    assert.ok(degree.includes(field), `${field} in ${degree}`);

  const entry = cite({ type: "Article d'encyclopédie", book_title: "Encyclopaedia of Islam, THREE", publisher: "Brill", editor: "Kate Fleet" });
  assert.match(bibliography([entry]), /^@incollection\{[\s\S]*booktitle = \{Encyclopaedia of Islam, THREE\}/);
  assert.deepEqual(entry.editor, [{ literal: "Kate Fleet" }]);
  const talk = cite({ type: "Communication scientifique", is_part_of: "ZMO Open Day", provenance: "Berlin" });
  assert.deepEqual([talk["container-title"], talk["event-title"], talk["event-place"]], [undefined, "ZMO Open Day", "Berlin"]);
  const paper = cite({ type: "Working paper", issue: "184", publisher: "Institut für Ethnologie" });
  assert.deepEqual([paper.type, paper.number, paper.issue, paper.genre], ["report", "184", undefined, "Working paper"]);

  assert.equal(cite({ book_title: "L'Afrique des religions", chapter: "1" }).type, "chapter", "an untyped part of a book");

  assert.equal(cite({ title: "Séromon | Imam Yaya" }).title, "Séromon | Imam Yaya", "a spaced bar is the title's own punctuation");
  // Several values never reach a reference list as "A|B".
  const several = cite({
    type: "Livre", title: "Containing Militancy|Contenir l'insurrection", publisher: "Karthala|Presses de l'Université de Lomé",
    provenance: "Lomé|Paris", language: "Anglais|Français",
  });
  assert.deepEqual(
    [several.title, several.publisher, several["publisher-place"], several.language],
    ["Containing Militancy / Contenir l'insurrection", "Karthala; Presses de l'Université de Lomé", "Lomé; Paris", undefined],
  );
});

test("a name is split only where the authority index records the family name", () => {
  const families = new Map([["yao herve kingbewe", "Kingbêwé"], ["coulibaly kassoum", "Coulibaly"], ["mariam tikada", "Chikada"], ["emeri j. van donzel", "van Donzel"]]);
  const item = citationItem("references", {
    id: "references:1", author: "Yao Hervé Kingbêwé|Coulibaly Kassoum|Mariam Tikada|Human Rights Watch|A. T.", editor: "Emeri J. van Donzel",
  }, families);
  assert.deepEqual(item.author, [
    { family: "Kingbêwé", given: "Yao Hervé" }, { family: "Coulibaly", given: "Kassoum" },
    { literal: "Mariam Tikada" }, { literal: "Human Rights Watch" }, { literal: "A. T." },
  ]);
  const bib = bibliography([item]);
  assert.ok(bib.includes("author = {Kingbêwé, Yao Hervé and Coulibaly, Kassoum and {Mariam Tikada} and {Human Rights Watch} and {A. T.}}"), bib);
  assert.ok(bib.includes("editor = {van Donzel, Emeri J.}"), bib);
});

test("BibTeX preserves literal names and escapes metadata with hostile syntax", () => {
  const bib = bibliography([citationItem("articles", {
    id: "articles:10", title: "{Title} & 50% _ \\input{x}", author: "Research and Development|Smith, John",
    date: "2024-02-29", url: "https://example.org/a_b",
  })]);
  // Changed deliberately for #69: url and doi are verbatim fields, so `_` stays
  // as written (it used to become `a\_b`, a broken link in every IWAC url).
  assert.match(bib, /^@article\{iwac-articles:10,/);
  assert.ok(bib.includes("author = {{Research and Development} and {Smith, John}}"));
  assert.ok(bib.includes("\\{Title\\} \\& 50\\% \\_ \\textbackslash{}input\\{x\\}"));
  assert.ok(bib.includes("date = {2024-02-29}"));
  assert.ok(bib.includes("url = {https://example.org/a_b}"));
  // The verbatim fields stay inert: braces and backslashes are percent-encoded
  // and line breaks dropped, so hostile metadata cannot close the field.
  const hostile = bibliography([citationItem("references", {
    id: "references:11", url: "https://example.org/x}\n@misc{evil,\\input{y}", doi: "10.1007/978-3-031-89940-9_23#%&~$^",
  })]);
  assert.ok(hostile.includes("url = {https://example.org/x%7D@misc%7Bevil,%5Cinput%7By%7D}"), hostile);
  assert.ok(hostile.includes("doi = {10.1007/978-3-031-89940-9_23#%&~$^}"), hostile);
  assert.equal(hostile.split("\n@").length, 1, "no injected entry");
});

test("manifest identifies its exact page and the projection excludes body/model blobs", () => {
  const projection = citationProjection("references", new Set(["o:id", "title", "pub_date", "author", "abstract", "embedding_OCR", "doi"]));
  assert.ok(projection.includes('"doi"'));
  assert.ok(!projection.includes("abstract"));
  assert.ok(!projection.includes("embedding"));
  const result = researchExport("manifest", "articles", [{ id: "articles:101", url: "https://example.org/101" }], { country: "Benin" }, { offset: 20, limit: 1, total_matches: 100 });
  const manifest = JSON.parse(result.content);
  assert.equal(manifest.offset, 20);
  assert.equal(manifest.returned, 1);
  assert.equal(manifest.has_more, true);
  assert.equal(manifest.records[0].id, "articles:101");
  assert.deepEqual(manifest.selection, { country: "Benin" });
  assert.match(manifest.provenance.snapshot_id, /^[0-9a-f]{64}$/);
});

test("concordance source offsets survive accents/astral characters and reject unreliable normalization offsets", () => {
  const source = "🕌 Le pèlerinage arrive. Le PÈLERINAGE repart.";
  const data = concordanceContexts(source, ["pelerinage", "PÈLERINAGE", "  "], "OCR");
  assert.equal(data.match_count, 2, "fold-equivalent aliases do not double-count occurrences");
  assert.deepEqual(data.matched_terms, ["pelerinage"]);
  const context = at(data.contexts, 0);
  assert.equal(context.offset_unit, "utf16");
  assert.equal(source.slice(context.start, context.end), context.match);
  assert.equal(data.source_field, "OCR");
  assert.equal(data.source_text_sha256, createHash("sha256").update(source).digest("hex"));
  const decomposed = concordanceContexts("Un pe\u0300lerinage ancien", ["pèlerinage"], "OCR");
  assert.equal(decomposed.match_count, 1);
  assert.equal(decomposed.source_offsets_available, false);
  assert.equal(at(decomposed.contexts, 0).start, undefined);
  assert.equal(at(decomposed.contexts, 0).match, "pèlerinage");
});

test("concordance bounded storage handles blank input and counts long repeated OCR", () => {
  assert.equal(concordanceContexts("some text", ["", " \n\t"], "OCR").match_count, 0);
  const data = concordanceContexts("hadj ".repeat(100_000), ["hadj"], "OCR");
  assert.equal(data.match_count, 100_000);
  assert.equal(data.contexts.length, 3);
});

test("temporal comparison uses a common corpus denominator within the union of the requested date scopes", async () => {
  const source = `(SELECT * FROM (VALUES ('1995-06-15','Benin'),('1995-10-15','Togo'),('1995','Benin'),
    ('1996/1997','Benin'),('bad-date','Benin'),('2000','Togo'),('','Togo')) t(pub_date,country))`;
  const schema = new Set(["pub_date", "country"]);
  const scoped = await comparisonTimeline("articles", schema, source,
    { country: "Benin", date_from: "1995-06", date_to: "1995-06" },
    { country: "Togo", date_from: "1995-10", date_to: "1995-10" });
  assert.deepEqual(scoped?.rows, [
    { selection: "A", year: "1995", count: 2, denominator: 3, share: 2 / 3 },
    { selection: "B", year: "1995", count: 1, denominator: 3, share: 1 / 3 },
  ]);
  const all = await comparisonTimeline("articles", schema, source, { country: "Benin" }, { country: "Togo" });
  assert.ok(all?.rows.some((row) => row.year === "(undated)"));
  assert.ok(all?.rows.some((row) => row.year === "(invalid date)"));
  assert.ok(all?.rows.some((row) => row.year === "(multiyear)"));
  assert.ok(all?.rows.every((row) => row.count <= row.denominator));
  assert.equal(await comparisonTimeline("index", new Set(["Titre"]), source, {}, {}), undefined);
});
