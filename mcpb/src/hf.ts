import { requestSignal, waitForSharedWork } from "./request.js";
import { withCacheLock } from "./cacheLock.js";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config, type Subset } from "./config.js";
import {
  buildCacheManifest,
  CACHE_MANIFEST_FILE,
  type CacheManifest,
  parseCacheManifest,
  remoteIdentity,
  remoteSha256,
  type TreeEntry,
} from "./hfCache.js";

class HuggingFaceAccessError extends Error {}

/**
 * True for a refused private-dataset request: no token configured, or one the
 * mirror rejects. Callers that degrade gracefully on network failures check
 * this first, because retrying or reporting an outage cannot fix it.
 */
export function isDatasetAccessError(err: unknown): err is Error {
  return err instanceof HuggingFaceAccessError;
}

/** Bytes downloaded so far for a subset's current fetch, and its total. */
export type DownloadListener = (done: number, total: number | undefined) => void;
const downloadListeners = new Map<Subset, Set<DownloadListener>>();

/** Hear about the bytes of `subset`'s downloads until the returned function
 * is called. Used to turn a first-run download into progress notifications. */
export function onSubsetDownload(subset: Subset, listener: DownloadListener): () => void {
  const set = downloadListeners.get(subset) ?? new Set<DownloadListener>();
  downloadListeners.set(subset, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size && downloadListeners.get(subset) === set) downloadListeners.delete(subset);
  };
}

function emitDownload(subset: Subset, done: number, total: number | undefined): void {
  for (const listener of downloadListeners.get(subset) ?? []) {
    try {
      listener(done, total);
    } catch {
      // A listener's failure (a closed connection) must never fail the download.
    }
  }
}

function networkSignal(timeout: number): AbortSignal {
  const parent = requestSignal(),
    deadline = AbortSignal.timeout(timeout);
  return parent ? AbortSignal.any([parent, deadline]) : deadline;
}

function authHeaders(): HeadersInit | undefined {
  if (!config.privateDataset) return undefined;
  if (!config.hfToken) {
    throw new HuggingFaceAccessError(
      "Private dataset access requires IWAC_HF_TOKEN or HF_TOKEN with read access to the full mirror.",
    );
  }
  return { Authorization: `Bearer ${config.hfToken}` };
}

function checkAccess(res: Response): void {
  if (config.privateDataset && [401, 403, 404].includes(res.status)) {
    throw new HuggingFaceAccessError(
      `Hugging Face private dataset access failed (HTTP ${res.status}). Check that your token has read access to ${config.datasetRepo}.`,
    );
  }
}

async function listTree(subset: Subset): Promise<TreeEntry[]> {
  const first = new URL(
    `https://huggingface.co/api/datasets/${config.datasetRepo}/tree/${encodeURIComponent(config.datasetRevision)}/${subset}`,
  );
  let url: URL | undefined = first;
  const visited = new Set<string>();
  const seenPaths = new Set<string>();
  const entries: TreeEntry[] = [];
  while (url) {
    if (visited.has(url.href) || visited.size >= 100)
      throw new Error("Invalid Hugging Face tree pagination loop or limit");
    visited.add(url.href);
    const res = await fetch(url, {
      headers: authHeaders(),
      signal: networkSignal(30_000),
    });
    checkAccess(res);
    if (!res.ok)
      throw new Error(`Failed to list ${subset} tree: HTTP ${res.status}`);
    const page: unknown = await res.json();
    if (!Array.isArray(page))
      throw new Error(`Invalid Hugging Face ${subset} tree response`);
    for (const entry of page) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !["file", "directory"].includes(entry.type) ||
        typeof entry.path !== "string" ||
        !entry.path.startsWith(`${subset}/`) ||
        entry.path.includes("\\") ||
        entry.path
          .split("/")
          .some((part: string) => part === ".." || part === "." || !part) ||
        seenPaths.has(entry.path)
      )
        throw new Error(
          `Invalid or duplicate Hugging Face ${subset} tree entry`,
        );
      seenPaths.add(entry.path);
      entries.push(entry as TreeEntry);
    }
    url = nextTreePage(res.headers.get("link"), first);
  }
  return entries;
}

/** Never forward a private Hub token to an arbitrary pagination target. */
function nextTreePage(link: string | null, first: URL): URL | undefined {
  if (!link) return undefined;
  // Both groups are mandatory, so a match always carries them; the defaults
  // only satisfy the compiler.
  for (const [, target = "", params = ""] of link.matchAll(/<([^>]+)>([^,]*)/g)) {
    const relation = /(?:^|;)\s*rel\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(
      params,
    );
    if (!(relation?.[1] ?? relation?.[2] ?? "").split(/\s+/).includes("next"))
      continue;
    const next = new URL(target, first);
    if (
      next.origin !== first.origin ||
      next.pathname !== first.pathname ||
      next.username ||
      next.password ||
      next.hash
    )
      throw new Error("Invalid Hugging Face tree pagination target");
    return next;
  }
  return undefined;
}

/**
 * How a transfer is judged dead. There is no limit on its total time: a slow
 * link that keeps delivering is working, and cutting it off at a fixed age
 * would make the largest files (185 MB of articles, 314 MB of encoder weights)
 * unobtainable on it. An object so tests can shorten the waits.
 */
export const transferLimits = {
  /** Silence after which the connection is dropped and resumed. */
  stallMs: 60_000,
  /** Failures in a row that brought no new byte. */
  fruitlessFailures: 3,
  /** Failures in all, however much each one brought. */
  failures: 20,
  retryDelayMs: 1_000,
};

/** Download one Hub file to `destPath`, verified before it is trusted. */
async function downloadFile(entry: TreeEntry, destPath: string, onBytes?: (bytes: number) => void): Promise<void> {
  const url = `https://huggingface.co/datasets/${config.datasetRepo}/resolve/${encodeURIComponent(config.datasetRevision)}/${entry.path}`;
  const expected = { path: entry.path, size: entry.size, sha256: remoteSha256(entry) };
  await downloadVerified(url, destPath, expected, { headers: authHeaders(), onBytes });
}

/**
 * Download a Hub file to `destPath`, resuming where a broken transfer stopped.
 *
 * The bytes are hashed as they arrive in `<dest>.partial`, then checked
 * against the expected size and SHA-256. Only a file that matches is renamed
 * into place. Without the check, a transfer cut short or corrupted in transit
 * would still be renamed and recorded in the manifest, and the view built over
 * it would fail every query on that subset until the process restarted. Any
 * failure removes the partial file and throws, so the manifest is not written
 * and the next attempt starts again.
 */
export async function downloadVerified(
  url: string,
  destPath: string,
  expected: { path: string; size?: number; sha256?: string },
  options: { headers?: HeadersInit; onBytes?: (bytes: number) => void } = {},
): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const tmp = `${destPath}.${process.pid}.${randomUUID()}.partial`;
  const file = await fs.open(tmp, "w");
  let hash = createHash("sha256");
  let bytes = 0;
  try {
    let fruitless = 0;
    for (let failures = 0; ; ) {
      const before = bytes;
      try {
        await transfer();
        break;
      } catch (err) {
        requestSignal()?.throwIfAborted();
        // Nothing arrived yet, or the Hub answered with a refusal: a retry
        // would only delay the caller's fallback to its cached copy.
        if (bytes === 0 || err instanceof HuggingFaceAccessError) throw err;
        failures++;
        fruitless = bytes > before ? 0 : fruitless + 1;
        if (fruitless >= transferLimits.fruitlessFailures || failures >= transferLimits.failures) throw err;
        console.error(`[iwac] ${expected.path}: transfer interrupted at ${bytes} bytes, resuming. ${(err as Error).message}`);
        await delay(transferLimits.retryDelayMs, undefined, { signal: requestSignal() });
      }
    }
    if (expected.size !== undefined && bytes !== expected.size) {
      throw new Error(`Download of ${expected.path} is ${bytes} bytes, but the Hub lists ${expected.size}`);
    }
    if (expected.sha256 !== undefined && hash.digest("hex") !== expected.sha256) {
      throw new Error(`Download of ${expected.path} does not match its SHA-256 on the Hub`);
    }
    await file.close();
    await fs.rename(tmp, destPath);
  } catch (err) {
    await file.close().catch(() => {});
    await fs.rm(tmp, { force: true });
    throw err;
  }

  /** One connection: from the first missing byte to the end of the file. */
  async function transfer(): Promise<void> {
    const stalled = new AbortController();
    const parent = requestSignal();
    const signal = parent ? AbortSignal.any([parent, stalled.signal]) : stalled.signal;
    let timer: NodeJS.Timeout | undefined;
    const waitForData = () => {
      clearTimeout(timer);
      const { stallMs } = transferLimits;
      timer = setTimeout(
        () => stalled.abort(new Error(`No data from the Hub for ${Math.round(stallMs / 1000)} s (${expected.path})`)),
        stallMs,
      );
    };
    const headers = new Headers(options.headers);
    if (bytes) {
      headers.set("Range", `bytes=${bytes}-`);
      headers.set("Accept-Encoding", "identity"); // offsets count the file's own bytes
    }
    try {
      waitForData();
      const res = await fetch(url, { headers, signal });
      checkAccess(res);
      if (!res.ok || !res.body) throw new Error(`Failed to download ${expected.path}: HTTP ${res.status}`);
      if (bytes && !(res.status === 206 && res.headers.get("content-range")?.startsWith(`bytes ${bytes}-`))) {
        // The range was ignored, so this is the file from its first byte.
        await file.truncate(0);
        hash = createHash("sha256");
        bytes = 0;
      }
      const reader = res.body.getReader();
      try {
        while (true) {
          waitForData();
          const { done, value } = await waitForSharedWork(reader.read(), signal);
          if (done) return;
          clearTimeout(timer); // a slow disk is not a silent Hub
          await file.write(value, 0, value.length, bytes);
          hash.update(value);
          bytes += value.length;
          options.onBytes?.(bytes);
        }
      } catch (err) {
        await Promise.race([reader.cancel().catch(() => {}), delay(100)]);
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

async function manifestComplete(localDir: string, manifest: CacheManifest): Promise<boolean> {
  const entries = Object.entries(manifest.files);
  if (!entries.length) return false;
  return (
    await Promise.all(
      entries.map(async ([name, meta]) => {
        try {
          const stat = await fs.stat(path.join(localDir, name));
          return stat.isFile() && (meta.size === undefined || stat.size === meta.size);
        } catch {
          return false;
        }
      }),
    )
  ).every(Boolean);
}

async function readCacheManifest(localDir: string): Promise<CacheManifest | undefined> {
  for (const suffix of ["", ".backup"]) {
    try {
      const manifest = parseCacheManifest(
        JSON.parse(await fs.readFile(path.join(localDir, CACHE_MANIFEST_FILE + suffix), "utf8")),
        config.datasetRepo,
        config.datasetRevision,
      );
      if (manifest && (await manifestComplete(localDir, manifest))) return manifest;
    } catch {
      /* Try the last known complete generation. */
    }
  }
  return undefined;
}

async function writeCacheManifest(localDir: string, entries: TreeEntry[], localNames: string[]): Promise<void> {
  const target = path.join(localDir, CACHE_MANIFEST_FILE);
  const tmp = `${target}.${process.pid}.${randomUUID()}.partial`;
  const manifest = buildCacheManifest(config.datasetRepo, config.datasetRevision, entries, localNames);
  await fs.writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const previous = await readCacheManifest(localDir);
  if (previous && (await manifestComplete(localDir, previous))) {
    const backup = `${target}.backup`;
    const backupTmp = `${backup}.${randomUUID()}.partial`;
    await fs.writeFile(backupTmp, JSON.stringify(previous));
    await fs.rename(backupTmp, backup);
  }
  await fs.rename(tmp, target);
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const input = createReadStream(filePath);
    input.on("error", reject);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("end", () => resolve(hash.digest("hex")));
  });
}

async function localFileIsCurrent(
  localDir: string,
  name: string,
  entry: TreeEntry,
  manifest: CacheManifest | undefined,
): Promise<boolean> {
  const dest = path.join(localDir, name);
  let size: number;
  try {
    size = (await fs.stat(dest)).size;
  } catch {
    return false;
  }
  if (entry.size !== undefined && size !== entry.size) return false;
  if (entry.size === undefined && size === 0) return false;

  const identity = remoteIdentity(entry);
  if (!identity) return true;

  const cached = manifest?.files[name];
  if (cached?.remotePath === entry.path && cached.identity === identity) return true;

  // Existing installations predate the sidecar. LFS OIDs are content
  // SHA-256 digests, so hash a legacy file once rather than downloading the
  // entire ~250 MB cache again just to establish its identity.
  const expectedSha256 = remoteSha256(entry);
  return expectedSha256 !== undefined && (await sha256File(dest)) === expectedSha256;
}

/**
 * Local file name for a download of `entry`: the Hub name plus a short digest
 * of its content identity, e.g. `train-00000-of-00001.3f9a1c07b2e4.parquet`.
 *
 * A new revision therefore lands BESIDE the file the live view is reading,
 * never on top of it. Replacing in place was safe only while nothing could be
 * reading: on Windows a rename over a file an in-flight query holds open
 * fails, and a multi-shard subset could be read half old, half new. With
 * distinct names the switch is one CREATE OR REPLACE VIEW over the new list
 * (db.ts); old generations remain available to in-flight and other-process readers. The digest is hashed rather
 * than embedded because identities contain `:`, which Windows forbids in
 * file names. Without an identity there is nothing to tell revisions apart,
 * so the Hub name is kept.
 */
export function downloadName(entry: TreeEntry): string {
  const base = path.basename(entry.path);
  const identity = remoteIdentity(entry);
  if (!identity) return base;
  const tag = createHash("sha256").update(identity).digest("hex").slice(0, 12);
  return base.replace(/(\.parquet)?$/, `.${tag}$1`);
}

/** The local copy of `entry` that is current, if any, trying the name the
 * manifest recorded, the content-named download, then the legacy Hub name. */
async function currentLocalName(
  localDir: string,
  entry: TreeEntry,
  manifest: CacheManifest | undefined,
): Promise<string | undefined> {
  const recorded = Object.entries(manifest?.files ?? {}).find(([, f]) => f.remotePath === entry.path)?.[0];
  const candidates = new Set([recorded, downloadName(entry), path.basename(entry.path)]);
  for (const name of candidates) {
    if (name && (await localFileIsCurrent(localDir, name, entry, manifest))) return name;
  }
  return undefined;
}

/**
 * The cached parquet files for a subset without asking the Hub: the manifest's
 * complete committed list or backup. A plain legacy cache without sidecars is
 * supported; ambiguous content-named generations fail closed.
 */
async function cachedFiles(localDir: string): Promise<string[]> {
  const manifest = await readCacheManifest(localDir);
  if (manifest) return Object.keys(manifest.files).map((name) => path.join(localDir, name));
  let names: string[];
  try {
    names = await fs.readdir(localDir);
  } catch {
    return [];
  }
  // Legacy fixtures have plain shard names and no sidecar. Content-named files
  // without a complete manifest must NEVER be unioned across generations.
  if (names.some((n) => n.startsWith(CACHE_MANIFEST_FILE) || /\.[a-f0-9]{12}\.parquet$/.test(n))) {
    throw new Error(
      "No complete cache manifest or backup. Reconnect to rebuild the cache; refusing to combine dataset generations.",
    );
  }
  return names
    .filter((n) => n.endsWith(".parquet"))
    .sort()
    .map((n) => path.join(localDir, n));
}

async function describeFiles(subset: Subset, files: string[], freshness: string): Promise<Record<string, unknown>> {
  const manifest = await readCacheManifest(path.join(config.cacheDir, subset));
  const identities = await Promise.all(
    files.map(async (file) => {
      const name = path.basename(file),
        meta = manifest?.files[name];
      return {
        path: meta?.remotePath ?? `${subset}/${name}`,
        identity: meta?.identity ?? `sha256:${await sha256File(file)}`,
      };
    }),
  );
  const now = new Date().toISOString();
  return {
    repository: config.datasetRepo,
    revision: config.datasetRevision,
    access: config.privateDataset ? "private" : "public",
    files: identities,
    freshness,
    loaded_at: now,
    ...(freshness !== "offline" ? { last_checked_at: now } : {}),
    ...(freshness === "verified against Hub file identities" ? { last_verified_at: now } : {}),
  };
}

export interface SubsetFiles {
  provenance: Record<string, unknown>;
  /** Absolute paths of the parquet files that make up the subset now. */
  files: string[];
  /** Whether this call downloaded anything, i.e. the data may have changed. */
  downloaded: boolean;
}

/**
 * Ensure the current parquet files for a subset are present locally and return
 * them. Replaced files stay immutable and retained for other processes, pinned
 * requests and reproducible exports. Cleanup requires stopping cache users.
 */
export async function ensureSubset(subset: Subset): Promise<SubsetFiles> {
  const directory = path.join(config.cacheDir, subset);

  // Offline mode: trust the cache as-is, no metadata refresh, no pruning, and
  // nothing written: a subset that is not there leaves no empty folder behind.
  if (config.offline) {
    const files = await cachedFiles(directory);
    if (files.length > 0)
      return { files, downloaded: false, provenance: await describeFiles(subset, files, "offline") };
    throw new Error(`IWAC_OFFLINE is set but there are no cached parquet files for ${subset} in ${directory}`);
  }

  await fs.mkdir(directory, { recursive: true });
  // Settled before anything is written, so it can only be an earlier, complete
  // copy and never the first half of a download that then failed.
  const cached = await cachedFiles(directory).catch(() => []);
  try {
    return await withCacheLock(directory, () => fetchCurrent(subset, directory), {
      // With a copy to serve, do not wait out another process's download.
      maxWaitMs: cached.length ? 30_000 : undefined,
    });
  } catch (err) {
    // An outage, a transfer that died, a corrupt file, a full disk or a lock
    // left behind must not cost the reader data that is already here.
    if (isDatasetAccessError(err) || requestSignal()?.aborted || !cached.length) throw err;
    console.error(
      `[iwac] warning: could not refresh ${subset} from Hugging Face; using the cached copy in ${directory}. ` +
        `Freshness could not be verified. ${(err as Error).message}`,
    );
    return {
      files: cached,
      downloaded: false,
      provenance: await describeFiles(subset, cached, "cached; refresh failed"),
    };
  }
}

/** Bring the cache level with the Hub, under the directory's lock. */
async function fetchCurrent(subset: Subset, localDir: string): Promise<SubsetFiles> {
  const tree = await listTree(subset);
  const parquetFiles = tree.filter((e) => e.type === "file" && e.path.endsWith(".parquet"));
  if (parquetFiles.length === 0) {
    throw new Error(`No parquet files found for subset ${subset}`);
  }

  const manifest = await readCacheManifest(localDir);
  // Which files are missing is settled first, so progress can report one
  // total for the whole subset rather than restarting at each shard.
  const current: (string | undefined)[] = [];
  for (const entry of parquetFiles) current.push(await currentLocalName(localDir, entry, manifest));
  const missing = parquetFiles.filter((_, i) => !current[i]);
  const total = missing.every((e) => e.size !== undefined)
    ? missing.reduce((sum, e) => sum + (e.size ?? 0), 0)
    : undefined;
  const names: string[] = [];
  let downloaded = false;
  let finished = 0;
  for (const [i, entry] of parquetFiles.entries()) {
    const local = current[i];
    if (local) {
      names.push(local);
      continue;
    }
    const name = downloadName(entry);
    const dest = path.join(localDir, name);
    console.error(`[iwac] downloading ${entry.path} -> ${dest}`);
    await downloadFile(entry, dest, (bytes) => emitDownload(subset, finished + bytes, total));
    finished += entry.size ?? 0;
    names.push(name);
    downloaded = true;
  }

  // Persist only after every download succeeds. If a refresh is interrupted,
  // the previous identities remain and force a safe retry.
  await writeCacheManifest(localDir, parquetFiles, names);

  const files = names.map((name) => path.join(localDir, name));
  return { files, downloaded, provenance: await describeFiles(subset, files, "verified against Hub file identities") };
}

/** A DuckDB `read_parquet` list literal for these files. Forward slashes work
 * on Windows for DuckDB. */
export function parquetList(files: string[]): string {
  return `[${files.map((file) => `'${file.replaceAll("\\", "/").replace(/'/g, "''")}'`).join(", ")}]`;
}
