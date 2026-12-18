// MCP Apps: the one `ui://` resource behind every IWAC chart.
//
// MCP Apps (extension spec 2026-01-26, supported by Claude and Claude Desktop)
// let a tool declare an interactive HTML view that the host renders in a
// sandboxed iframe and feeds the tool result to. A tool opts in with
// `_meta.ui.resourceUri`; the host then fetches that resource and posts the
// result into the frame, and the frame can call tools back through the host.
// `_meta.ui.resourceUri` is the current key; the flat `ui/resourceUri` key that
// ext-apps still exports as RESOURCE_URI_META_KEY is deprecated, so it is not
// emitted. ext-apps 2.1 changed nothing here: its draft spec only stops
// requiring the host's double sandboxed iframe (a host may now serve the view
// as the document of a single sandboxed frame, CSP still set by the host),
// which leaves the view's postMessage channel to `window.parent`, its inline
// bootstrap and the CSP it runs under unchanged (see scripts/bundle.mjs).
//
// ONE resource serves all the charts. Each `ui://` resource is a standalone
// document that shares nothing with its siblings, so a resource per chart
// would mean a fresh copy of the MCP SDK and zod — ~190 kb — for every ~4 kb
// chart. Tools may all point at the same URI, so the whole suite costs one
// copy. See docs/mcp-apps-roadmap.md §2.2.
//
// The declaration is inert on hosts without MCP Apps support: `_meta` is ignored
// and the tools return exactly the same content and structuredContent as before.
// That is why this needs no capability negotiation and no second tool.
import type { Server } from "./_shared.js";
import { currentUiDomain } from "../uiDomain.js";

/** Injected by esbuild (scripts/bundle.mjs): the whole chart UI as one
 * self-contained HTML document, inline CSS and JS included, because MCP App
 * resources render under a deny-by-default CSP. */
declare const __IWAC_UI_CHARTS__: string;

/**
 * MIME type the MCP Apps extension defines for a UI resource, mirroring
 * `RESOURCE_MIME_TYPE` in `@modelcontextprotocol/ext-apps` — hosts advertise
 * support by listing exactly this string. It is duplicated rather than imported
 * because ext-apps is a devDependency (the browser half of the build) and the
 * server must not gain a runtime dependency on it; the fixture test imports the
 * real constant and asserts the two agree, so the copy cannot drift.
 */
export const UI_MIME_TYPE = "text/html;profile=mcp-app";

export const CHARTS_UI_URI = "ui://iwac/charts.html";

/**
 * The chart resources are static, but their `_meta.ui.domain` is computed from
 * the URL each client connected through (uiDomain.ts: `/mcp` and `/mcp/` give
 * different hosts), so a shared cache must not serve one caller's copy to
 * another. Private, an hour; this per-resource hint wins over the server's
 * public `resources/read` default.
 */
const UI_CACHE_HINT = { ttlMs: 3_600_000, cacheScope: "private" } as const;

/**
 * The same document under a second URI, for views that need the whole screen
 * (the semantic map). Claude reads `preferredDisplayMode` from the resource,
 * not the tool, so a hint on the shared resource would push every small
 * timeline into the side panel. The HTML string is shared in memory; a host
 * fetches and caches each URI separately, which costs one extra download for
 * hosts that render both.
 */
export const WIDE_UI_URI = "ui://iwac/charts-wide.html";

/** Display modes every IWAC chart view supports. Picture-in-picture is left
 * out on purpose: a heatmap or a reader page needs width. Declared on the UI
 * resource (ext-apps 2.2) and mirrored in `charts.ts` for older hosts. */
export const AVAILABLE_DISPLAY_MODES = ["inline", "fullscreen"] as const;

/** `_meta` block a tool spreads in to declare its UI. */
export const CHARTS_UI_META = { ui: { resourceUri: CHARTS_UI_URI } };
export const WIDE_UI_META = { ui: { resourceUri: WIDE_UI_URI } };

/**
 * `_meta` for the one tool that opens IWAC without a prompt. Hosts list a
 * tool marked this way as a launchable app (e.g. Claude's Artifacts sidebar);
 * opening it starts a conversation with the view already running.
 * Declares both the standard MCP Apps `_meta.ui.entrypoints` (ext-apps 2.2)
 * and the legacy `"openai/ui"` key so existing hosts keep discovering it.
 * Conditions: `_meta.ui.resourceUri` is set, the tool is visible to the model,
 * every input is optional, the title is at most 60 characters, and the name
 * has no `__`, `..` or dot beside an underscore.
 *
 * get_collection_stats carries it: it takes no input, and its view (every
 * subset with its coverage, each a drill-down) is the natural front page.
 */
export const ENTRY_POINT_UI_META = {
  ui: { ...CHARTS_UI_META.ui, entrypoints: [{ type: "global" }] },
  "openai/ui": { entrypoints: [{ type: "global" }] },
};

/**
 * `_meta.ui` for a resource's content item. Hosts read `resources/read`
 * content metadata before falling back to `resources/list`, so everything
 * lives here: the frame preference, supported display modes (ext-apps 2.2),
 * the per-connector sandbox host over HTTP (see uiDomain.ts) and, for the wide
 * view, `preferredDisplayMode: "fullscreen"` (standardised in ext-apps 2.2;
 * a one-time hint the host may ignore).
 */
export function uiContentMeta(options: { wide?: boolean } = {}): { ui: Record<string, unknown> } {
  const domain = currentUiDomain();
  return {
    ui: {
      // Hosts' defaults vary and the chart CSS draws on a transparent
      // background, so ask explicitly for the host's frame rather than
      // rendering as loose ink on the conversation.
      prefersBorder: true,
      availableDisplayModes: [...AVAILABLE_DISPLAY_MODES],
      ...(domain ? { domain } : {}),
      ...(options.wide ? { preferredDisplayMode: "fullscreen" } : {}),
    },
  };
}

/**
 * Payload tags the app dispatches on (`src/app/views/index.ts`). Every
 * UI-bearing tool stamps one into its result, because `ontoolresult` hands the
 * app a bare CallToolResult with no tool name — and because the app also makes
 * its own follow-up calls, where no host notification exists at all.
 */
export { VIEW } from "../viewContract.js";

export function registerAppResources(server: Server): void {
  // In dev (tsx, no esbuild define) the constant is absent; fall back to a
  // minimal page rather than crashing the whole server on a ReferenceError.
  const html =
    typeof __IWAC_UI_CHARTS__ === "string"
      ? __IWAC_UI_CHARTS__
      : "<!DOCTYPE html><p>IWAC charts: run `npm run build` to bundle the UI.</p>";

  const description =
    "Interactive charts for the IWAC statistics tools: coverage over time, periodical runs, " +
    "country and newspaper comparisons, sentiment breakdowns and collection composition.";
  server.registerResource(
    "iwac-charts",
    CHARTS_UI_URI,
    {
      title: "IWAC charts",
      description,
      mimeType: UI_MIME_TYPE,
      cacheHint: UI_CACHE_HINT,
      _meta: { ui: { prefersBorder: true, availableDisplayModes: [...AVAILABLE_DISPLAY_MODES] } },
    },
    async () => ({ contents: [{ uri: CHARTS_UI_URI, mimeType: UI_MIME_TYPE, text: html, _meta: uiContentMeta() }] }),
  );
  server.registerResource(
    "iwac-charts-wide",
    WIDE_UI_URI,
    {
      title: "IWAC charts (full screen)",
      description: `${description} This copy asks the host to open full screen, for views that need the width.`,
      mimeType: UI_MIME_TYPE,
      cacheHint: UI_CACHE_HINT,
      _meta: {
        ui: {
          prefersBorder: true,
          availableDisplayModes: [...AVAILABLE_DISPLAY_MODES],
          preferredDisplayMode: "fullscreen",
        },
      },
    },
    async () => ({
      contents: [{ uri: WIDE_UI_URI, mimeType: UI_MIME_TYPE, text: html, _meta: uiContentMeta({ wide: true }) }],
    }),
  );
}
