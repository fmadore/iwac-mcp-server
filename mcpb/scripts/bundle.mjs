// Bundle the TypeScript server into a single ESM file at server/index.js.
//
// The server's own modules plus the MCP SDK and zod are inlined, so the packaged
// bundle no longer relies on node_modules resolution for the core server. Two
// dependency trees are kept EXTERNAL and must remain in node_modules at runtime:
//
//   @duckdb/*         native bindings (.node/.dll/.so/.dylib), loaded through
//                     a process.platform-based require; they cannot be inlined.
//   onnxruntime-node  the semantic-search query encoder's runtime, the same
//                     kind of platform-selected native binding. Its tokenizer
//                     (@huggingface/tokenizers) is plain JavaScript and inlined.
import * as esbuild from "esbuild";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { memorySkillFiles, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { collectSkills } from "./collect-skills.mjs";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(rootDir, "manifest.json"), "utf8"));
if (manifest.version !== pkg.version) {
  throw new Error(`version mismatch: package.json ${pkg.version}, manifest.json ${manifest.version}`);
}
const runtimeRange = manifest.compatibility?.runtimes?.node;
const runtimeMatch = typeof runtimeRange === "string" ? /^>=\s*(\d+)(?:\.|$)/.exec(runtimeRange) : null;
if (!runtimeMatch) {
  throw new Error(`manifest.json must declare compatibility.runtimes.node as a >= major range; got ${runtimeRange}`);
}
const nodeTarget = `node${runtimeMatch[1]}`;

// --- zod locale stubbing ----------------------------------------------------
// zod's `v4/locales/index.js` re-exports 50+ error-message catalogues (Arabic,
// Hebrew, Japanese, …) and `v4/classic/external.js` re-exports that index as
// `z.locales`, so every catalogue lands in every bundle that touches zod. In
// the app bundle that was 195.0 kb of 387.6 kb — half the payload, for strings
// that can never fire. Only `en.js` is live: `classic/external.js` imports it
// directly to seed the default error map, and nothing in this project ever
// calls `z.config(z.locales.<x>())`.
//
// Two details are load-bearing, both learned by getting them wrong first:
//
//   * The filter has to be broad and match the RESOLVED path. esbuild runs
//     `onLoad` filters against absolute paths, so a specifier-shaped filter
//     (`/^zod\/v4\/locales\//`) silently matches nothing and the plugin looks
//     like it worked while saving zero bytes.
//   * `index.js` must NOT be stubbed. It is the re-export barrel; stubbing it
//     removes the `z.locales` namespace itself rather than its contents.
//
// The stub throws instead of exporting `undefined`, so if a future app really
// does want a non-English catalogue it fails with a message naming this plugin
// rather than "undefined is not a function" from deep inside zod. All 50 stubs
// re-export ONE shared virtual module, so that diagnostic costs ~200 bytes
// total instead of ~110 bytes each.
const STUB_MODULE = "iwac-virtual:zod-locale-stub";

const stubZodLocales = {
  name: "stub-zod-locales",
  setup(build) {
    build.onResolve({ filter: /^iwac-virtual:zod-locale-stub$/ }, (args) => ({
      path: args.path,
      namespace: "iwac-stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "iwac-stub" }, () => ({
      contents:
        "export default function stubbedZodLocale(){throw new Error(" +
        "\"This bundle ships only zod's English locale; the others are stubbed out by " +
        'scripts/bundle.mjs. Drop the stub-zod-locales plugin to use z.locales.<lang>().")}',
      loader: "js",
    }));
    build.onLoad({ filter: /locales/ }, (args) => {
      const path = args.path.replaceAll("\\", "/");
      if (!path.includes("/zod/") || !path.includes("/locales/")) return null;
      if (/\/(?:en|index)\.js$/.test(path)) return null;
      return { contents: `export { default } from ${JSON.stringify(STUB_MODULE)};`, loader: "js" };
    });
  },
};

// --- Dead third-party code in the UI bundle --------------------------------
// The chart iframe imports `Protocol` from ext-apps, which pulls in
// @modelcontextprotocol/client. That package declares no `sideEffects`, so
// esbuild keeps every chunk it reaches, including OAuth, `Client`, discovery
// and a Cloudflare Workers schema validator the iframe never runs (~70 KB).
// Marking the package's own files side-effect-free lets tree-shaking drop
// them. Redirecting the package to a shim is not an option: `Protocol` lives in
// a hashed chunk under a mangled name and would break on every SDK release.
// UI build only: the server bundle does not import the client at all.
const RESOLVING = Symbol("iwac-client-side-effects");
const clientSideEffectFree = {
  name: "client-side-effect-free",
  setup(build) {
    build.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData?.[RESOLVING]) return null;
      const fromClient = /[\\/]@modelcontextprotocol[\\/]client[\\/]/.test(args.importer);
      if (!fromClient && !args.path.startsWith("@modelcontextprotocol/client")) return null;
      const resolved = await build.resolve(args.path, {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: { [RESOLVING]: true },
      });
      if (resolved.errors.length || !/[\\/]@modelcontextprotocol[\\/]client[\\/]/.test(resolved.path)) return null;
      return { path: resolved.path, sideEffects: false };
    });
  },
};

// Two zod modules the iframe never calls survive because zod's index
// re-exports them: the explicit `z.compile()` API and `z.fromJSONSchema()`
// (~42 KB together). Each is replaced by a module with the same exports that
// throws if ever reached, so a future use fails loudly instead of silently.
const ZOD_UNUSED = {
  "/zod/v4/core/compile.js":
    'const off=()=>{throw new Error("zod compile() is stubbed out of the chart bundle by scripts/bundle.mjs")};' +
    'export const INVALID=Symbol.for("zod.compile.invalid");export class ZodCompileAsyncError extends Error{}' +
    "export class ZodCompileUnsupportedError extends Error{}export const compile=off,withParser=off,compileFn=off;",
  "/zod/v4/classic/from-json-schema.js":
    'export function fromJSONSchema(){throw new Error("zod fromJSONSchema() is stubbed out of the chart bundle by scripts/bundle.mjs")}',
};
const stubUnusedZod = {
  name: "stub-unused-zod",
  setup(build) {
    build.onLoad({ filter: /(?:compile|from-json-schema)\.js$/ }, (args) => {
      const path = args.path.replaceAll("\\", "/");
      const key = Object.keys(ZOD_UNUSED).find((suffix) => path.endsWith(suffix));
      return key ? { contents: ZOD_UNUSED[key], loader: "js" } : null;
    });
  },
};

// --- MCP App UI ------------------------------------------------------------
// The whole chart suite is bundled to a single IIFE and inlined into ONE
// self-contained HTML string, then injected into the server bundle as a define.
// Two constraints force this shape: MCP App resources render under a
// deny-by-default CSP (no external script, stylesheet or font may load), and the
// .mcpb package expects a single-file server, so the HTML cannot be a sibling
// asset read from disk at runtime.
//
// One entry point, not one per chart: see src/tools/appUi.ts for why every
// UI-bearing tool points at the same `ui://` resource.
const ui = await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: [join(rootDir, "src", "app", "charts.ts")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2020",
  minify: true,
  legalComments: "none",
  plugins: [stubZodLocales, clientSideEffectFree, stubUnusedZod],
  define: { __IWAC_VERSION__: JSON.stringify(pkg.version) },
  write: false,
  metafile: true,
});
if (process.env.IWAC_BUNDLE_ANALYZE === "1") console.log(await esbuild.analyzeMetafile(ui.metafile));
const uiScript = ui.outputFiles[0].text;
// The v2 Apps SDK and Zod's runtime validators are deliberately kept intact.
// Ship their minified code once, gzip-compressed inside the HTML, then expand it
// with the browser's standard streaming decoder. No network, eval, blob URL or
// CSP relaxation is needed: the decoded source becomes an ordinary inline
// script, under the same script-src unsafe-inline policy as the original UI.
// Base64 cannot contain a closing script tag, so embedded source cannot break
// out of its inert data element. Current MCP Apps hosts provide DecompressionStream.
const uiCompressed = gzipSync(uiScript, { level: 9 });
const uiBootstrap = `(async()=>{
  const root=document.getElementById("root");
  try {
    if(typeof DecompressionStream!=="function") throw new Error("This host does not support gzip decoding");
    const data=document.getElementById("iwac-chart-bundle");
    const bytes=Uint8Array.from(atob(data.textContent.trim()),c=>c.charCodeAt(0));
    const source=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    const script=document.createElement("script");
    script.textContent=source;
    document.body.appendChild(script);
    data.remove();
  } catch(error) {
    root.textContent="IWAC charts could not start in this host. The tool's text results remain available; try an updated app to view the chart.";
    root.setAttribute("role","alert");
    console.error("[iwac] chart startup failed",error);
  }
})()`;
const uiHtml = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>IWAC charts</title>
<style>
/* Colours mirror the IwacVisualizations Omeka module's resolved theme tokens
   (asset/js/iwac-theme.js FALLBACK_LIGHT / FALLBACK_DARK) so a chart rendered
   in Claude reads like the same chart on islam.zmo.de. The site's Public Sans
   cannot be fetched under the app CSP, so the stack degrades to system-ui —
   the module's own fallback chain, kept verbatim.

   Theming keys off [data-theme], which src/app/theme.ts stamps on <html> from
   the host's declared theme; the prefers-color-scheme block is only the
   fallback for a host that sends none. */
:root{color-scheme:light dark;--fg:#13161c;--muted:#66696e;--line:#ced1d6;--chip:#f7f5f3;--btn:#faf8f6;--track:#e8e4e0;--warn:#a33b12;--land:#e3ded8;--bubble:#ce4115}
@media (prefers-color-scheme:dark){:root{--fg:#e7e4df;--muted:#8a8580;--line:#352f28;--chip:#1a1510;--btn:#1a1510;--track:#2a231c;--warn:#ec8b6a;--land:#2b241d;--bubble:#ec653f}}
:root[data-theme=light]{color-scheme:light;--fg:#13161c;--muted:#66696e;--line:#ced1d6;--chip:#f7f5f3;--btn:#faf8f6;--track:#e8e4e0;--warn:#a33b12;--land:#e3ded8;--bubble:#ce4115}
:root[data-theme=dark]{color-scheme:dark;--fg:#e7e4df;--muted:#8a8580;--line:#352f28;--chip:#1a1510;--btn:#1a1510;--track:#2a231c;--warn:#ec8b6a;--land:#2b241d;--bubble:#ec653f}
*{box-sizing:border-box}
body{margin:0;padding:calc(14px + var(--safe-top,0px)) calc(14px + var(--safe-right,0px)) calc(14px + var(--safe-bottom,0px)) calc(14px + var(--safe-left,0px));font:14px/1.45 "Public Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:transparent}
h1{margin:0 0 2px;font-size:16px;font-weight:600;line-height:1.3}
.totals{margin:0 0 8px;color:var(--muted);font-size:13px}
.chips{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px}
.chip{background:var(--chip);border-radius:10px;padding:2px 8px;font-size:12px}
.chip.muted{color:var(--muted)}
/* Each chart scrolls in its own box (.plot), so a phone keeps the legend, the
   notes and the page itself in place. The min and max width come from the
   chart (src/app/svg.ts frame): it neither shrinks past legibility nor balloons.
   Panels stack at full width; .small (rings, gauges) sets them side by side. */
.chart{transition:opacity .15s}
[aria-busy=true] .chart{opacity:.45}
.plot{overflow-x:auto}
.panels{display:flex;flex-wrap:wrap;gap:22px 18px;align-items:flex-start}
.panels+.panels,.plot+.panels,.scroll+.panels,.pair-controls+.panels{margin-top:18px}
.panel{flex:1 1 100%;min-width:0}
.small>.panel{flex:0 1 224px}
@media (max-width:500px){.small>.panel{flex-basis:calc(50% - 9px)}}
details{margin-top:8px;font-size:13px}summary{cursor:pointer;width:fit-content}
.panel h2{margin:0 0 6px;font-size:13px;font-weight:600;color:var(--muted);overflow-wrap:anywhere}
svg{display:block;width:100%;height:auto}
.hit:hover>.row,.hit:focus-visible>.row{fill:var(--track)}
.grid{stroke:var(--line);stroke-width:1}
.tick{fill:var(--muted);font-size:11px}
.refline{stroke:var(--fg);stroke-width:1.2;stroke-dasharray:5 4;opacity:.55}
.reflbl{fill:var(--muted);font-size:11px;font-style:italic}
.barlbl{fill:var(--fg);font-size:11px;font-weight:600}
.lbl{fill:var(--fg)}
.big{fill:var(--fg);font-size:19px;font-weight:600}
.cell{fill:#fff;font-size:12px;font-weight:600;paint-order:stroke;stroke:rgba(0,0,0,.28);stroke-width:2.5px}
.cell.dim{font-weight:400;opacity:.85}
.val{font-size:11px;font-weight:600;pointer-events:none}
.track{fill:var(--track)}
.land{stroke:var(--line);stroke-width:.6}
.neighbour{stroke:var(--line);stroke-width:.6;opacity:.5}
.bubble{fill:var(--bubble);fill-opacity:.55;stroke:var(--bubble);stroke-width:.8}
.bubble:hover{fill-opacity:.85}
.link{stroke:var(--line);stroke-opacity:.85}
.node{stroke:var(--btn);stroke-width:1.2}
.node:hover{stroke:var(--fg)}
.hit{cursor:pointer}
.hit:not(g):hover{opacity:.78}
[data-key]{cursor:pointer}
[data-key]:focus-visible,button:focus-visible{outline:3px solid var(--fg);outline-offset:3px}
g[data-key]:focus-visible,rect[data-key]:focus-visible{outline-width:2px;outline-offset:-2px}
.scroll{overflow:auto;max-height:min(420px,var(--fit-h,420px))}table{border-collapse:collapse;font-size:12px}td,th{padding:5px 9px;border-bottom:1px solid var(--line);text-align:left}
.record{padding:10px 0;border-bottom:1px solid var(--line)}.record p{margin:4px 0;color:var(--muted)}.source{text-align:left}.source-text{white-space:pre-wrap;overflow-wrap:anywhere;max-height:min(620px,var(--fit-h,620px));overflow:auto;line-height:1.65}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid var(--line)}.citation{overflow-wrap:anywhere}
:root[data-display-mode=fullscreen] .scroll,:root[data-display-mode=fullscreen] .source-text{max-height:var(--fit-h,calc(100dvh - 200px));min-height:160px}
.legend{list-style:none;display:flex;flex-wrap:wrap;gap:10px;margin:8px 0 0;padding:0;font-size:12px}
.legend li{display:flex;align-items:center;gap:5px}
.swatch{width:10px;height:10px;border-radius:2px;display:inline-block}
.foot{margin:8px 0 0;color:var(--muted);font-size:12px}
.warn{margin:0 0 8px;color:var(--warn);font-size:12px}
.empty{color:var(--muted);padding:24px 0;text-align:center}
.actions{margin-top:12px;display:flex;flex-wrap:wrap;gap:6px}
button{font:inherit;font-size:13px;padding:5px 11px;border:1px solid var(--line);border-radius:6px;background:var(--btn);color:var(--fg);cursor:pointer}
select{font:inherit;font-size:13px;padding:4px 6px;max-width:100%;border:1px solid var(--line);border-radius:6px;background:var(--btn);color:var(--fg)}
fieldset{min-width:0;margin:0;border:1px solid var(--line);border-radius:6px;padding:4px 12px 10px;font-size:13px}fieldset label{display:inline-block;margin:4px 8px 4px 0}.pair-error{margin:0}
button[aria-disabled=true]{opacity:.6;cursor:default}
.pending{padding:10px 0}
/* Windows high contrast replaces author colours with a few system ones, which
   would turn every series the same colour and erase what a legend or heatmap
   says. Marks and swatches keep their palette; text, rules and focus rings
   take system colours so they stay legible on the forced background. */
@media (forced-colors:active){svg,.swatch{forced-color-adjust:none}.tick,.lbl,.barlbl,.big,.reflbl{fill:CanvasText}.grid,.refline,.land,.link,.neighbour{stroke:CanvasText}[data-key]:focus-visible,button:focus-visible{outline-color:Highlight}}
</style></head>
<body><div id="root"><p class="empty" role="status">Loading IWAC charts…</p></div><script id="iwac-chart-bundle" type="application/gzip">${uiCompressed.toString("base64")}</script><script>${uiBootstrap}</script></body></html>`;

// Report it: the UI is inlined into the server bundle as a string constant, so
// esbuild's own output summary hides it, and it is the one artifact whose size
// a new chart can quietly double. test/app.test.mjs enforces a hard
// budget; this line is so the number is visible while iterating.
console.log(`  ui resource   ${(Buffer.byteLength(uiHtml) / 1024).toFixed(1)}kb (self-contained HTML)`);
console.log(`  ui JavaScript ${(Buffer.byteLength(uiScript) / 1024).toFixed(1)}kb decoded; ${(uiCompressed.length / 1024).toFixed(1)}kb gzip`);

// --- Agent Skills ----------------------------------------------------------
// The repo's skill tree, inlined for the SDK's Skills extension (see
// src/tools/skills.ts for why it is served from the server at all). Same
// single-file constraint as the UI above: a .mcpb has no sibling assets to read
// at runtime.
//
// Loaded here through the SDK under the same `strict` the server uses, so a
// frontmatter or naming problem fails the build instead of shipping a server
// that serves no skill.
//
// This is content, not code, so esbuild's output summary would hide it exactly
// as it hides the UI string. Report it for the same reason: a new reference
// file is one `git add` away from doubling it.
const skills = collectSkills(rootDir);
const skillCatalogue = await SkillsExtension.load(memorySkillFiles(skills.files), { strict: true });
for (const skill of skillCatalogue.entries) {
  const kb = skill.resources.reduce((a, f) => a + f.size, 0) / 1024;
  console.log(`  skill         ${skill.frontmatter.name}: ${skill.resources.length} files, ${kb.toFixed(1)}kb`);
}

const pcaWorker = await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: [join(rootDir, "src", "pcaWorker.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: nodeTarget,
  write: false,
});

// The query encoder's worker, inlined the same way. It carries the tokenizer;
// onnxruntime-node stays external and is required at run time from the
// bundle's own location (src/encoderWorker.ts explains why).
const encoderWorker = await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: [join(rootDir, "src", "encoderWorker.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: nodeTarget,
  external: ["onnxruntime-node"],
  legalComments: "none",
  write: false,
});

await esbuild.build({
  absWorkingDir: rootDir,
  entryPoints: [join(rootDir, "src", "index.ts")],
  outfile: join(rootDir, "server", "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  // Derive the emitted target from the manifest runtime floor. Package engines,
  // release smoke tests and this target must describe the same Node baseline.
  target: nodeTarget,
  // No banner shebang: src/index.ts already starts with `#!/usr/bin/env node`,
  // and esbuild hoists the entry point's shebang to line 1 of the bundle.
  legalComments: "none",
  external: ["@duckdb/*", "onnxruntime-node"],
  // Same dead weight as in the UI build above, and the server bundle ships in
  // every .mcpb and every Docker image. The server declares its input schemas
  // with zod but never re-configures the locale, so the catalogues are as dead
  // here as they are in an iframe.
  plugins: [stubZodLocales],
  define: {
    __IWAC_PCA_WORKER__: JSON.stringify(pcaWorker.outputFiles[0].text),
    __IWAC_ENCODER_WORKER__: JSON.stringify(encoderWorker.outputFiles[0].text),
    __IWAC_VERSION__: JSON.stringify(pkg.version),
    __IWAC_UI_CHARTS__: JSON.stringify(uiHtml),
    __IWAC_SKILLS__: JSON.stringify(JSON.stringify(skills)),
  },
  logLevel: "info",
});
