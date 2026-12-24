import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { DuckDBInstance } from "@duckdb/node-api";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFreshBuild, hermeticEnv } from "./_harness.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Run a test with offline clients that are closed even when an assertion throws. */
export async function withFixtureScope(run) {
  assertFreshBuild();
  const sessions = new Set();
  const scope = {
    async connect({ name, cacheDir = "fixtures", clientOptions, stderr = "inherit", env = {} }) {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(root, "server", "index.js")],
        stderr,
        env: {
          ...hermeticEnv(),
          IWAC_CACHE_DIR: path.isAbsolute(cacheDir) ? cacheDir : path.join(root, "test", cacheDir),
          IWAC_OFFLINE: "1",
          IWAC_SEMANTIC_SEARCH_ENABLED: "false",
          ...env,
        },
      });
      const client = new Client({ name, version: "0.0.0" }, clientOptions);
      let closing;
      const session = {
        client,
        close() {
          closing ??= (async () => {
            try {
              await client.close();
            } finally {
              await transport.close();
              sessions.delete(session);
            }
          })();
          return closing;
        },
      };
      sessions.add(session);
      // Register before connecting: failed handshakes also need cleanup.
      await client.connect(transport);
      return session;
    },
  };
  let value;
  const errors = [];
  try {
    value = await run(scope);
  } catch (err) {
    errors.push(err);
  } finally {
    const results = await Promise.allSettled([...sessions].reverse().map((session) => session.close()));
    errors.push(...results.filter((r) => r.status === "rejected").map((r) => r.reason));
  }
  // Preserve the test failure, including when cleanup also failed.
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Fixture test or cleanup failed");
  return value;
}

/**
 * Run a test against a private copy of the fixtures with some subsets edited.
 * `edits` maps a subset to a function that changes its table, always named
 * `edited`; `run` gets a connected client and, for each edited subset in turn,
 * the connection holding its table. A subset whose edit is null is removed.
 */
export async function withEditedFixtures(edits, run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-edited-fixtures-"));
  const open = [];
  try {
    await fs.cp(new URL("./fixtures/", import.meta.url), directory, { recursive: true });
    for (const [subset, edit] of Object.entries(edits)) {
      if (!edit) {
        await fs.rm(path.join(directory, subset), { recursive: true });
        continue;
      }
      const db = await DuckDBInstance.create(":memory:");
      const conn = await db.connect();
      open.push({ db, conn });
      const file = path.join(directory, subset, "train-00000-of-00001.parquet");
      const escaped = file.replaceAll("\\", "/").replaceAll("'", "''");
      await conn.run(`CREATE TABLE edited AS SELECT * FROM read_parquet('${escaped}')`);
      await edit(conn);
      await fs.rm(file);
      await conn.run(`COPY edited TO '${escaped}' (FORMAT PARQUET)`);
    }
    await withFixtureScope(async (scope) => {
      const { client } = await scope.connect({ name: "edited-fixtures", cacheDir: directory, stderr: "ignore" });
      await run(client, ...open.map(({ conn }) => conn));
    });
  } finally {
    for (const { db, conn } of open) {
      conn.closeSync();
      db.closeSync();
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export const withEditedSubset = (subset, edit, run) => withEditedFixtures({ [subset]: edit }, run);
