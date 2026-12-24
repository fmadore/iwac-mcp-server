// The in-memory copy of the searchable text: built once, shared, given back
// when idle. That it answers what the files answer is checked end to end in
// test/findability.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";

const cache = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-folded-text-"));
await fs.mkdir(path.join(cache, "articles"));
const source = await DuckDBInstance.create(":memory:");
const conn = await source.connect();
const parquet = async (rows: string, ...file: string[]) => {
  const target = path.join(cache, ...file);
  await conn.run(`COPY (${rows}) TO '${target.replaceAll("\\", "/").replaceAll("'", "''")}' (FORMAT PARQUET)`);
  return target;
};
await parquet(`SELECT '101' AS "o:id", 'Le Hadj à La Mecque' AS title, 'Pèlerinage' AS subject, 'L''ÉTÉ' AS "OCR"`, "articles", "train-00000-of-00001.parquet");
// Two rows under one id: a copy that is read back by id cannot serve them.
await fs.mkdir(path.join(cache, "publications"));
await parquet(`SELECT '201' AS "o:id", 'Numéro ' || n AS title, 'Ramadan' AS "OCR" FROM range(2) t(n)`, "publications", "train-00000-of-00001.parquet");
/** The next revision of the articles, for a refresh to find on the Hub. */
const next = await fs.readFile(await parquet(`SELECT '102' AS "o:id", 'La Zakat' AS title, '' AS subject, '' AS "OCR"`, "next.parquet"));
conn.closeSync();
source.closeSync();
process.env.IWAC_CACHE_DIR = cache;
process.env.IWAC_OFFLINE = "true";
delete process.env.IWAC_TEXT_CACHE;

const { config } = await import("../src/config.js");
const { ensureView, pendingRefresh, query } = await import("../src/db.js");
const { foldedCopy, prepareFoldedText, releaseIdleCopies } = await import("../src/tools/shared/foldedText.js");
const { searchOrder } = await import("../src/tools/shared/relevance.js");
const tables = async () => (await query(`SELECT table_name FROM duckdb_tables() WHERE table_name LIKE '\\_\\_folded%' ESCAPE '\\'`)).length;

// The database keeps the file open on Windows, so the folder may have to stay.
after(() => fs.rm(cache, { recursive: true, force: true }).catch(() => {}));

test("one copy serves every caller, and an idle one is given back and built again", async () => {
  assert.equal(foldedCopy("articles"), undefined, "nothing is copied before a keyword asks for it");
  await Promise.all([prepareFoldedText("articles"), prepareFoldedText("articles"), prepareFoldedText("references")]);
  const table = foldedCopy("articles");
  assert.ok(table);
  assert.equal(await tables(), 1);
  assert.deepEqual(await query(`SELECT * FROM ${table}`), [
    { __id: "101", title: "le hadj a la mecque", subject: "pelerinage", OCR: "l'ete" },
  ]);

  await releaseIdleCopies(Date.now() + 14 * 60_000);
  assert.equal(foldedCopy("articles"), table, "a copy used a moment ago stays");
  await releaseIdleCopies(Date.now() + 15 * 60_000);
  assert.equal(foldedCopy("articles"), undefined);
  assert.equal(await tables(), 0);

  await prepareFoldedText("articles");
  assert.ok(foldedCopy("articles"));
  assert.notEqual(foldedCopy("articles"), table, "a table being dropped is never named again");
});

test("a copy that cannot be built leaves nothing behind, and is tried again later", async (t) => {
  const warnings = t.mock.method(console, "error", () => {});
  const before = await tables();
  await prepareFoldedText("publications");
  assert.equal(foldedCopy("publications"), undefined);
  assert.equal(await tables(), before, "the refused table is dropped");
  await prepareFoldedText("publications");
  assert.equal(warnings.mock.callCount(), 1, "not on every search");

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 15 * 60_000 });
  await prepareFoldedText("publications");
  assert.equal(warnings.mock.callCount(), 2);
  assert.equal(await tables(), before);
});

test("ranking reads the copy once, however many words are typed", async () => {
  const schema = await ensureView("articles");
  await prepareFoldedText("articles");
  const table = foldedCopy("articles");
  assert.ok(table);
  for (const terms of [["mecque"], "hadj été mecque imam prière jeûne aumône savoir foi".split(" ")]) {
    const order = searchOrder("articles", schema, undefined, { terms });
    // One subquery per word held the whole text in memory once per word.
    assert.equal(order.sql.split(table).length - 1, 1, order.sql);
    assert.equal(order.sql.split("?").length - 1, order.params.length);
    await query(`SELECT "o:id" FROM articles ${order.sql}`, order.params);
  }
});

test("after a dataset refresh the files answer until the new copy is ready, and the old one outlives its readers", async (t) => {
  await prepareFoldedText("articles");
  const old = foldedCopy("articles");
  assert.ok(old);

  const oid = createHash("sha256").update(next).digest("hex");
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown) =>
    String(input).includes("/api/datasets/")
      ? Response.json([{ type: "file", path: "articles/train-00000-of-00001.parquet", size: next.length, lfs: { oid } }])
      : new Response(new Uint8Array(next)),
  );
  const { offline, refreshIntervalMs } = config;
  Object.assign(config, { offline: false, refreshIntervalMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await ensureView("articles");
  await pendingRefresh("articles");
  Object.assign(config, { offline, refreshIntervalMs });

  // The module imported the timer by name, so the mocked one has to be passed on.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
  await prepareFoldedText("articles");
  assert.equal(foldedCopy("articles"), undefined, "no caller waits, and none reads the older rows");
  assert.equal((await query(`SELECT * FROM ${old}`)).length, 1, "a request already running can still read them");
  for (const until = Date.now() + 10_000; Date.now() < until && !foldedCopy("articles"); ) {
    t.mock.timers.tick(10_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const table = foldedCopy("articles");
  assert.ok(table);
  assert.deepEqual(await query(`SELECT __id, title FROM ${table}`), [{ __id: "102", title: "la zakat" }]);
  assert.equal(await tables(), 1, "the old table is gone");
});
