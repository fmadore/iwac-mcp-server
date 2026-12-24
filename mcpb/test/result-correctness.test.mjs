// Results a researcher would quote, checked against numbers worked out by hand.
// Each of these was wrong once, or could be broken without any test noticing.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { withEditedFixtures, withFixtureScope } from "./_fixture-client.mjs";

const payload = (r) => r.structuredContent ?? JSON.parse(r.content[0].text);
const call = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
  return payload(result);
};
const refused = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(result.isError, `${name} should refuse ${JSON.stringify(args)}`);
  return JSON.parse(result.content[0].text);
};
const ids = (page) => page.results.map((r) => String(r.id)).sort();

test("one word matches in every spelling the press uses", async () => {
  await withEditedFixtures({
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, OCR, country, subject, newspaper) VALUES
      ('911', 'droite', 'l''État islamique au cœur du débat', 'Benin', 'Droits de l''homme', 'L''Autre'),
      ('912', 'courbe', 'L’ÉTAT ISLAMIQUE au coeur du débat', 'Benin', 'Droits de l’homme', 'L’Autre'),
      ('913', 'autre',  'l état islamique, au choeur', 'Benin', '', '')`),
    references: (conn) => conn.run(`UPDATE edited SET abstract_en = 'Women and veiling' WHERE "o:id" = '301'`)
      .catch(async () => {
        await conn.run("ALTER TABLE edited ADD COLUMN abstract_en VARCHAR");
        await conn.run(`UPDATE edited SET abstract_en = 'Women and veiling' WHERE "o:id" = '301'`);
      }),
  }, async (client) => {
    for (const apostrophe of ["'", "’", "ʼ"]) {
      const phrase = `l${apostrophe}état islamique`;
      for (const keyword of [`"${phrase}"`, `« ${phrase} »`, `“${phrase}”`])
        assert.deepEqual(ids(await call(client, "search_articles", { keyword })), ["911", "912"], keyword);
      assert.deepEqual(ids(await call(client, "search_articles", { subject: `Droits de l${apostrophe}homme` })), ["911", "912"]);
      assert.deepEqual(ids(await call(client, "search_articles", { newspaper: `l${apostrophe}autre` })), ["911", "912"]);
      assert.equal((await call(client, "get_temporal_distribution", { keyword: `"${phrase}"` })).total_matches, 2);
      // What the search found, the reader finds.
      for (const id of [911, 912])
        assert.equal((await call(client, "get_article", { article_id: id, keyword: `"${phrase}"` })).match_count, 1);
    }
    for (const keyword of ["cœur", "coeur"])
      assert.deepEqual(ids(await call(client, "search_articles", { keyword })), ["911", "912"], keyword);
    await call(client, "search_articles", { country: "Côte d’Ivoire" });
    assert.deepEqual(ids(await call(client, "search_references", { keyword: "veiling" })), ["301"]);
  });
});

test("date bounds include their own day and nothing beyond it", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "day-bounds", stderr: "ignore" });
    const between = async (date_from, date_to) => ids(await call(client, "search_articles", { date_from, date_to }));
    // Article 101 is dated 1995-06-15.
    assert.deepEqual(await between("1995-06-15", "1995-06-15"), ["101"]);
    assert.deepEqual(await between("1995-06-01", "1995-06-15"), ["101"]);
    assert.deepEqual(await between("1995-06-15", "1995-06-30"), ["101"]);
    assert.deepEqual(await between("1995-06-01", "1995-06-14"), []);
    assert.deepEqual(await between("1995-06-16", "1995-06-30"), []);
  });
});

test("shares divide by the same country, outlet and dates, not by the theme", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "denominators", stderr: "ignore" });
    // Benin holds 101 (1995, text) and 106 (2001, text); Niger holds 104 (2019, no text).
    const scoped = await call(client, "get_temporal_distribution", {
      country: "Benin", subject: "Pèlerinage", keyword: "Mecque", normalize_by: "scope",
    });
    assert.deepEqual(scoped.distribution, { 1995: 1 });
    assert.deepEqual(scoped.denominators, { all: { 1995: 1, 2001: 1 } });
    // A year with items and no match is a true 0, not a gap.
    assert.deepEqual(scoped.share_percent, { all: { 1995: 100, 2001: 0 } });
    assert.equal((await call(client, "get_temporal_distribution", { country: "Benin" })).share_percent, undefined);
    assert.equal(scoped.denominator_filters.country, "Benin");
    assert.equal(scoped.denominator_filters.subject, undefined);
    const outlet = await call(client, "get_temporal_distribution", { newspaper: "La Nation", normalize_by: "scope" });
    assert.deepEqual(outlet.denominators, { all: { 1995: 1 } });
    const dated = await call(client, "get_temporal_distribution", { date_from: "2003", date_to: "2010", normalize_by: "scope" });
    assert.deepEqual(dated.denominators, { all: { 2003: 1, 2010: 1 } });
    const all = await call(client, "get_temporal_distribution", { normalize_by: "scope" });
    const searchable = await call(client, "get_temporal_distribution", { normalize_by: "searchable" });
    // The lunar month is a date bound and stays; an exact subject is a theme and
    // goes; an exact country is scope and stays.
    const lunar = await call(client, "get_temporal_distribution", {
      hijri_month: "11", keyword: "Ouagadougou", normalize_by: "scope",
    });
    assert.deepEqual([lunar.distribution, lunar.denominators], [{ 2003: 1 }, { all: { 2003: 1, 2010: 1 } }]);
    const exact = await call(client, "get_temporal_distribution", {
      exact: { subject: ["Pèlerinage"], country: ["Benin"] }, normalize_by: "scope",
    });
    assert.deepEqual([exact.distribution, exact.denominators], [{ 1995: 1 }, { all: { 1995: 1, 2001: 1 } }]);
    assert.equal(all.denominators.all[2019], 1);
    assert.equal(searchable.denominators.all[2019], undefined, "an article without text is not searchable");
    assert.equal(searchable.distribution[2019], undefined);
  });
});

test("the note on summed counts gives them, and only where they exceed the items", async () => {
  await withEditedFixtures({
    articles: (conn) => conn.run(`UPDATE edited SET spatial = split_part(spatial, '|', 1), author = split_part(author, '|', 1)`),
  }, async (client) => {
    const field = async (args) => await call(client, "get_field_distribution", args);
    const tags = await field({ field: "subject" });
    const counted = tags.values.reduce((sum, v) => sum + v.count, 0);
    assert.ok(counted > tags.items_with_value);
    assert.ok(tags.note.includes(`sum to ${counted}, over ${tags.items_with_value} items`), tags.note);
    // The first values only: the sum still covers all of them.
    assert.ok((await field({ field: "subject", top_n: 1 })).note.includes(`sum to ${counted}, over`));
    assert.doesNotMatch((await field({ field: "author" })).note ?? "", /sum to/);
    assert.doesNotMatch((await call(client, "get_place_distribution", {})).note, /sum to/);
  });
  await withEditedFixtures({
    articles: (conn) => conn.run(`UPDATE edited SET spatial = 'Cotonou|Parakou' WHERE "o:id" = '101'`),
  }, async (client) => {
    const places = await call(client, "get_place_distribution", {});
    const counted = [...places.places, ...(places.ungeocoded ?? [])].reduce((sum, p) => sum + p.count, 0);
    assert.ok(places.note.includes(`counts of all places sum to ${counted}, over ${places.items_with_place} items`), places.note);
  });
});

test("a probability cutoff keeps the assignments at the cutoff", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "min-prob", stderr: "ignore" });
    // Stored: 0.47, 0.39, 0.41, 0.32, 0.51, 0.28.
    assert.equal((await call(client, "get_topic_distribution", { min_prob: 0.41 })).classified, 3);
    assert.equal((await call(client, "search_articles", { exact: { min_prob: ["0.41"] } })).total_matches, 3);
    assert.equal((await call(client, "search_articles", { exact: { min_prob: ["0.42"] } })).total_matches, 2);
  });
});

test("scored_by keeps the articles a model scored, abstentions excluded", async () => {
  await withEditedFixtures({
    articles: (conn) => conn.run(`UPDATE edited SET gpt_5_6_luna_polarite = CASE "o:id" WHEN '101' THEN NULL WHEN '102' THEN ' ' ELSE 'Neutre' END`),
  }, async (client) => {
    const scored = async (...models) => ids(await call(client, "search_articles", { exact: { scored_by: models } }));
    assert.deepEqual(await scored("gpt-5-6-luna"), ["103", "104", "105", "106"]);
    assert.equal((await scored("claude-haiku-5-5")).length, 6);
    assert.deepEqual(await scored("gpt-5-6-luna", "claude-haiku-5-5"), ["103", "104", "105", "106"]);
  });
});

test("places take their coordinates from the place record, latitude first", async () => {
  await withEditedFixtures({
    articles: (conn) => conn.run(`UPDATE edited SET spatial = 'Cotonou|N’Djamena' WHERE "o:id" = '101'`),
    index: async (conn) => {
      if (!(await conn.runAndReadAll("DESCRIBE edited")).getRows().some(([name]) => name === "Coordonnées"))
        await conn.run(`ALTER TABLE edited ADD COLUMN "Coordonnées" VARCHAR`);
      await conn.run(`INSERT INTO edited ("o:id", "Titre", "Type", "Coordonnées") VALUES
        (501, 'Cotonou', 'Lieux', '6.36, 2.42'), (502, 'Ouagadougou', 'Sujets', '1, 1'),
        (503, 'N''Djamena', 'Lieux', '12.1, 15.0'), (504, 'Lomé', 'Lieux', '95, 1.2')`);
    },
  }, async (client) => {
    const map = await call(client, "get_place_distribution", {});
    assert.deepEqual(
      Object.fromEntries(map.places.map((p) => [p.place, [p.lat, p.lng]])),
      { Cotonou: [6.36, 2.42], "N’Djamena": [12.1, 15] },
    );
    // A subject of the same name and an impossible latitude place nothing.
    for (const place of ["Ouagadougou", "Lomé"]) assert.ok(map.ungeocoded.some((p) => p.place === place), place);
    const one = await call(client, "get_place_distribution", { top_n: 1 });
    assert.match(one.note, /Showing the 1 most tagged of 2 geocoded places/);
  });
});

test("a cap, an empty selection and withheld text are said, not left to be inferred", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "disclosure", stderr: "ignore" });
    for (const [tool, args] of [
      ["get_place_distribution", { top_n: 500 }],
      ["get_field_distribution", { field: "subject", top_n: 500 }],
      ["get_cooccurrence", { top_n: 500 }],
      ["get_topic_distribution", { over_time: true, top_n: 500 }],
      ["get_lexical_metrics", { group_by: "newspaper", top_n: 500 }],
    ]) assert.match((await call(client, tool, args)).note, /Requested top_n 500 exceeds the maximum \d+/, tool);
    assert.match((await call(client, "get_similar_items", { id: "articles:101", limit: 200 })).note, /^Requested limit 200 exceeds the maximum 50/);

    for (const [tool, args] of [
      ["get_field_distribution", { field: "country" }],
      ["get_temporal_distribution", {}],
      ["get_topic_distribution", {}],
      ["get_place_distribution", {}],
      ["get_cooccurrence", {}],
      ["get_lexical_metrics", {}],
      ["get_semantic_map", {}],
      ["get_sentiment_distribution", {}],
    ]) {
      const { note } = await call(client, tool, { ...args, subject: "Pelerinages" });
      assert.match(note, /No record matches all these filters.*Close stored subject values: Pèlerinage/, tool);
    }
    assert.deepEqual((await call(client, "search_by_sentiment", { subject: "Pelerinages" })).did_you_mean, { subject: ["Pèlerinage"] });

    const withheld = await call(client, "get_article", { article_id: 104, keyword: "islam" });
    assert.match(withheld.note, /No ocr_text for this item.*keyword was not looked for/);
    assert.equal((await call(client, "get_article", { article_id: 101 })).note, undefined);

    assert.match((await call(client, "search", { query: "hadj à" })).ranking, /^Not matched, being single characters: à\./);
    assert.match((await call(client, "search_references", { date_from: "2001-06" })).note, /by their year only/);
    assert.equal((await call(client, "search_references", { date_from: "2001" })).note, undefined);
  });
});

test("arguments that would be ignored are refused", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "refusals", stderr: "ignore" });
    assert.match((await refused(client, "search_index", { keyword: '""' })).error, /no search term/);
    assert.match((await refused(client, "explore_corpus", { mode: "items", comparison: { country: "Togo" } })).error, /mode=compare/);
    assert.match((await refused(client, "explore_corpus", { mode: "coverage", link: true })).error, /export modes/);
    const color = await refused(client, "get_semantic_map", { subset: "references", color_by: "newspaper" });
    assert.ok(color.valid_values.includes("country") && !color.valid_values.includes("newspaper"));
  });
});

test("a map coloured by subject gives each item one tag, not its whole tag list", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "map-subject", stderr: "ignore" });
    // Tags: Pèlerinage 2, Mosquée 2, Ramadan 2, Religion 1, Islam 1. The tie
    // between Mosquée and Ramadan on article 102 goes to the first by name.
    assert.deepEqual((await call(client, "get_semantic_map", { color_by: "subject" })).groups,
      { Mosquée: 2, Pèlerinage: 2, Islam: 1, Ramadan: 1 });
  });
});

test("min_score applies to every neighbour, at the score reported", async () => {
  const check = async (client, source) => {
    const { neighbours, neighbours_source } = await call(client, "get_similar_items", { id: "articles:101" });
    assert.equal(neighbours_source, source);
    const cutoff = neighbours[1].score;
    assert.ok(neighbours.at(-1).score < cutoff, "the fixture needs a neighbour below the cutoff");
    const kept = await call(client, "get_similar_items", { id: "articles:101", min_score: cutoff });
    assert.deepEqual(kept.neighbours.map((n) => n.id), neighbours.filter((n) => n.score >= cutoff).map((n) => n.id));
  };
  await withFixtureScope(async (scope) => {
    await check((await scope.connect({ name: "min-score", stderr: "ignore" })).client, "related_articles");
  });
  // Without a published list the neighbours are ranked live, by another query.
  await withEditedFixtures({ articles: (conn) => conn.run("UPDATE edited SET related_articles = NULL") },
    (client) => check(client, "live"));
});

test("weighted kappa leaves out Non applicable, which has no place on the scale", async () => {
  // Luna against Haiku: four pairs on the scale, two outside it.
  const pairs = { 101: ["Positif", "Positif"], 102: ["Neutre", "Positif"], 103: ["Négatif", "Négatif"],
    104: ["Neutre", "Neutre"], 105: ["Non applicable", "Non applicable"], 106: ["Non applicable", "Négatif"] };
  await withEditedFixtures({
    articles: async (conn) => {
      for (const [id, [luna, haiku]] of Object.entries(pairs))
        await conn.run(`UPDATE edited SET gpt_5_6_luna_polarite = '${luna}', claude_haiku_5_5_polarite = '${haiku}' WHERE "o:id" = '${id}'`);
    },
  }, async (client) => {
    const { agreement_matrix: m } = await call(client, "get_sentiment_distribution", {
      model: "all", compare_models: ["gpt-5-6-luna", "claude-haiku-5-5"],
    });
    assert.deepEqual([m.common_scored, m.agreements, m.weighted_n], [6, 4, 4]);
    // Observed: one pair one step apart. Expected, from the marginals
    // (Positif 1, Neutre 2, Négatif 1) x (2, 1, 1): 1*1 + 4*1 + 2*2 + 2*1 + 4*2 + 1*1 = 20.
    assert.equal(m.weighted_kappa, 1 - (4 * 1) / 20);
  });
});

test("an id is not declared absent while a category could not be loaded", async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-partial-cache-"));
  try {
    await fs.cp(new URL("./fixtures/", import.meta.url), cacheDir, { recursive: true });
    await fs.rm(path.join(cacheDir, "images"), { recursive: true });
    await withFixtureScope(async (scope) => {
      const { client } = await scope.connect({ name: "partial", cacheDir, stderr: "ignore" });
      const missing = await refused(client, "fetch", { id: "701" });
      assert.equal(missing.code, "unavailable");
      assert.match(missing.error, /images could not be/);
      assert.equal((await call(client, "fetch", { id: "101" })).id, "articles:101");
    });
    await withFixtureScope(async (scope) => {
      const { client } = await scope.connect({ name: "complete", stderr: "ignore" });
      assert.equal((await refused(client, "fetch", { id: "999999" })).code, "not_found");
    });
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

// The token gate's stress fixtures have too few distinct months and tags to
// reach these answers' worst case, which is set by the corpus, not by a limit.
// One outlet appears every month, as a daily does. Two series of 540 months are
// what the real press gives (1,073 cells in December 2026): with their
// denominators they leave no room for a third set, the percentages.
test("grouped answers stay under the response ceiling on a wide corpus", async () => {
  const { encode } = await import("gpt-tokenizer/encoding/o200k_base");
  const tokens = (r) => encode(r.content.map((c) => c.text ?? "").join("")).length;
  await withEditedFixtures({
    articles: (conn) => conn.run(`INSERT INTO edited ("o:id", title, newspaper, country, pub_date, subject, embedding_OCR)
      SELECT CAST(10000 + i AS VARCHAR), 'article',
             CASE WHEN i % 60 < 12 THEN 'Quotidien' ELSE 'Journal ' || (i % 60) END, 'Benin',
             (1961 + (i // 60) % 45) || '-' || lpad(CAST(1 + i % 12 AS VARCHAR), 2, '0') || '-01',
             'Thème commun|Sujet rare ' || i, [1, i::FLOAT / 5000, 0, 0]
      FROM range(5000) t(i)`),
  }, async (client) => {
    for (const normalize_by of [undefined, "scope"]) {
      const args = { granularity: "month", group_by: "newspaper", ...(normalize_by ? { normalize_by } : {}) };
      const result = await client.callTool({ name: "get_temporal_distribution", arguments: args });
      assert.ok(tokens(result) < 20_000, `${tokens(result)} tokens with normalize_by ${normalize_by}`);
      const p = payload(result);
      const sum = (groups) => Object.values(groups).flatMap(Object.values).reduce((a, b) => a + b, 0);
      assert.ok(p.distribution_by_group["(other groups)"], "the test corpus must be wide enough to fold");
      assert.ok(p.note.includes('"(other groups)"'), "the note must name the group as the answer does");
      assert.equal(sum(p.distribution_by_group), p.dated_count);
      assert.match(p.note, /table and CSV have them all/);
      assert.equal(p.share_percent, undefined);
      assert.equal(p.note.includes("without percentages"), Boolean(normalize_by));
      assert.doesNotMatch(result._meta["islam.zmo.de/viewData"].note, /To fit one answer/);
      const chart = result._meta["islam.zmo.de/viewData"].distribution_by_group;
      assert.equal(Object.keys(chart).length, 55);
      assert.equal(sum(chart), p.dated_count);
    }
    const map = await client.callTool({ name: "get_semantic_map", arguments: { color_by: "subject", limit: 2000 } });
    assert.ok(tokens(map) < 5_000, `${tokens(map)} tokens`);
  });
});
