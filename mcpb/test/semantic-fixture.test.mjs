// The semantic tools end to end, offline: a contract for the fixtures' own
// 4-dimensional vectors and a provider that answers a fixed vector per query.
// The real encoder is checked by test/embedding-parity.test.ts and the live suite.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { withFixtureScope } from "./_fixture-client.mjs";

const VECTORS = { "query: hadj": [1, 0, 0, 0], "query: ramadan": [0, 1, 0, 0] };
const REVISION = "1".repeat(40);
const payload = (r) => r.structuredContent ?? JSON.parse(r.content[0].text);

async function withSemanticServer(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-semantic-fixture-"));
  const asked = [];
  const provider = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const [text] = [JSON.parse(body).input].flat();
      asked.push(text);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ embedding: VECTORS[text] ?? [0, 0, 0, 1] }] }));
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    await fs.cp(new URL("./fixtures/", import.meta.url), directory, { recursive: true });
    // The image and publication fixtures carry no vectors of their own.
    const db = await DuckDBInstance.create(":memory:");
    const conn = await db.connect();
    for (const [subset, column] of [["images", "embedding_image"], ["publications", "embedding_tableOfContents"]]) {
      const file = path.join(directory, subset, "train-00000-of-00001.parquet").replaceAll("\\", "/").replaceAll("'", "''");
      await conn.run(`CREATE TABLE ${subset} AS SELECT * FROM read_parquet('${file}')`);
      const columns = (await conn.runAndReadAll(`DESCRIBE ${subset}`)).getRowsJS().map(([name]) => name);
      if (!columns.includes(column)) await conn.run(`ALTER TABLE ${subset} ADD COLUMN "${column}" FLOAT[]`);
      // Ranked by row: the first is nearest to "hadj", the last to "ramadan".
      await conn.run(`UPDATE ${subset} SET "${column}" = [1.0 / (1 + r), r / 10.0, 0, 0]
        FROM (SELECT "o:id" AS id, row_number() OVER (ORDER BY "o:id") AS r FROM ${subset}) ranked WHERE id = "o:id"`);
      await conn.run(`COPY ${subset} TO '${file}' (FORMAT PARQUET)`);
    }
    conn.closeSync();
    db.closeSync();
    const contract = path.join(directory, "contract.json");
    await fs.writeFile(contract, JSON.stringify({
      model: "test-model", revision: "test-v1", dimension: 4, normalization: "unit-l2",
      dataset_revision: REVISION, query_prefix: "query: ",
      fields: { articles: "embedding_OCR", images: "embedding_image", publications: "embedding_tableOfContents" },
    }));
    await withFixtureScope(async (scope) => {
      const { client } = await scope.connect({
        name: "semantic", cacheDir: directory, stderr: "ignore",
        env: {
          IWAC_SEMANTIC_SEARCH_ENABLED: "true", IWAC_EMBEDDING_PROVIDER: "local", IWAC_EMBEDDING_MODEL: "test-model",
          IWAC_EMBEDDING_DIMENSIONALITY: "4", IWAC_EMBEDDING_CONTRACT_FILE: contract, IWAC_DATASET_REVISION: REVISION,
          IWAC_LOCAL_EMBEDDING_URL: `http://127.0.0.1:${provider.address().port}/v1/embeddings`,
        },
      });
      await run(client, asked);
    });
  } finally {
    await new Promise((resolve) => provider.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test("semantic search ranks by similarity, and only among the records its filters allow", async () => {
  await withSemanticServer(async (client, asked) => {
    const search = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result.content));
      return payload(result);
    };
    const ids = (p) => p.results.map((r) => String(r.id));

    // Cosine to [1,0,0,0]: 101 0.99, 105 0.98; Benin holds only 101 and 106.
    const all = await search("semantic_search_articles", { query: "hadj", limit: 2 });
    assert.deepEqual(ids(all), ["101", "105"]);
    assert.ok(Math.abs(all.results[0].similarity_score - 0.9 / Math.hypot(0.9, 0.1, 0.05, 0.02)) < 1e-4);
    assert.equal(all.candidate_count, undefined);
    assert.equal(all.sentiment_model, "claude-haiku-5-5");
    assert.ok(all.results.every((r) => r.description_ai === undefined));
    // With their abstracts, fewer rows fit an answer, and it says so.
    const read = await search("semantic_search_articles", { query: "hadj", with_description: true, limit: 50 });
    assert.ok(read.results.find((r) => String(r.id) === "101").description_ai);
    assert.deepEqual([read.limit, read.requested_limit], [25, 50]);
    assert.match(read.limit_warning, /with_description/);
    const benin = await search("semantic_search_articles", { query: "hadj", country: "Benin" });
    assert.deepEqual([ids(benin), benin.candidate_count], [["101", "106"], 2]);
    const dated = await search("semantic_search_articles", { query: "ramadan", date_from: "2010-11-01", date_to: "2010-11-01" });
    assert.deepEqual(ids(dated), ["103"]);
    const none = await search("semantic_search_articles", { query: "hadj", country: "Benin", newspaper: "Sidwaya" });
    assert.deepEqual([ids(none), none.candidate_count], [[], 0]);

    for (const tool of ["semantic_search_images", "semantic_search_publications"]) {
      const near = ids(await search(tool, { query: "hadj" }));
      const far = ids(await search(tool, { query: "ramadan" }));
      assert.ok(near.length > 1, tool);
      assert.deepEqual(far, [...near].reverse(), tool);
    }
    assert.deepEqual([...new Set(asked)], ["query: hadj", "query: ramadan"], "queries carry the corpus prefix");
  });
});

test("the dataset resource reports each subset's live columns", async () => {
  await withFixtureScope(async (scope) => {
    const { client } = await scope.connect({ name: "datasets", stderr: "ignore" });
    const read = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text);
    const articles = JSON.stringify(await read("iwac://datasets/articles"));
    for (const column of ["newspaper", "hijri_month"]) assert.ok(articles.includes(column), column);
    await assert.rejects(client.readResource({ uri: "iwac://datasets/nope" }));
  });
});
