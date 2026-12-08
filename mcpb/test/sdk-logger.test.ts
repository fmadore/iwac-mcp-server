import { deepEqual, equal, ok } from "node:assert/strict";
import { test } from "node:test";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SDK_LOGGER } from "../src/sdkLogger.js";

/** Capture what `fn` sends to stdout and to console.error. */
function capture(fn: () => void): { stdout: string[]; stderr: unknown[][] } {
  const stdout: string[] = [];
  const stderr: unknown[][] = [];
  const write = process.stdout.write;
  const error = console.error;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  console.error = (...args: unknown[]) => {
    stderr.push(args);
  };
  try {
    fn();
  } finally {
    process.stdout.write = write;
    console.error = error;
  }
  return { stdout, stderr };
}

test("SDK diagnostics go to stderr with the [iwac] prefix, never to stdout (the stdio channel)", () => {
  const server = new McpServer({ name: "t", version: "0" }, { logger: SDK_LOGGER });
  // An off-standard tool name makes the SDK warn while registering it.
  const { stdout, stderr } = capture(() =>
    server.registerTool("bad name!", { inputSchema: z.object({}) }, async () => ({ content: [] })),
  );
  deepEqual(stdout, []);
  ok(stderr.length > 0, "the tool-name warning was logged");
  for (const args of stderr) equal(args[0], "[iwac] sdk:");
  ok(stderr.some((args) => String(args[1]).includes('"bad name!"')), "the warning names the tool");
});

test("the SDK logger has no debug method, so the SDK drops debug diagnostics", () => {
  equal(SDK_LOGGER.debug, undefined);
});
