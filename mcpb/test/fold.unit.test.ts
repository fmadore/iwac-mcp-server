// The search (DuckDB) and the passage finder (JavaScript) must agree on what
// "the same text" means. When they drifted, a search returned an item and the
// excerpt tool then said the keyword was not in it.
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { foldKey, foldSql, foldText, keywordExcerpts, keywordTerms, substringMatch, termMatcher } from "../src/tools/_shared.js";
import { concordanceContexts } from "../src/tools/research/concordance.js";

let db: DuckDBConnection;
before(async () => {
  db = await (await DuckDBInstance.create()).connect();
});
after(() => db.closeSync());

async function scalar(sql: string, params: string[]): Promise<unknown> {
  return (await db.runAndReadAll(sql, params)).getRows()[0]?.[0];
}
const contains = (text: string, term: string) => {
  const { sql, param } = substringMatch(term);
  // Placeholders bind in text order, so the predicate's own comes second.
  return scalar(`SELECT ${sql("t")} FROM (SELECT ?::VARCHAR AS t)`, [param, text]);
};
const jsContains = (text: string, term: string) => {
  const folded = foldText(text);
  return termMatcher(term, folded)?.test(folded) ?? false;
};

describe("one fold for SQL and JavaScript", () => {
  const same: [stored: string, typed: string][] = [
    ["L’État islamique au Sahel", "l'État islamique"],
    ["L'État islamique au Sahel", "l’etat islamique"],
    ["la Côte dʼIvoire", "Cote d'Ivoire"],
    ["le parti Baʿth", "Ba'th"],
    ["au cœur du débat", "coeur"],
    ["au coeur du débat", "cœur"],
    ["Pèlerinage à la MECQUE", "pelerinage a la mecque"],
    ["Muḥammad al-Ṣūfī", "muhammad al-sufi"],
    ["أحمد", "احمد"],
    ["حُسَيْن", "حسين"],
    ["une hausse de 100% (sic)", "100% (sic)"],
    ["le fichier al_islam", "al_islam"],
  ];
  const different: [stored: string, typed: string][] = [
    ["l imam de la ville", "l'imam"],
    ["la limam", "l'imam"],
    ["une hausse de 1000", "100%"],
    ["alXislam", "al_islam"],
    ["le peuple noyé", "noeye"],
    ["l'imamat", "l'imam."],
  ];
  for (const [stored, typed] of same) {
    it(`finds « ${typed} » in « ${stored} »`, async () => {
      assert.equal(await contains(stored, typed), true, "DuckDB");
      assert.equal(jsContains(stored, typed), true, "JavaScript");
      assert.equal(keywordExcerpts(stored, `"${typed}"`).match_count, 1, "excerpts");
      assert.equal(concordanceContexts(stored, [typed], "OCR").match_count, 1, "concordance");
    });
  }
  for (const [stored, typed] of different) {
    it(`does not find « ${typed} » in « ${stored} »`, async () => {
      assert.equal(await contains(stored, typed), false, "DuckDB");
      assert.equal(jsContains(stored, typed), false, "JavaScript");
    });
  }

  it("computes the same comparison key for every letter of the collection's scripts", async () => {
    const chars: string[] = [];
    for (const [from, to] of [[0x20, 0x24f], [0x250, 0x2af], [0x370, 0x4ff], [0x600, 0x6ff], [0x1e00, 0x1fff], [0x2010, 0x203a]] as const) {
      for (let c = from; c <= to; c++) if (!/[\p{Cn}\p{Z}]/u.test(String.fromCodePoint(c))) chars.push(String.fromCodePoint(c));
    }
    const values = chars.map((c) => `('${c.replace("'", "''")}')`).join(", ");
    const rows = (await db.runAndReadAll(`SELECT c, ${foldSql("c")} FROM (VALUES ${values}) v(c)`)).getRows();
    const differ = rows
      .filter(([c, key]) => foldKey(String(c)) !== key)
      .map(([c, key]) => `U+${String(c).codePointAt(0)?.toString(16)}: ${foldKey(String(c))} ≠ ${key}`);
    assert.deepEqual(differ, []);
  });
});

describe("keywordTerms quotation marks", () => {
  it("reads typographic quotes as phrase delimiters", () => {
    assert.deepEqual(keywordTerms("“code de la famille” divorce"), ["code de la famille", "divorce"]);
    assert.deepEqual(keywordTerms("« code de la famille »"), ["code de la famille"]);
    assert.deepEqual(keywordTerms("« »"), []);
  });
  it("drops a quotation mark without its pair", () => {
    assert.deepEqual(keywordTerms('"islam politique'), ["islam", "politique"]);
    assert.deepEqual(keywordTerms('"'), []);
  });
  it("leaves literal mode as typed", () => {
    assert.deepEqual(keywordTerms("« oui »", "literal"), ["« oui »"]);
  });
});

describe("keywordExcerpts follows the search rule", () => {
  const filler = "x ".repeat(600);
  it("finds a quoted phrase without its quotes", () => {
    assert.equal(keywordExcerpts("Le code de la famille.", '"code de la famille"').match_count, 1);
    assert.equal(keywordExcerpts("Le code de la famille.", "“code de la famille”").match_count, 1);
  });
  it("prefers the phrase that unquoted words form", () => {
    const r = keywordExcerpts(`Le code de la famille. ${filler} de la de la`, "code de la famille");
    assert.equal(r.match_count, 1);
    assert.equal(r.matches_by_term, undefined);
  });
  it("falls back to each word, giving a rare one its excerpt", () => {
    const text = `${`la ville ${filler}`.repeat(6)} Mecque ${filler}`;
    const r = keywordExcerpts(text, "Mecque ville", { contextChars: 200, maxExcerpts: 3 });
    assert.deepEqual(r.matches_by_term, { Mecque: 1, ville: 6 });
    assert.equal(r.excerpts_returned, 3);
    assert.ok(r.excerpts.some((e) => e.includes("Mecque")));
    assert.equal(r.truncated, true);
  });
  it("is not truncated when the excerpts show every match", () => {
    assert.equal(keywordExcerpts("Mecque et ville", "ville Mecque").truncated, undefined);
  });
});
