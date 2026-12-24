import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveToolProfile } from "./toolProfiles.js";

export const DATASET_REPO = "fmadore/islam-west-africa-collection";
export const PRIVATE_DATASET_REPO = `${DATASET_REPO}-full`;
export const DATASET_REVISION = "main";

export type Subset = "articles" | "publications" | "documents" | "audiovisual" | "images" | "index" | "references";

export const ALL_SUBSETS: Subset[] = [
  "articles",
  "publications",
  "documents",
  "audiovisual",
  "images",
  "index",
  "references",
];

/**
 * A trimmed environment value, or undefined when it is unset, blank, or an
 * unexpanded launcher template. The extension loader substitutes
 * `${user_config.x}` only for settings that have a value or a default, so an
 * optional setting the user left empty (the Hugging Face token) reaches this
 * process as that literal string. It is truthy: as a token it earned a
 * misleading 401 and, read first, it hid a valid `HF_TOKEN` from the
 * environment. A manifest default such as "${HOME}/.iwac-mcp/cache" can arrive
 * unexpanded the same way.
 */
export function envString(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v && !v.includes("${") ? v : undefined;
}

function resolveCacheDir(): string {
  // path.resolve() would turn an unexpanded "${HOME}/..." into
  // "<cwd>/${HOME}/..." and crash with EPERM when cwd is a protected dir (e.g.
  // C:\Windows\system32); envString drops it, and we fall back to $HOME.
  const raw = envString("IWAC_CACHE_DIR");
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".iwac-mcp", "cache");
}

function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off", ""].includes(s)) return false;
  return fallback;
}

/** Parse a decimal positive-integer env var. `parseInt()` is deliberately not
 * used: it accepts malformed prefixes such as `8000junk` and truncates `3.5`
 * to 3, contradicting the configuration contract. */
export function parsePositiveInt(v: string | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = v?.trim() ?? "";
  if (!/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 && n <= max ? n : fallback;
}

/** Hours between background checks for a newer dataset revision. `0` turns
 * them off; anything else that is not a positive whole number falls back to
 * the default rather than silently disabling the refresh. */
export function parseRefreshHours(v: string | undefined, fallback = 24): number {
  return v?.trim() === "0" ? 0 : parsePositiveInt(v, fallback, 24 * 365);
}

/** A DuckDB `memory_limit` such as `1GB`, `512MiB` or `1.5GB`, or undefined
 * when unset or malformed. The value is spliced into a SET statement (DuckDB
 * cannot bind parameters there), so only this exact shape is accepted. */
export function parseMemoryLimit(v: string | undefined): string | undefined {
  const raw = v?.trim() ?? "";
  return /^\d{1,6}(?:\.\d{1,3})?(?:[KMGT]i?B|B)$/i.test(raw) ? raw : undefined;
}

export interface ParsedOrigins {
  allowed: ReadonlySet<string>;
  invalid: string[];
  /** `IWAC_MCP_ALLOWED_ORIGINS=*`: every origin may call the endpoint from a
   * browser. Only ever true when `*` is the whole value. */
  any: boolean;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True for an exact `http(s)://` loopback origin, any port. Over the public
 * mirror these are allowed without configuration, for local development
 * clients. A loopback origin is a page served from the visitor's own machine,
 * not this server's, so the private mirror does not exempt them (http.ts). */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** Parse the exact HTTP(S) origins allowed to reach the MCP endpoint.
 * Paths, credentials, queries, fragments, opaque origins, and wildcard
 * patterns are rejected: accepting any of them would turn the allowlist into a
 * false sense of DNS-rebinding protection. The one exception is a bare `*` as
 * the WHOLE value, an explicit opt-in for a public, token-less-in-the-browser
 * deployment (see http.ts); mixed with origins, or as `https://*.x`, it is
 * still invalid, so a typo cannot widen the list by accident. */
export function parseAllowedOrigins(v: string | undefined): ParsedOrigins {
  const allowed = new Set<string>();
  const invalid: string[] = [];
  if (v?.trim() === "*") return { allowed, invalid, any: true };
  for (const raw of v?.split(",") ?? []) {
    const candidate = raw.trim();
    if (!candidate) continue;
    // The URL parser accepts `https://*.example` as a literal host. It could
    // never match (no browser sends it), but it reads as a pattern that works.
    if (candidate.includes("*")) {
      invalid.push(candidate);
      continue;
    }
    try {
      const url = new URL(candidate);
      const valid =
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.origin !== "null" &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash;
      if (valid) allowed.add(url.origin);
      else invalid.push(candidate);
    } catch {
      invalid.push(candidate);
    }
  }
  return { allowed, invalid, any: false };
}

/**
 * Bearer token for the remote HTTP transport. Prefer a mounted secret file
 * (Docker/production convention: /run/secrets/iwac_mcp_token), falling back to
 * an env var for local dev. Returns undefined when neither is set — stdio mode
 * (Claude Desktop) never needs it, and the HTTP server refuses to start without it.
 */
function readBearerToken(): string | undefined {
  const file = envString("IWAC_MCP_TOKEN_FILE") ?? "/run/secrets/iwac_mcp_token";
  try {
    const v = fs.readFileSync(file, "utf8").trim();
    if (v) return v;
  } catch {
    // file absent/unreadable — fall through to the env var
  }
  return envString("IWAC_MCP_BEARER_TOKEN");
}

const httpOrigins = parseAllowedOrigins(envString("IWAC_MCP_ALLOWED_ORIGINS"));
const privateDataset = parseBool(envString("IWAC_PRIVATE_DATASET"), false);
const cacheBase = resolveCacheDir();
const dimensionality = envString("IWAC_EMBEDDING_DIMENSIONALITY");
const memoryLimit = envString("IWAC_DUCKDB_MEMORY_LIMIT");

export function datasetCacheDir(base: string, usePrivate: boolean): string {
  return usePrivate ? path.join(base, "private-full") : base;
}

export const config = {
  datasetRepo: privateDataset ? PRIVATE_DATASET_REPO : DATASET_REPO,
  privateDataset,
  hfToken: envString("IWAC_HF_TOKEN") ?? envString("HF_TOKEN"),
  datasetRevision: envString("IWAC_DATASET_REVISION") ?? DATASET_REVISION,
  cacheDir: datasetCacheDir(cacheBase, privateDataset),
  // The query encoder's weights are the same whichever mirror is read, so they
  // live beside the dataset caches rather than inside one of them. A short
  // path matters on Windows: onnxruntime reports a model past MAX_PATH as missing.
  modelCacheDir: path.join(cacheBase, "models"),
  // Offline mode: trust whatever parquet is cached, never touch the network.
  // Used by the hermetic fixture tests and useful on flaky links.
  offline: parseBool(envString("IWAC_OFFLINE"), false),
  // How long a loaded subset is trusted before the next tool call that touches
  // it checks the Hub for a newer revision in the background (db.ts). A
  // long-running server (the HTTP endpoint, a desktop session left open)
  // otherwise serves the data it started with until it is restarted.
  refreshIntervalMs: parseRefreshHours(envString("IWAC_REFRESH_HOURS")) * 3_600_000,
  // Keep the folded text of articles and publications in memory, so a keyword
  // takes a fraction of a second instead of several (tools/shared/foldedText.ts).
  // Costs ~185 MB; false suits a machine that cannot spare it.
  textCache: parseBool(envString("IWAC_TEXT_CACHE"), true),
  semanticSearchEnabled: parseBool(envString("IWAC_SEMANTIC_SEARCH_ENABLED"), true),
  // Record MCP spans and duration metrics through the global OpenTelemetry API
  // (SDK 2.5's `openTelemetry` option). A no-op until the operator registers an
  // OpenTelemetry SDK in the process, e.g. with `node --import`.
  openTelemetry: parseBool(envString("IWAC_OPENTELEMETRY"), false),
  // Which tools to register: full (default), core, analysis or search
  // (src/toolProfiles.ts). Fixed for the process; restart to change.
  toolProfile: resolveToolProfile(envString("IWAC_TOOL_PROFILE")),
  // `onnx` runs the corpus model in this process; `local` posts queries to an
  // OpenAI-compatible endpoint serving that model. Any other value, notably the
  // retired `gemini`, is kept verbatim so semantic search can refuse it by name
  // instead of quietly falling back to a different encoder.
  embeddingProvider: envString("IWAC_EMBEDDING_PROVIDER")?.toLowerCase() ?? "onnx",
  // Weights the in-process encoder runs: q8 (314 MB, cosine >= 0.9999 to the
  // corpus encoder) or fp32 (1.08 GB, the exact graph the corpus was built with).
  embeddingDtype: envString("IWAC_EMBEDDING_DTYPE")?.toLowerCase() ?? "q8",
  // CPU threads per query encoding. One is the default because more buy little:
  // measured on q8, 1 thread took 550 ms of wall time for 500 ms of CPU, 2 took
  // 400 ms for 725 ms, 4 took ~400 ms for 1,100-1,400 ms. onnxruntime's own
  // default is every core, which oversubscribes a CPU-capped container.
  embeddingThreads: parsePositiveInt(envString("IWAC_EMBEDDING_THREADS"), 1, 64),
  localEmbeddingUrl: envString("IWAC_LOCAL_EMBEDDING_URL") ?? "http://127.0.0.1:8080/v1/embeddings",
  localEmbeddingApiKey: envString("IWAC_LOCAL_EMBEDDING_API_KEY"),
  // Optional assertions about the corpus model. The embedding contract defines
  // both; a value set here that disagrees with it refuses semantic search.
  embeddingModel: envString("IWAC_EMBEDDING_MODEL"),
  embeddingDimensionality: dimensionality === undefined ? undefined : parsePositiveInt(dimensionality, 0),
  // Remote HTTP transport (node server/index.js --http). Unused by stdio mode.
  httpPort: parsePositiveInt(envString("PORT"), 8000, 65_535),
  // The private mirror holds restricted full text. HTTP mode is how the shared
  // public endpoint runs, so serving the mirror over it takes a second,
  // explicit opt-in rather than one stray variable in a compose file.
  allowPrivateHttp: parseBool(envString("IWAC_ALLOW_PRIVATE_HTTP"), false),
  // Stamp Claude's per-connector sandbox host on the chart view over HTTP
  // (src/uiDomain.ts). Needs IWAC_MCP_PUBLIC_URL; false serves the view without it.
  uiDomain: parseBool(envString("IWAC_MCP_UI_DOMAIN"), true),
  bearerToken: readBearerToken(),
  httpAllowedOrigins: httpOrigins.allowed,
  invalidHttpOrigins: httpOrigins.invalid,
  httpAnyOrigin: httpOrigins.any,
  // DuckDB resource caps, applied once before its configuration is locked
  // (db.ts). Unset keeps DuckDB's defaults: 80% of RAM and one thread per
  // core, both of which overshoot a CPU- and memory-capped container, where
  // DuckDB sees the host's cores and memory rather than the cgroup's.
  duckdbMemoryLimit: parseMemoryLimit(memoryLimit),
  // Reported once at start-up (db.ts) instead of silently running uncapped.
  invalidDuckdbMemoryLimit: memoryLimit !== undefined && !parseMemoryLimit(memoryLimit) ? memoryLimit : undefined,
  duckdbThreads: parsePositiveInt(envString("IWAC_DUCKDB_THREADS"), 0, 1024) || undefined,
};
