import type { SdkLogger } from "@modelcontextprotocol/server";

/**
 * Where the MCP SDK's own diagnostics go (tool-name and schema warnings, HTTP
 * handler notes). Not MCP protocol logging: nothing here reaches a client.
 *
 * The SDK's default is `console`, and its debug level is `console.debug`,
 * which Node writes to STDOUT. Under stdio that is the JSON-RPC channel, so a
 * single debug line from a future SDK release would corrupt the connection to
 * Claude Desktop. Warnings therefore go to stderr with this server's `[iwac]`
 * prefix, like every other line it logs, and debug diagnostics are dropped
 * (the SDK discards a level whose method is absent).
 *
 * Passed to every McpServer the factory builds (src/index.ts) and to the HTTP
 * handler (src/http.ts).
 */
export const SDK_LOGGER: SdkLogger = {
  warn: (...args: unknown[]) => console.error("[iwac] sdk:", ...args),
};
