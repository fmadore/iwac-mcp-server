// Canonical item URLs and the item references an input accepts (IWAC-SEO 1.9.0).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  canonicalUrl,
  canonicalUrlSql,
  isIwacItemUrl,
  iwacIdentifier,
  parseItemRef,
} from "../src/tools/shared/urls.js";

const SITE = "https://islam.zmo.de/afrique_ouest/item/";

describe("canonicalUrl", () => {
  it("names a record by its IWAC identifier, without /s/", () => {
    assert.equal(canonicalUrl(76577, "iwac-article-0011738"), `${SITE}iwac-article-0011738`);
    assert.equal(canonicalUrl("269", " iwac-index-0000607 "), `${SITE}iwac-index-0000607`);
  });
  it("falls back to the o:id when the record has no IWAC identifier", () => {
    assert.equal(canonicalUrl(28576), `${SITE}28576`);
    assert.equal(canonicalUrl("701", ""), `${SITE}701`);
    assert.equal(canonicalUrl("246341", "Q12345"), `${SITE}246341`);
    assert.equal(canonicalUrl("1", "iwac-article-123"), `${SITE}1`); // not seven digits
    assert.equal(canonicalUrl("1", "iwac-collection-0000001"), `${SITE}1`); // an item set, not an item
    assert.equal(canonicalUrl("1", null), `${SITE}1`);
  });
  it("chooses the iwac- value among several, never the first", () => {
    assert.equal(iwacIdentifier("Q1374085|0000-0003-0959-2092|iwac-index-0000403"), "iwac-index-0000403");
    assert.equal(iwacIdentifier("Q1|Q2"), undefined);
  });
});

describe("canonicalUrlSql", () => {
  it("agrees with canonicalUrl on every derivation path", async () => {
    const db = await DuckDBInstance.create(":memory:");
    const conn = await db.connect();
    try {
      const rows: Array<[string, string | null]> = [
        ["101", "iwac-article-0000101"],
        ["106", ""],
        ["107", null],
        ["302", "Q58165679"],
        ["303", "Q58165680|iwac-reference-0000303"],
        ["304", " iwac-reference-0000304 "],
        ["305", "iwac-reference-00003"],
        ["306", "xiwac-article-0000001"],
      ];
      await conn.run(`CREATE TABLE t ("o:id" BIGINT, identifier VARCHAR)`);
      for (const [id, ident] of rows) {
        await conn.run(`INSERT INTO t VALUES (${id}, ${ident === null ? "NULL" : `'${ident}'`})`);
      }
      const read = async (schema: Set<string>) =>
        (await conn.runAndReadAll(`SELECT CAST("o:id" AS VARCHAR) AS id, ${canonicalUrlSql(schema)} AS url FROM t ORDER BY 1`))
          .getRowObjectsJS()
          .map((r) => [String(r.id), String(r.url)]);
      const withIdentifier = await read(new Set(["o:id", "identifier"]));
      assert.deepEqual(
        withIdentifier,
        rows.map(([id, ident]) => [id, canonicalUrl(id, ident)]),
      );
      // A revision without the column: the o:id form, never an error.
      const without = await read(new Set(["o:id"]));
      assert.deepEqual(without, rows.map(([id]) => [id, `${SITE}${id}`]));
    } finally {
      conn.closeSync();
    }
  });
});

describe("parseItemRef", () => {
  const article = { kind: "identifier", identifier: "iwac-article-0000123", subset: "articles" };
  it("reads an IWAC identifier, bare, namespaced or in a URL on either site", () => {
    for (const raw of [
      "iwac-article-0000123",
      " IWAC-Article-0000123 ",
      "articles:iwac-article-0000123",
      "https://islam.zmo.de/afrique_ouest/item/iwac-article-0000123",
      "https://islam.zmo.de/westafrica/item/iwac-article-0000123/",
      "https://islam.zmo.de/s/westafrica/item/iwac-article-0000123",
      "islam.zmo.de/afrique_ouest/item/iwac-article-0000123?x=1",
    ]) {
      assert.deepEqual(parseItemRef(raw), article, raw);
    }
  });
  it("maps every identifier kind to its subset", () => {
    for (const [kind, subset] of [
      ["article", "articles"],
      ["issue", "publications"],
      ["video", "audiovisual"],
      ["document", "documents"],
      ["image", "images"],
      ["reference", "references"],
      ["index", "index"],
    ]) {
      assert.deepEqual(parseItemRef(`iwac-${kind}-0000001`), { kind: "identifier", identifier: `iwac-${kind}-0000001`, subset });
    }
  });
  it("reads a numeric item URL, old or new, as an o:id with no subset", () => {
    for (const raw of [
      "https://islam.zmo.de/s/afrique_ouest/item/12345",
      "https://islam.zmo.de/s/westafrica/item/12345",
      "https://islam.zmo.de/afrique_ouest/item/12345",
      "http://www.islam.zmo.de/westafrica/item/12345#top",
      "12345",
    ]) {
      assert.deepEqual(parseItemRef(raw), { kind: "id", id: "12345" }, raw);
    }
  });
  it("keeps the namespaced search ids unchanged", () => {
    assert.deepEqual(parseItemRef("articles:28576"), { kind: "id", id: "28576", subset: "articles" });
    assert.deepEqual(parseItemRef("References:11045"), { kind: "id", id: "11045", subset: "references" });
    assert.deepEqual(parseItemRef("bogus:1"), { kind: "id", id: "1", category: "bogus" });
  });
  it("refuses anything that names no item", () => {
    for (const raw of [
      "",
      "garbage",
      "https://example.org/afrique_ouest/item/1",
      "https://islam.zmo.de/elsewhere/item/1",
      "https://islam.zmo.de/afrique_ouest/item-set/1",
      "https://islam.zmo.de/afrique_ouest/media/1",
      "https://islam.zmo.de/afrique_ouest/item/iwac-collection-0000001",
      "ftp://islam.zmo.de/afrique_ouest/item/1",
    ]) {
      assert.equal(parseItemRef(raw), null, raw);
    }
  });
  it("tells an item URL from any other text", () => {
    assert.equal(isIwacItemUrl("https://islam.zmo.de/s/afrique_ouest/item/1"), true);
    assert.equal(isIwacItemUrl("iwac-article-0000001"), false);
  });
});
