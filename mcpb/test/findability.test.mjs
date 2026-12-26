// Finding things under the names people use, and reading the best matches first.
// Every case here failed in the December 2026 audit: the counts were right, but
// a subject typed under its everyday name selected nothing, a keyword passed
// over the curated tags, and its first page held whatever was newest.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withEditedFixtures, withFixtureScope } from "./_fixture-client.mjs";

const payload = (r) => r.structuredContent ?? JSON.parse(r.content[0].text);
const call = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
  return payload(result);
};
/** Ids in the order they came. */
const order = (page) => page.results.map((r) => String(r.id));
const ids = (page) => order(page).sort();

const addToIndex = (conn) => conn.run(`INSERT INTO edited ("o:id", "Titre", "Titre alternatif", "Type", frequency) VALUES
  (451, 'Mawlid', 'Maouloud|Mouloud', 'Sujets', 40),
  (452, 'Association des imams du Bénin', 'AIMB', 'Organisations', 9),
  (453, 'Alliance islamique du Bénin', 'AIMB', 'Organisations', 7),
  (454, 'Imamat', 'Imam', 'Sujets', 30),
  (455, 'Imam', '', 'Notices d''autorité', 3),
  (456, 'Laïcité', '', 'Sujets', 20)`);

test("a tag filter finds a subject under its other names, and says so", async () => {
  await withEditedFixtures({
    index: addToIndex,
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, country, pub_date) VALUES
      ('921', 'Une nuit de prières', 'Mawlid', 'Benin', '2011-02-15'),
      ('922', 'Le guide de la mosquée', 'Imamat', 'Benin', '2012-01-01'),
      ('923', 'Un nouveau guide', 'Imam', 'Benin', '2013-01-01'),
      ('924', 'Un congrès', 'Association des imams du Bénin', 'Benin', '2014-01-01'),
      ('920', 'Une assemblée', 'Alliance islamique du Bénin', 'Benin', '2015-01-01')`),
  }, async (client) => {
    for (const subject of ["Mawlid", "Maouloud", "MOULOUD"])
      assert.deepEqual(ids(await call(client, "search_articles", { subject })), ["921"], subject);
    assert.match((await call(client, "search_articles", { subject: "Maouloud" })).note, /"Maouloud" is another name for the tag "Mawlid"/);
    assert.equal((await call(client, "search_articles", { subject: "Mawlid" })).note, undefined);
    // Every tool that takes a tag reads it the same way.
    for (const [tool, args, total] of [
      ["get_temporal_distribution", { subject: "Maouloud" }, "total_matches"],
      ["explore_corpus", { selection: { subject: "Maouloud" } }, "total_matches"],
      ["get_field_distribution", { field: "country", subject: "Maouloud" }, "total_matches"],
    ]) {
      const p = await call(client, tool, args);
      assert.equal(p[total], 1, `${tool}: ${JSON.stringify(p).slice(0, 300)}`);
      assert.match(p.note, /another name for the tag "Mawlid"/, tool);
      assert.equal(p.filters.subject, "Maouloud", `${tool} echoes what was asked`);
    }
    // A name several tags share is not guessed at.
    const shared = await call(client, "search_articles", { subject: "AIMB" });
    assert.equal(shared.total_matches, 0);
    assert.match(shared.note, /several tags: "Association des imams du Bénin", "Alliance islamique du Bénin"/);
    // A generic notice repeating the name does not settle it: both tags are in use.
    assert.deepEqual(ids(await call(client, "search_articles", { subject: "Imam" })), ["922", "923"]);
    assert.deepEqual(ids(await call(client, "search_articles", { subject: "Imamat" })), ["922"]);
    // An exact filter stays exact.
    assert.equal((await call(client, "explore_corpus", { selection: { exact: { subject: ["Maouloud"] } } })).total_matches, 0);
  });
});

test("a name stands for a tag that items there carry, not for any record it belongs to", async () => {
  await withEditedFixtures({
    index: (conn) => conn.run(`INSERT INTO edited ("o:id", "Titre", "Titre alternatif", "Type", frequency) VALUES
      (471, 'Économie islamique', '', 'Sujets', 2), (472, 'Finance islamique', 'Économie islamique', 'Sujets', 229),
      (473, 'Palais de l''Élysée', 'Élysée', 'Lieux', 1), (474, 'Présidence française', 'Élysée', 'Organisations', 14)`),
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, country) VALUES
      ('951', 'Un prêt sans intérêt', 'Finance islamique', 'Benin'), ('952', 'Une réception', 'Présidence française', 'Benin')`),
  }, async (client) => {
    // A record that tags nothing has the name typed for its title.
    const finance = await call(client, "search_articles", { subject: "Économie islamique" });
    assert.deepEqual(ids(finance), ["951"]);
    assert.match(finance.note, /"Économie islamique" is another name for the tag "Finance islamique", which is matched too/);
    assert.match((await call(client, "search_articles", { keyword: "économie islamique" })).note, /The curated tag "Finance islamique" marks 1 item/);
    // A place shares this one with a tag.
    const palace = await call(client, "search_articles", { subject: "Élysée" });
    assert.deepEqual([ids(palace), /the tag "Présidence française"/.test(palace.note)], [["952"], true]);
    // "Dahomey" names the place Bénin, which is no tag, and no periodical carries the finance one.
    for (const [tool, subject] of [["search_articles", "Dahomey"], ["search_publications", "Économie islamique"]]) {
      const p = await call(client, tool, { subject });
      assert.deepEqual([p.total_matches, p.note], [0, undefined], `${tool} ${subject}`);
    }
  });
});

test("a tag that selects nothing suggests a name that would, never itself", async () => {
  await withEditedFixtures({
    index: addToIndex,
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, country) VALUES
      ('925', 'Un projet', 'AICD', 'Benin'), ('926', 'Une fête', 'Aïd el-Fitr', 'Benin'), ('927', 'La fin du jeûne', 'Aïd el-Fitr', 'Benin'),
      ('928', 'Le mouton', 'Fête de l''Aïd', 'Benin'), ('929', 'Des dons', 'Aide humanitaire', 'Benin'), ('930', 'Une veillée', 'Mawlid', 'Benin'),
      ('931', 'Un vote', 'Mariam Diallo|Président Traoré', 'Benin')`),
  }, async (client) => {
    const near = async (args) => (await call(client, "search_articles", args)).did_you_mean;
    assert.deepEqual(await near({ subject: "Ramadhan" }), { subject: ["Ramadan"] });
    // Quotation marks are no part of a name, nor a name by themselves.
    assert.deepEqual(await near({ subject: "« Ramadhan »" }), { subject: ["Ramadan"] });
    assert.equal(await near({ subject: '""' }), undefined);
    // "Ramadan" is stored; the country excluded everything.
    assert.equal(await near({ subject: "Ramadan", country: "Benin" }), undefined);
    // A tag that holds the word typed comes before one spelled like it, the most used first, and "Aide" is another word.
    assert.deepEqual(await near({ subject: "aid" }), { subject: ["Aïd el-Fitr", "Fête de l'Aïd", "AICD"] });
    // One suggestion per tag, under the name its articles carry.
    assert.deepEqual(await near({ subject: "Maoulod" }), { subject: ["Mawlid"] });
    // The title the press adds is no part of what is close.
    assert.deepEqual(await near({ subject: "Président Diallo" }), { subject: ["Mariam Diallo"] });
  });
});

test("without the authority index a tag still matches as typed, and the answer says that", async () => {
  await withEditedFixtures({ index: null }, async (client) => {
    const p = await call(client, "search_articles", { subject: "Ramadan" });
    assert.deepEqual(ids(p), ["102", "103"]);
    assert.match(p.note, /authority index could not be read/);
    assert.deepEqual(ids(await call(client, "search_articles", { keyword: "ramadan" })), ["102", "103"]);
  });
});

test("a keyword reaches the curated tags, and names the tag it could have been", async () => {
  await withEditedFixtures({
    index: addToIndex,
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, country, pub_date) VALUES
      ('931', 'Débat à l''Assemblée', 'Religion|Laïcité', 'Benin', '2011-02-15')`),
    references: (conn) => conn.run(`UPDATE edited SET subject = 'Laïcité' WHERE "o:id" = '304'`),
  }, async (client) => {
    const p = await call(client, "search_articles", { keyword: "laicite" });
    assert.deepEqual(ids(p), ["931"]);
    assert.match(p.note, /The curated tag "Laïcité" marks 1 item under the other filters: subject="Laïcité" selects it/);
    assert.equal((await call(client, "get_temporal_distribution", { keyword: "laicite" })).total_matches, 1);
    assert.deepEqual(ids(await call(client, "search_references", { keyword: "laïcité" })), ["304"]);
    assert.ok((await call(client, "search", { query: "laïcité" })).results.some((r) => r.id === "articles:931"));
    // Not repeated to a caller who already filters by tag, and silent when the tag is not used there.
    assert.equal((await call(client, "search_articles", { keyword: "laicite", subject: "Religion" })).note, undefined);
    assert.equal((await call(client, "search_articles", { keyword: "laicite", country: "Togo" })).note, undefined);
  });
});

test("a keyword's results come most relevant first, in one order across pages", async () => {
  await withEditedFixtures({
    index: addToIndex,
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, "descriptionAI", "OCR", country, pub_date) VALUES
      ('941', 'Visite du ministre', '', 'Résumé.', 'Il a été question de zakat.', 'Benin', '2020-05-05'),
      ('942', 'Visite du préfet', '', 'Résumé.', 'La zakat, encore la zakat, toujours la zakat.', 'Benin', '2019-05-05'),
      ('943', 'Une réunion', '', 'La zakat est au programme.', '', 'Benin', '2010-05-05'),
      ('944', 'La zakat au village', '', 'Résumé.', '', 'Benin', '2005-05-05'),
      ('945', 'Un don', 'Zakat', 'Résumé.', '', 'Benin', '1999-05-05'),
      ('946', 'Monsieur Azakatou', '', 'Résumé.', '', 'Benin', '2021-05-05')`),
  }, async (client) => {
    const relevant = ["945", "944", "943", "946", "942", "941"];
    const p = await call(client, "search_articles", { keyword: "zakat" });
    // Tag, title, abstract, then a name that merely contains it, then the text by how often it says it.
    assert.deepEqual(order(p), relevant);
    assert.equal(p.order, "relevance");
    const pages = [];
    for (let offset = 0; offset < 6; offset += 2)
      pages.push(...order(await call(client, "search_articles", { keyword: "zakat", limit: 2, offset })));
    assert.deepEqual(pages, relevant);
    const newest = await call(client, "search_articles", { keyword: "zakat", sort: "newest" });
    assert.deepEqual([order(newest), newest.order], [["946", "941", "942", "943", "944", "945"], "newest"]);
    const oldest = await call(client, "search_articles", { keyword: "zakat", sort: "oldest" });
    assert.deepEqual([order(oldest), oldest.order], [["945", "944", "943", "942", "941", "946"], "oldest"]);
    // Nothing to judge relevance by.
    assert.equal((await call(client, "search_articles", { country: "Benin", sort: "relevance" })).order, "newest");
    assert.deepEqual(
      (await call(client, "search", { query: "zakat" })).results.filter((r) => r.category === "articles").map((r) => r.id.slice(9)),
      relevant,
    );
  });
});

test("accents and other names count toward relevance", async () => {
  await withEditedFixtures({
    index: addToIndex,
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, "descriptionAI", country, pub_date) VALUES
      ('951', 'Les jeunes musulmans de Parakou', '', 'Une rencontre de jeunes.', 'Benin', '2022-05-05'),
      ('952', 'Conseils de santé', '', 'Rompre le jeûne sans danger.', 'Benin', '2001-05-05'),
      ('953', 'Le Maouloud à Porto-Novo', '', 'Résumé.', 'Benin', '2022-05-05'),
      ('954', 'Veillée de prières (Maouloud)', 'Mawlid', 'Résumé.', 'Benin', '2001-05-05')`),
  }, async (client) => {
    const fasting = order(await call(client, "search_articles", { keyword: "jeûne", country: "Benin" }));
    assert.deepEqual(fasting, ["952", "951"], "typed with its accent, jeûne is not jeune");
    // "Maouloud" names the tag "Mawlid", so the tagged article leads.
    assert.deepEqual(order(await call(client, "search_articles", { keyword: "Maouloud" })), ["954", "953"]);
  });
});

test("the folded copy of the text finds and orders what the text itself does", async () => {
  await withFixtureScope(async (scope) => {
    const [{ client: copied }, { client: plain }] = await Promise.all([
      scope.connect({ name: "copied", stderr: "ignore" }),
      scope.connect({ name: "plain", stderr: "ignore", env: { IWAC_TEXT_CACHE: "false" } }),
    ]);
    const calls = [];
    for (const keyword of ["Mecque", "mosquees", "l’organisation", "\"pèlerinage à La Mecque\"", "fidèles Cotonou", "100%", "(hadj", "a", "introuvable"])
      calls.push(
        ["search_articles", { keyword }],
        ["search_publications", { keyword }],
        ["get_temporal_distribution", { keyword }],
        ["explore_corpus", { mode: "concordance", selection: { keyword } }],
      );
    calls.push(["search", { query: "fidèles" }], ["search_articles", { keyword: "hadj", keyword_aliases: ["ramadan"] }]);
    // Twice, so the second round is answered from a finished copy.
    for (const _round of [1, 2])
      for (const [tool, args] of calls) {
        const [fast, slow] = await Promise.all([call(copied, tool, args), call(plain, tool, args)]);
        assert.deepEqual(fast, slow, `${tool} ${JSON.stringify(args)}`);
      }
  });
});

test("a keyword counted along lines where the readable text differs says so", async () => {
  await withEditedFixtures({
    index: (conn) => conn.run(`INSERT INTO edited ("o:id", "Titre", "Type", frequency) VALUES (481, 'Hadj', 'Sujets', 20)`),
    publications: (conn) => conn.run(`INSERT INTO edited ("o:id", title, newspaper, "OCR", "OCR_is_public") VALUES
      ('291', 'Appel n° 1', 'Appel', 'Le hadj.', true), ('292', 'Appel n° 2', 'Appel', 'Le hadj.', true), ('293', 'Le hadj', 'Islam Hebdo', '', false)`),
    // Ten articles a decade: every one readable in the 1990s, one in the 2020s.
    articles: async (conn) => {
      await conn.run("DELETE FROM edited");
      for (const [decade, readable] of [[1990, 10], [2020, 1]])
        for (let i = 0; i < 10; i++)
          await conn.run(`INSERT INTO edited ("o:id", title, subject, "descriptionAI", "OCR", "OCR_is_public", country, newspaper, pub_date) VALUES
            ('${decade + i}', 'Le hadj', 'Hadj', 'Résumé.', ${i < readable ? "'Le hadj.'" : "''"}, ${i < readable},
             '${decade === 1990 ? "Togo" : "Niger"}', '${decade === 1990 ? "Togo-Presse" : "Le Sahel"}', '${decade + i}-01-01')`);
    },
  }, async (client) => {
    const note = async (name, args) => (await call(client, name, args)).note ?? "";
    const trend = await note("get_temporal_distribution", { keyword: "hadj" });
    assert.match(trend, /by decade 1990s 100%, 2020s 10%/);
    assert.match(trend, /subject tag, or among readable items with normalize_by=searchable/);
    assert.match(await note("get_temporal_distribution", { keyword: "hadj", group_by: "country" }), /by country Niger 10%, Togo 100%/);
    assert.match(await note("get_field_distribution", { field: "country", keyword: "hadj" }), /by country Niger 10%, Togo 100%/);
    assert.match(await note("search_articles", { keyword: "hadj", country: "Niger" }), /Only 1 of the 10 items under the other filters carry full text here/);
    assert.match(await note("search_articles", { keyword: "hadj", date_from: "2021" }), /None of the 9 items under the other filters carries full text/);
    // The statistics by newspaper cover the articles, so a note on the periodicals does not point there.
    assert.match(await note("get_field_distribution", { field: "newspaper", keyword: "hadj" }), /by newspaper from 10% to 100% \(get_newspaper_stats/);
    const series = await note("get_field_distribution", { subset: "publications", field: "newspaper", keyword: "hadj" });
    assert.match(series, /1 of 5 series have none\. Keyword counts/);
    // Every other answer that sets keyword counts side by side along these lines.
    const [byDecade, byCountry, byNewspaper] = [/by decade 1990s 100%, 2020s 10%/, /by country Niger 10%, Togo 100%/, /by newspaper from 10% to 100%/];
    for (const [name, args, ...expected] of [
      ["get_place_distribution", {}, byCountry],
      ["get_lexical_metrics", {}, byDecade],
      ["get_lexical_metrics", { group_by: "country" }, byCountry],
      ["get_lexical_metrics", { group_by: "newspaper" }, byNewspaper],
      ["get_topic_distribution", { over_time: true }, byDecade],
      ["explore_corpus", { mode: "compare", selection: { keyword: "hadj" }, comparison: { subject: "Hadj" } }, /A: The share/, byDecade, byCountry, byNewspaper],
    ]) {
      const said = await note(name, name === "explore_corpus" ? args : { keyword: "hadj", ...args });
      for (const pattern of expected) assert.match(said, pattern, `${name} ${JSON.stringify(args)}`);
    }
    // Two keywords over the same items read the same text: once is enough.
    const both = await note("explore_corpus", { mode: "compare", selection: { keyword: "hadj" }, comparison: { keyword: "résumé" } });
    assert.equal(both.split("is uneven").length, 2, both);
    assert.doesNotMatch(both, /[AB]: The share/);
    // What the hint counts is what the same call with the tag returns.
    const readable = { country: "Niger", normalize_by: "searchable" };
    assert.match(await note("get_temporal_distribution", { keyword: "hadj", ...readable }), /The curated tag "Hadj" marks 1 item under the other filters/);
    assert.equal((await call(client, "get_temporal_distribution", { subject: "Hadj", ...readable })).total_matches, 1);
    // Nothing to warn about: a tag, a readable selection, a comparison among readable items, lunar months.
    for (const [name, args] of [
      ["get_temporal_distribution", { subject: "Hadj" }],
      ["get_field_distribution", { field: "country", subject: "Hadj" }],
      ["search_articles", { keyword: "hadj" }],
      ["search_articles", { keyword: "hadj", country: "Togo" }],
      ["get_temporal_distribution", { keyword: "hadj", country: "Niger", normalize_by: "searchable" }],
      ["get_place_distribution", { subject: "Hadj" }],
      ["get_lexical_metrics", { subject: "Hadj" }],
      ["get_topic_distribution", { keyword: "hadj" }],
      ["get_topic_distribution", { subject: "Hadj", over_time: true }],
      ["explore_corpus", { mode: "compare", selection: { subject: "Hadj" }, comparison: { country: "Togo" } }],
    ]) assert.doesNotMatch(await note(name, args), /full text/, `${name} ${JSON.stringify(args)}`);
    // The overviews give the shares themselves.
    const stats = await call(client, "get_collection_stats", {});
    assert.deepEqual(stats.article_fulltext_percent, { by_country: { Niger: 10, Togo: 100 }, by_decade: { "1990s": 100, "2020s": 10 } });
    const countries = (await call(client, "get_country_comparison", {})).countries;
    assert.deepEqual(Object.fromEntries(countries.map((c) => [c.country, c.fulltext_percent])), { Niger: 10, Togo: 100 });
    const papers = (await call(client, "get_newspaper_stats", {})).newspapers;
    assert.deepEqual(Object.fromEntries(papers.map((n) => [n.newspaper, n.fulltext_percent])), { "Le Sahel": 10, "Togo-Presse": 100 });
  });
});

test("the subject list holds the event tags too, and says which they are", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "subjects", stderr: "ignore" });
    const { results } = await call(client, "list_subjects", {});
    const types = Object.fromEntries(results.map((r) => [r.title, r.type]));
    assert.equal(types.Ramadan, "Sujets");
    assert.equal(types["Conférence islamique de 1995"], "Événements");
    assert.deepEqual([...new Set(Object.values(types))].sort(), ["Sujets", "Événements"]);
    // One type needs no label on every row.
    assert.ok((await call(client, "list_persons", {})).results.every((r) => r.type === undefined));
  });
});

test("the index lists an exact name first, then the entries most cited, whatever their description says", async () => {
  await withEditedFixtures({
    index: (conn) => conn.run(`INSERT INTO edited ("o:id", "Titre", "Titre alternatif", "Description", "Type", frequency) VALUES
      (471, 'Prison civile de Parakou', '', 'Prison de Parakou, au Bénin.', 'Lieux', 8),
      (472, 'Grande mosquée de Parakou', '', 'Lieu de culte.', 'Lieux', 85),
      (473, 'Monparakou', '', '', 'Lieux', 300),
      (474, 'Conseil du Borgou', 'Parakou', '', 'Organisations', 2),
      (475, 'Parakou', '', '', 'Lieux', 1),
      (476, 'Nikki', '', 'Commune au nord de Parakou.', 'Lieux', 900)`),
  }, async (client) => {
    const p = await call(client, "search_index", { keyword: "Parakou" });
    // The name, as title or other name; then names that contain it, by citations; then a word that merely does.
    assert.deepEqual([order(p), p.order], [["474", "475", "472", "471", "473"], "relevance"]);
    const unified = (await call(client, "search", { query: "Parakou", limit: 20 })).results;
    // `search` also reads descriptions, which come last however often the entry is cited.
    assert.deepEqual(unified.filter((r) => r.category === "index").map((r) => r.id.slice(6)), ["474", "475", "472", "471", "476", "473"]);
  });
});

test("a person is found under the name the collection files them by", async () => {
  await withEditedFixtures({
    index: (conn) => conn.run(`INSERT INTO edited ("o:id", "Titre", "Titre alternatif", "Type", frequency) VALUES
      (461, 'Aboubacar Fofana', 'Boikary Fofana', 'Personnes', 580), (462, 'Cheikh Anta Diop', '', 'Personnes', 12)`),
    references: (conn) => conn.run(`INSERT INTO edited ("o:id", title, author) VALUES
      ('391', 'Un article à deux', 'Frédérick Madore|Louis Audet Gosselin')`),
  }, async (client) => {
    const found = async (keyword) => {
      const p = await call(client, "search_index", { keyword });
      return [ids(p), p.note];
    };
    // The press writes the title, the record leaves it out.
    for (const keyword of ["Cheikh Aboubacar Fofana", "El Hadj Aboubacar Fofana", "Dr. Fofana Aboubacar", "\"Cheick Boikary Fofana\"", "El-Hadj Fofana"]) {
      const [records, note] = await found(keyword);
      assert.deepEqual(records, ["461"], keyword);
      assert.match(note, /without the title/, keyword);
    }
    // An office is not a title before a name, so it is looked for whole.
    assert.deepEqual(await found("Président de la Fofana"), [[], undefined]);
    // Where the title belongs to the name, nothing is dropped and nothing is said.
    assert.deepEqual(await found("Cheikh Anta Diop"), [["462"], undefined]);
    assert.deepEqual((await found("El Hadj Omar Tall"))[0], ["403"]);
    // A spelling the index does not hold brings back the one it does.
    const near = await call(client, "search_index", { keyword: "Cheikh Aboubakar Fofanna" });
    assert.equal(near.total_matches, 0);
    assert.ok(near.did_you_mean.keyword.includes("Aboubacar Fofana"));
    assert.deepEqual((await call(client, "search_index", { keyword: '"Aboubakar Fofanna"' })).did_you_mean, near.did_you_mean);
    // Authors are stored forename first; bibliographies write the family name first.
    const by = async (author) => ids(await call(client, "search_references", { author }));
    for (const author of ["Madore, Frédérick", "frederick madore", "Madore", "Gosselin, Louis"]) assert.deepEqual(await by(author), ["391"], author);
    assert.deepEqual(await by("Louis Madore"), [], "two co-authors are not one person");
    assert.deepEqual(await by(" , "), [], "punctuation names nobody, not everybody");
    // Suggestions keep to the type asked for.
    const place = await call(client, "search_index", { keyword: "Cheikh Aboubakar Fofanna", index_type: "Lieux" });
    assert.deepEqual([place.total_matches, place.did_you_mean], [0, undefined]);
  });
});

test("a concordance lists the items whose text it can show, and counts the others", async () => {
  await withEditedFixtures({
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, subject, "OCR", country, pub_date) VALUES
      ('961', 'La zakat en débat', '', '', 'Benin', '2021-01-01'),
      ('962', 'Un don', 'Zakat', '', 'Benin', '2020-01-01'),
      ('963', 'Au village', '', 'On y parle de la zakat.', 'Benin', '2011-01-01'),
      ('964', 'En ville', '', 'La zakat, puis la zakat.', 'Benin', '2010-01-01')`),
  }, async (client) => {
    const selection = { keyword: "zakat" };
    const page = await call(client, "explore_corpus", { mode: "concordance", selection, limit: 1 });
    assert.deepEqual([page.rows.map((r) => r.id), page.total_matches, page.listed_matches, page.has_more], [["articles:963"], 4, 2, true]);
    assert.match(page.note, /2 of the 4 matching items are not listed/);
    const last = await call(client, "explore_corpus", { mode: "concordance", selection, limit: 1, offset: 1 });
    assert.deepEqual([last.rows.map((r) => [r.id, r.match_count]), last.has_more], [[["articles:964", 2]], false]);
    assert.equal((await call(client, "explore_corpus", { selection })).total_matches, 4);
    const complete = await call(client, "explore_corpus", { mode: "concordance", selection: { ...selection, date_to: "2012" } });
    assert.equal(complete.listed_matches, 2);
    assert.doesNotMatch(complete.note, /not listed/);
  });
});

test("result rows say whether the text can be read, and name the labels' model once", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "rows", stderr: "ignore" });
    for (const [tool, args] of [["search_articles", {}], ["search_by_sentiment", {}], ["explore_corpus", {}]]) {
      const p = await call(client, tool, args);
      const rows = p.results ?? p.rows;
      assert.equal(p.sentiment_model, "claude-haiku-5-5", tool);
      assert.ok(rows.every((r) => r.sentiment_model === undefined && typeof r.has_fulltext === "boolean"), `${tool}: ${JSON.stringify(rows[0])}`);
    }
    const article = await call(client, "get_article", { article_id: 101 });
    assert.equal(article.sentiment_model, "claude-haiku-5-5");
    const readable = (await call(client, "search_articles", {})).results.find((r) => String(r.id) === "101").has_fulltext;
    assert.equal(readable, Boolean(article.ocr_text));
    assert.equal((await call(client, "search_references", {})).sentiment_model, undefined);
    assert.ok((await call(client, "search_publications", {})).results.every((r) => typeof r.has_fulltext === "boolean"));
    // Of the recordings, one is transcribed.
    const recordings = (await call(client, "list_audiovisual", {})).results;
    assert.deepEqual(recordings.filter((r) => r.has_transcription).map((r) => String(r.id)), ["601"]);
  });
});

test("a picture of a disc is not offered as its recording", async () => {
  await withEditedFixtures({
    audiovisual: (conn) => conn.run(`UPDATE edited SET "PDF" = 'https://example.org/media/601.JPG' WHERE "o:id" = '601'`),
  }, async (client) => {
    const files = Object.fromEntries((await call(client, "list_audiovisual", {})).results.map((r) => [r.id, r.media_url]));
    assert.deepEqual(files, { 601: undefined, 602: "https://example.org/media/602.mp4", 603: undefined });
    assert.equal((await call(client, "get_audiovisual", { audiovisual_id: 601 })).media_url, undefined);
  });
});

test("a detail tool reads the ids that searches return, and no other kind's", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "ids", stderr: "ignore" });
    const { title } = await call(client, "get_article", { article_id: 101 });
    for (const article_id of ["101", " 101 ", "articles:101", "https://islam.zmo.de/afrique_ouest/item/101"])
      assert.equal((await call(client, "get_article", { article_id })).title, title, article_id);
    for (const article_id of ["publications:201", "iwac-article-0000101", "1e2", "", true, null, [101]]) {
      const refused = await client.callTool({ name: "get_article", arguments: { article_id } });
      assert.ok(refused.isError, JSON.stringify(article_id));
      assert.match(refused.content[0].text, /`fetch` takes any id/, JSON.stringify(article_id));
    }
    const { tools } = await client.listTools();
    for (const tool of tools)
      for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {}))
        if (/_id$/.test(name)) assert.equal(schema.type, "integer", `${tool.name}.${name}`);
  });
});

test("search says how to go on from nothing, and what it did not read", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "nothing", stderr: "ignore", env: { IWAC_SEMANTIC_SEARCH_ENABLED: "true" } });
    const question = await call(client, "search", { query: "comment la presse parle-t-elle du voile" });
    assert.equal(question.count, 0);
    assert.match(question.hint, /No item contains all \d+ words.*semantic_search_articles/);
    // One with more words than a search takes is refused with the same way on.
    const long = await client.callTool({ name: "search", arguments: { query: "comment la presse du Burkina Faso parle-t-elle du voile des élèves musulmanes dans les écoles publiques" } });
    assert.ok(long.isError);
    assert.match(JSON.parse(long.content[0].text).error, /at most 12 terms, and this one has 1[3-9]$/);
    assert.match(JSON.parse(long.content[0].text).hint, /^Search one concept or name at a time\..*semantic_search_articles/);
    assert.match((await call(client, "search", { query: "introuvable" })).hint, /search_index/);
    const found = await call(client, "search", { query: "ramadan" });
    assert.equal(found.hint, undefined);
    // Listed category by category only when one was missed.
    assert.equal(found.search_coverage, undefined);
    assert.equal(typeof found.deep_scan, "boolean");
    const { client: lexical } = await scope.connect({ name: "lexical", stderr: "ignore" });
    assert.doesNotMatch((await call(lexical, "search", { query: "comment la presse parle-t-elle du voile" })).hint, /semantic/);
    const { client: small } = await scope.connect({ name: "small", stderr: "ignore", env: { IWAC_TOOL_PROFILE: "search" } });
    assert.equal((await call(small, "search", { query: "introuvable" })).hint, "Try another spelling or the French name.");
  });
});

test("fetch opens the research guide, and says why an item has no text", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "guide", stderr: "ignore" });
    const guide = await call(client, "fetch", { id: "skill://iwac-mcp/SKILL.md" });
    assert.equal(guide.category, "guide");
    const resource = await client.readResource({ uri: "skill://iwac-mcp/SKILL.md" });
    assert.equal(guide.text, resource.contents[0].text);
    const missing = await client.callTool({ name: "fetch", arguments: { id: "skill://iwac-mcp/nope.md" } });
    assert.ok(missing.isError);
    assert.ok(JSON.parse(missing.content[0].text).valid_ids.includes("skill://iwac-mcp/SKILL.md"));
    const text = async (id) => (await call(client, "fetch", { id })).text;
    assert.match(await text("articles:104"), /No full text for this item in this dataset/);
    assert.match(await text("images:701"), /no description/);
    // The other names of a record are how a reader recognises it.
    assert.equal((await call(client, "fetch", { id: "index:401" })).metadata.alternate_titles, "Dahomey");
  });
});
