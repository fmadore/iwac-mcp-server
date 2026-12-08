// OpenTelemetry against the BUILT server (requires `npm run build`), offline
// on the synthetic fixtures. An operator turns telemetry on with
// IWAC_OPENTELEMETRY and registers an OpenTelemetry SDK with `node --import`;
// test/otel-preload.mjs stands in for that SDK and writes what it receives to
// a file this test reads back.
import { deepEqual, equal, ok } from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withFixtureScope } from "./_fixture-client.mjs";

const preload = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "otel-preload.mjs")).href;

/** Run one tools/call with the preloaded recorder and return what it recorded. */
async function recordCall(env) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "iwac-otel-"));
  const file = path.join(dir, "telemetry.jsonl");
  try {
    await withFixtureScope(async (fixtures) => {
      const { client } = await fixtures.connect({
        name: "telemetry-test",
        stderr: "pipe",
        env: { NODE_OPTIONS: `--import=${preload}`, IWAC_TEST_OTEL_FILE: file, ...env },
      });
      const result = await client.callTool({ name: "get_collection_stats", arguments: {} });
      equal(result.isError, undefined, "the call itself succeeds");
    });
    return existsSync(file)
      ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
      : [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("IWAC_OPENTELEMETRY records a server span and duration per tools/call through a preloaded SDK", async () => {
  const recorded = await recordCall({ IWAC_OPENTELEMETRY: "1" });
  const span = recorded.find((r) => r.type === "span" && r.name === "tools/call get_collection_stats");
  ok(span, `a tools/call span was recorded (got ${JSON.stringify(recorded.map((r) => r.name))})`);
  equal(span.kind, 1, "SpanKind.SERVER");
  deepEqual(
    {
      method: span.attributes["mcp.method.name"],
      operation: span.attributes["gen_ai.operation.name"],
      tool: span.attributes["gen_ai.tool.name"],
    },
    { method: "tools/call", operation: "execute_tool", tool: "get_collection_stats" },
  );
  equal(span.status, undefined, "a successful call leaves the span status unset");
  const metric = recorded.find((r) => r.type === "metric" && r.attributes?.["gen_ai.tool.name"] === "get_collection_stats");
  ok(metric, "a duration was recorded for the call");
  equal(metric.name, "mcp.server.operation.duration");
  ok(metric.value >= 0, "the duration is a non-negative number of seconds");
});

test("telemetry stays off without IWAC_OPENTELEMETRY, even with an SDK registered", async () => {
  deepEqual(await recordCall({}), []);
});
