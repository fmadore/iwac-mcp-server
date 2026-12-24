import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { config, datasetCacheDir, PRIVATE_DATASET_REPO } from "../src/config.js";
import { withRequest } from "../src/request.js";
import { allowDirectoriesForTests, ensureView, pendingRefresh, query, viewGeneration, viewName } from "../src/db.js";
import { downloadName, ensureSubset, isDatasetAccessError, transferLimits } from "../src/hf.js";
import { CACHE_MANIFEST_FILE, parseCacheManifest, remoteIdentity } from "../src/hfCache.js";
import { at } from "./_must.js";

// These tests write parquet under several mkdtemp() dirs and repoint
// config.cacheDir after the shared DuckDB instance exists, which its locked
// sandbox cannot follow; open the temp dir to it, as only a test may.
allowDirectoriesForTests([os.tmpdir()]);

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function parquetIn(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).filter((name) => name.endsWith(".parquet")).sort();
}

describe("Hugging Face cache freshness", () => {
  it("prefers immutable content identities and rejects unrelated sidecars", () => {
    assert.equal(
      remoteIdentity({
        type: "file",
        path: "articles/train.parquet",
        oid: "GIT",
        xetHash: "XET",
        lfs: { oid: "A".repeat(64) },
      }),
      `lfs:${"a".repeat(64)}`,
    );
    assert.equal(remoteIdentity({ type: "file", path: "train.parquet", oid: "ABC" }), "git:abc");
    assert.equal(parseCacheManifest({}, "repo", "main"), undefined);
    assert.equal(
      parseCacheManifest(
        {
          schemaVersion: 1,
          datasetRepo: "another/repo",
          datasetRevision: "main",
          files: {},
        },
        "repo",
        "main",
      ),
      undefined,
    );
  });

  it("refreshes a same-sized republish and hashes a legacy cache only once", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-hf-cache-"));
    const subsetDir = path.join(cacheDir, "articles");
    const fileName = "train-00000-of-00001.parquet";
    const localFile = path.join(subsetDir, fileName);
    await fs.mkdir(subsetDir, { recursive: true });
    await fs.writeFile(localFile, "alpha");

    const original = {
      cacheDir: config.cacheDir,
      datasetRepo: config.datasetRepo,
      datasetRevision: config.datasetRevision,
      offline: config.offline,
      fetch: globalThis.fetch,
      consoleError: console.error,
    };
    let payload = "bravo";
    let downloads = 0;

    config.cacheDir = cacheDir;
    config.datasetRepo = "example/iwac";
    config.datasetRevision = "main";
    config.offline = false;
    console.error = () => {};
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.includes("/api/datasets/")) {
        return Response.json([
          {
            type: "file",
            path: `articles/${fileName}`,
            size: Buffer.byteLength(payload),
            oid: `git-${sha256(payload)}`,
            lfs: { oid: sha256(payload), size: Buffer.byteLength(payload) },
          },
        ]);
      }
      if (url.includes("/resolve/")) {
        downloads += 1;
        return new Response(payload, { status: 200 });
      }
      throw new Error(`Unexpected test URL: ${url}`);
    }) as typeof fetch;

    try {
      // The legacy file has the same length as the Hub file. Its SHA differs,
      // so size alone must not suppress the initial refresh.
      let { files, downloaded } = await ensureSubset("articles");
      assert.equal(await fs.readFile(at(files, 0), "utf8"), "bravo");
      assert.equal(downloads, 1);
      assert.equal(downloaded, true);
      // The new revision lands beside the stale copy, never on top of it (a
      // live view or another process may still be reading that). Both stay immutable.
      assert.notEqual(at(files, 0), localFile);
      assert.equal(await fs.readFile(localFile, "utf8"), "alpha");
      assert.deepEqual(await parquetIn(subsetDir), [path.basename(at(files, 0)), path.basename(localFile)].sort());

      // A republish with another five-byte payload changes the LFS identity,
      // and with it the local name.
      payload = "cider";
      const previous = at(files, 0);
      ({ files } = await ensureSubset("articles"));
      assert.equal(await fs.readFile(at(files, 0), "utf8"), "cider");
      assert.notEqual(at(files, 0), previous);
      assert.equal(downloads, 2);

      // Matching sidecar identity avoids both hashing and downloading.
      ({ downloaded } = await ensureSubset("articles"));
      assert.equal(downloads, 2);
      assert.equal(downloaded, false);

      // Losing the sidecar remains cheap: the matching LFS digest proves that
      // this copy is current, then a fresh sidecar is written.
      await fs.rm(path.join(subsetDir, CACHE_MANIFEST_FILE));
      await ensureSubset("articles");
      assert.equal(downloads, 2);
      const manifest = JSON.parse(await fs.readFile(path.join(subsetDir, CACHE_MANIFEST_FILE), "utf8")) as {
        files: Record<string, { identity?: string }>;
      };
      assert.equal(manifest.files[path.basename(at(files, 0))]?.identity, `lfs:${sha256("cider")}`);

      // A damaged current manifest recovers only its complete backup, never a
      // glob that combines old and new content-named shards.
      config.offline = true;
      await fs.writeFile(path.join(subsetDir, CACHE_MANIFEST_FILE), "broken json");
      const recovered = await ensureSubset("articles");
      assert.equal(recovered.files.length, 1);
      await fs.rm(path.join(subsetDir, `${CACHE_MANIFEST_FILE}.backup`));
      await assert.rejects(ensureSubset("articles"), /refusing to combine/);
      config.offline = false;

      // A cache from before content-named downloads keeps its Hub file name:
      // once its digest verifies, upgrading must not download ~250 MB again.
      await fs.rm(subsetDir, { recursive: true });
      await fs.mkdir(subsetDir, { recursive: true });
      await fs.writeFile(localFile, "cider");
      ({ files, downloaded } = await ensureSubset("articles"));
      assert.deepEqual(files, [localFile]);
      assert.equal(downloaded, false);
      assert.equal(downloads, 2);
    } finally {
      config.cacheDir = original.cacheDir;
      config.datasetRepo = original.datasetRepo;
      config.datasetRevision = original.datasetRevision;
      config.offline = original.offline;
      globalThis.fetch = original.fetch;
      console.error = original.consoleError;
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("an offline cache", () => {
  it("is only read: a subset that is not there leaves no folder behind", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-offline-"));
    const original = { ...config };
    try {
      Object.assign(config, { cacheDir: path.join(cacheDir, "private-full"), offline: true });
      await assert.rejects(ensureSubset("articles"), /IWAC_OFFLINE is set but there are no cached parquet files for articles/);
      assert.deepEqual(await fs.readdir(cacheDir), []);
    } finally {
      Object.assign(config, original);
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("private dataset access", () => {
  it("isolates caches and authenticates both requests without public token use", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-private-"));
    const original = { ...config };
    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; auth: string | null }> = [];
    try {
      assert.notEqual(datasetCacheDir(base, false), datasetCacheDir(base, true));
      config.privateDataset = true;
      config.datasetRepo = PRIVATE_DATASET_REPO;
      config.cacheDir = datasetCacheDir(base, true);
      config.offline = false;
      config.hfToken = "hf_test_only";
      globalThis.fetch = (async (input, init) => {
        requests.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization") });
        return String(input).includes("/api/datasets/")
          ? Response.json([{ type: "file", path: "articles/train.parquet", size: 7 }])
          : new Response("private");
      }) as typeof fetch;
      const { files } = await ensureSubset("articles");
      // No content identity in this listing, so the Hub name is kept.
      assert.equal(path.basename(at(files, 0)), "train.parquet");
      assert.equal(await fs.readFile(at(files, 0), "utf8"), "private");
      assert.equal(requests.length, 2);
      assert.ok(requests.every((r) => r.auth === "Bearer hf_test_only" && r.url.includes(PRIVATE_DATASET_REPO)));
      // Even with cached text, invalid/missing credentials must fail online.
      config.hfToken = undefined;
      // Tools tell this apart from an outage, so it must stay recognisable.
      await assert.rejects(
        ensureSubset("articles"),
        (err: unknown) => isDatasetAccessError(err) && /requires IWAC_HF_TOKEN/.test(err.message),
      );
      config.hfToken = "hf_test_only";
      for (const status of [401, 403, 404]) {
        globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch;
        await assert.rejects(ensureSubset("articles"), new RegExp(`HTTP ${status}`));
      }
      config.offline = true;
      assert.deepEqual((await ensureSubset("articles")).files, files);
      config.privateDataset = false;
      config.cacheDir = datasetCacheDir(base, false);
      await assert.rejects(ensureSubset("articles"), /no cached parquet/);
      config.offline = false;
      globalThis.fetch = (async (_input, init) => {
        assert.equal(new Headers(init?.headers).get("Authorization"), null);
        return Response.json([]);
      }) as typeof fetch;
      await assert.rejects(ensureSubset("articles"), /No parquet files/);
    } finally {
      Object.assign(config, original);
      globalThis.fetch = originalFetch;
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});

describe("download verification", () => {
  it("rejects bytes that do not match the Hub listing and keeps nothing of them", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-verify-"));
    const original = { ...config };
    const originalFetch = globalThis.fetch;
    const originalError = console.error;
    const listed = "genuine";
    let served = "tamper!"; // same length, different content
    try {
      Object.assign(config, {
        cacheDir,
        datasetRepo: "example/iwac",
        datasetRevision: "main",
        offline: false,
        privateDataset: false,
      });
      console.error = () => {};
      globalThis.fetch = (async (input) =>
        String(input).includes("/api/datasets/")
          ? Response.json([
              { type: "file", path: "documents/train.parquet", size: listed.length, lfs: { oid: sha256(listed) } },
            ])
          : new Response(served)) as typeof fetch;
      const dir = path.join(cacheDir, "documents");

      await assert.rejects(ensureSubset("documents"), /does not match its SHA-256/);
      assert.deepEqual(await fs.readdir(dir), [], "no parquet, partial or manifest may survive");

      served = "short";
      await assert.rejects(ensureSubset("documents"), /is 5 bytes, but the Hub lists 7/);
      assert.deepEqual(await fs.readdir(dir), []);

      served = listed;
      const { files } = await ensureSubset("documents");
      assert.equal(await fs.readFile(at(files, 0), "utf8"), listed);
    } finally {
      Object.assign(config, original);
      globalThis.fetch = originalFetch;
      console.error = originalError;
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("interrupted downloads", () => {
  const LISTED = "0123456789abcdef";
  /** A body that sends `text`, then ends, breaks, or says nothing more. */
  const body = (text: string, then: "end" | "break" | "silence") =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (text) controller.enqueue(new TextEncoder().encode(text));
        if (then === "end") controller.close();
        // Later, so the bytes already sent are read first.
        if (then === "break") setTimeout(() => controller.error(new Error("connection reset")), 20);
      },
    });

  async function scenario(
    respond: (range: string | null, n: number) => Response,
    run: (dir: string, requests: (string | null)[]) => Promise<void>,
  ): Promise<void> {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-resume-"));
    const original = { ...config };
    const limits = { ...transferLimits };
    const originalFetch = globalThis.fetch;
    const originalError = console.error;
    const requests: (string | null)[] = [];
    try {
      Object.assign(config, { cacheDir, datasetRepo: "example/iwac", datasetRevision: "main", offline: false, privateDataset: false });
      Object.assign(transferLimits, { stallMs: 150, retryDelayMs: 1 });
      console.error = () => {};
      globalThis.fetch = (async (input, init) => {
        if (String(input).includes("/api/datasets/")) {
          return Response.json([
            { type: "file", path: "documents/train.parquet", size: LISTED.length, lfs: { oid: sha256(LISTED) } },
          ]);
        }
        const range = new Headers(init?.headers).get("range");
        requests.push(range);
        return respond(range, requests.length);
      }) as typeof fetch;
      await run(path.join(cacheDir, "documents"), requests);
    } finally {
      Object.assign(config, original);
      Object.assign(transferLimits, limits);
      globalThis.fetch = originalFetch;
      console.error = originalError;
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  }
  const partial = (from: number, then: "end" | "break" | "silence", to = LISTED.length) =>
    new Response(body(LISTED.slice(from, to), then), {
      status: 206,
      headers: { "content-range": `bytes ${from}-${LISTED.length - 1}/${LISTED.length}` },
    });

  it("resumes at the first missing byte after a break and after a silence", async () => {
    await scenario(
      (range, n) => {
        if (n === 1) return new Response(body(LISTED.slice(0, 6), "break"));
        if (n === 2) return partial(6, "silence", 10);
        return partial(Number(range?.match(/\d+/)?.[0]), "end");
      },
      async (_dir, requests) => {
        const { files } = await ensureSubset("documents");
        assert.equal(await fs.readFile(at(files, 0), "utf8"), LISTED);
        assert.deepEqual(requests, [null, "bytes=6-", "bytes=10-"]);
      },
    );
  });

  it("starts the file over when the range is ignored", async () => {
    await scenario(
      (_range, n) => new Response(body(n === 1 ? LISTED.slice(0, 6) : LISTED, n === 1 ? "break" : "end")),
      async () => {
        const { files } = await ensureSubset("documents");
        assert.equal(await fs.readFile(at(files, 0), "utf8"), LISTED);
      },
    );
  });

  it("starts the file over when a partial answer begins elsewhere", async () => {
    await scenario(
      (_range, n) => (n === 1 ? new Response(body(LISTED.slice(0, 6), "break")) : partial(0, "end")),
      async (_dir, requests) => {
        const { files } = await ensureSubset("documents");
        assert.equal(await fs.readFile(at(files, 0), "utf8"), LISTED);
        assert.deepEqual(requests, [null, "bytes=6-"]);
      },
    );
  });

  it("gives up when nothing more arrives, and leaves no partial file", async () => {
    await scenario(
      (range) => (range ? partial(6, "break", 6) : new Response(body(LISTED.slice(0, 6), "break"))),
      async (dir, requests) => {
        await assert.rejects(ensureSubset("documents"), /connection reset/);
        assert.equal(requests.length, 1 + transferLimits.fruitlessFailures);
        assert.deepEqual(await fs.readdir(dir), []);
      },
    );
  });

  it("serves the complete cached copy when a newer revision cannot be downloaded", async () => {
    const failures: [string, () => Response][] = [
      ["refused", () => new Response(null, { status: 503 })],
      ["corrupt", () => new Response(LISTED.toUpperCase())],
      ["silent", () => new Response(body("", "silence"))],
    ];
    for (const [name, respond] of failures) {
      await scenario(respond, async (dir) => {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "train.parquet"), "earlier revision");
        const { files, downloaded, provenance } = await ensureSubset("documents");
        assert.deepEqual(files, [path.join(dir, "train.parquet")], name);
        assert.equal(downloaded, false);
        assert.equal(provenance.freshness, "cached; refresh failed");
        assert.deepEqual(await fs.readdir(dir), ["train.parquet"], "no partial file, manifest or lock");
      });
    }
  });

  it("still reports a refused private dataset instead of serving the cache", async () => {
    await scenario(() => new Response(null, { status: 403 }), async (dir) => {
      Object.assign(config, { privateDataset: true, hfToken: "test-token" });
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "train.parquet"), "earlier revision");
      await assert.rejects(ensureSubset("documents"), (err: unknown) => isDatasetAccessError(err));
    });
  });
});

describe("content-named downloads", () => {
  it("names a download after its content identity, and only then", () => {
    const entry = {
      type: "file" as const,
      path: "articles/train-00000-of-00001.parquet",
      lfs: { oid: "a".repeat(64) },
    };
    const name = downloadName(entry);
    assert.match(name, /^train-00000-of-00001\.[0-9a-f]{12}\.parquet$/);
    assert.equal(downloadName(entry), name);
    assert.notEqual(downloadName({ ...entry, lfs: { oid: "b".repeat(64) } }), name);
    // Nothing tells revisions apart without an identity, so keep the Hub name.
    assert.equal(downloadName({ type: "file", path: "articles/train.parquet" }), "train.parquet");
  });
});

describe("background dataset refresh", () => {
  it("serves the loaded view, then swaps while retaining immutable generations", async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "iwac-refresh-"));
    const original = { ...config };
    const originalFetch = globalThis.fetch;
    const originalError = console.error;
    const versions: Buffer[] = [];
    for (const [i, sql] of [
      `SELECT 1 AS "o:id", 'first' AS title`,
      `SELECT * FROM (VALUES (1, 'first', 'x'), (2, 'second', 'y')) t("o:id", title, added)`,
    ].entries()) {
      const file = path.join(cacheDir, `v${i}.parquet`);
      await query(`COPY (${sql}) TO '${file.replaceAll("\\", "/")}' (FORMAT parquet)`);
      versions.push(await fs.readFile(file));
      await fs.rm(file);
    }
    let payload: Buffer = at(versions, 0);
    let hubDown = false;
    try {
      Object.assign(config, {
        cacheDir,
        datasetRepo: "example/iwac",
        datasetRevision: "main",
        offline: false,
        privateDataset: false,
        // Pin the old request without starting an unrelated refresh. Enable
        // refresh only after publishing v2 below; otherwise a slow CI worker
        // can still be checking v1 when pendingRefresh is awaited for v2.
        refreshIntervalMs: 0,
      });
      console.error = () => {};
      globalThis.fetch = (async (input) => {
        const url = String(input);
        if (hubDown) throw new Error("network down");
        if (url.includes("/api/datasets/")) {
          return Response.json([
            { type: "file", path: "images/train.parquet", size: payload.length, lfs: { oid: sha256(payload) } },
          ]);
        }
        return new Response(new Uint8Array(payload));
      }) as typeof fetch;

      const count = async () => Number(at(await query("SELECT count(*) AS n FROM images"), 0).n);
      const first = await ensureView("images");
      assert.equal(first.has("added"), false);
      assert.equal(await count(), 1);
      assert.equal(viewGeneration("images"), 1);

      let resume: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let pinned: () => void = () => {};
      const ready = new Promise<void>((resolve) => {
        pinned = resolve;
      });
      const oldRequest = withRequest(undefined, async () => {
        await ensureView("images");
        const firstCount = Number(at(await query(`SELECT count(*) AS n FROM ${viewName("images")}`), 0).n);
        pinned();
        await gate;
        assert.equal(
          Number(at(await query(`SELECT count(*) AS n FROM ${viewName("images")}`), 0).n),
          firstCount,
          "one request retains one immutable snapshot across refresh",
        );
        assert.equal(viewGeneration("images"), 1);
      });
      await ready;

      // A newer revision is published. The call that notices is answered from
      // the loaded view at once; the swap happens in the background.
      payload = at(versions, 1);
      config.refreshIntervalMs = 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal((await ensureView("images")).has("added"), false);
      await pendingRefresh("images");
      assert.equal((await ensureView("images")).has("added"), true);
      assert.equal(await count(), 2);
      assert.equal(viewGeneration("images"), 2);
      assert.equal(
        (await parquetIn(path.join(cacheDir, "images"))).length,
        2,
        "the replaced file remains available to other readers",
      );

      resume();
      await oldRequest;

      // A failed check keeps serving what was loaded.
      hubDown = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await ensureView("images");
      await pendingRefresh("images");
      assert.equal(await count(), 2);
      assert.equal(viewGeneration("images"), 2);
    } finally {
      Object.assign(config, original);
      globalThis.fetch = originalFetch;
      console.error = originalError;
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("Hub tree pagination", () => {
  it("downloads every page and rejects foreign targets or repeated pages before sending credentials", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "iwac-pagination-"),
    );
    const original = { ...config },
      originalFetch = globalThis.fetch;
    const first = `https://huggingface.co/api/datasets/${PRIVATE_DATASET_REPO}/tree/main/articles`;
    const requests: string[] = [];
    try {
      Object.assign(config, {
        cacheDir: directory,
        offline: false,
        privateDataset: true,
        datasetRepo: PRIVATE_DATASET_REPO,
        datasetRevision: "main",
        hfToken: "test-pagination-token",
      });
      globalThis.fetch = (async (input, init) => {
        const url = String(input);
        requests.push(url);
        assert.equal(
          new Headers(init?.headers).get("Authorization"),
          "Bearer test-pagination-token",
        );
        if (url === first)
          return Response.json(
            [
              {
                type: "file",
                path: "articles/first.parquet",
                size: 5,
                lfs: { oid: sha256("first") },
              },
            ],
            { headers: { Link: `<${first}?cursor=second>; rel="next"` } },
          );
        if (url === `${first}?cursor=second`)
          return Response.json([
            {
              type: "file",
              path: "articles/second.parquet",
              size: 6,
              lfs: { oid: sha256("second") },
            },
          ]);
        return new Response(url.endsWith("first.parquet") ? "first" : "second");
      }) as typeof fetch;
      const result = await ensureSubset("articles");
      assert.equal(result.files.length, 2);
      assert.deepEqual(
        await Promise.all(
          result.files.map((file) => fs.readFile(file, "utf8")),
        ),
        ["first", "second"],
      );
      assert.equal(requests.length, 4);
      for (const [i, target] of [
        "https://evil.example/tree",
        `${first}/other?cursor=bad`,
        first,
      ].entries()) {
        config.cacheDir = path.join(directory, `invalid-${i}`);
        requests.length = 0;
        globalThis.fetch = (async (input) => {
          requests.push(String(input));
          return Response.json([], {
            headers: { Link: `<${target}>; rel="next"` },
          });
        }) as typeof fetch;
        await assert.rejects(ensureSubset("articles"), /pagination/);
        assert.deepEqual(
          requests,
          [first],
          "credentials never reach an unvalidated target or pagination loop",
        );
      }
    } finally {
      Object.assign(config, original);
      globalThis.fetch = originalFetch;
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
