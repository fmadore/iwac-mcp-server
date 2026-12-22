// The page chrome every IWAC chart view shares, plus the view contract itself.
//
// A view is a pure function from a tool payload to a {title, body, notes,
// actions} description. It never touches the DOM directly: charts.ts renders
// the description and wires the actions. That keeps views testable in Node
// (no DOM) and keeps the click/disable/error-recovery dance in one place
// instead of once per chart.
import { esc } from "./theme.js";

/**
 * Every UI-bearing tool tags its payload with `view`, and that tag is what
 * charts.ts dispatches on.
 *
 * The obvious alternative — reading the tool name from the host — does not
 * work: `ontoolresult` receives a bare CallToolResult with no tool name, and
 * `getHostContext().toolInfo` describes only the ONE call that instantiated
 * the app, not the later ones the app makes itself via `callServerTool`. A tag
 * that travels with the payload covers both paths identically, survives hosts
 * that strip unknown `_meta`, and doubles as a discriminant for any
 * programmatic client reading `structuredContent`.
 */
export type { BasePayload } from "../viewContract.js";
import type { BasePayload } from "../viewContract.js";

/**
 * View-local UI state — which of several readings of the SAME payload is on
 * screen (matrix or network, ranking or timeline).
 *
 * Kept out of the tool arguments deliberately: how a result is drawn is not
 * something the server should be asked about, and re-calling a tool to change
 * a rendering would burn a round trip to get an identical payload back.
 * charts.ts owns the bag and discards it when the view changes, so a key set
 * by one chart cannot leak into another.
 */
export type ViewOptions = Record<string, unknown>;

export interface ViewContext {
  /** Call a server tool and render whatever payload comes back. */
  run(name: string, args: Record<string, unknown>): Promise<void>;
  /** Re-render the current payload with one view option changed. No round trip. */
  setOption(key: string, value: unknown): void;
  /** Whether the host advertised `downloadFile`; actions gate themselves on it. */
  canDownload: boolean;
  /** Hand the user a file (CSV export). */
  download(filename: string, mimeType: string, text: string): Promise<void>;
  /** Whether the host advertised `openLinks`. */
  canOpenLink: boolean;
  openLink(url: string): Promise<void>;
}

export interface Action {
  id: string;
  label: string;
  /** Label shown while `run` is in flight. */
  busyLabel?: string;
  /** Host operation required by this action; hide it when unavailable. */
  capability?: "download" | "openLink";
  run(ctx: ViewContext): Promise<void> | void;
}

export interface ViewResult {
  title: string;
  /** Language of a title that comes from the collection, "" when unknown. */
  titleLang?: string;
  /** One line under the title: totals, counts, the shape of the answer. */
  subtitle?: string;
  /** Rendered as filter chips; null/undefined/"" entries are dropped. */
  chips?: Record<string, unknown>;
  /** The chart itself (SVG plus any legend). */
  body: string;
  /** Caveats — undated items, coverage limits, capped top-N. */
  notes?: (string | undefined | null | false)[];
  actions?: Action[];
  /** A chart mark was clicked, or activated from the keyboard or by a view tool. */
  onMark?(key: string, key2: string | undefined, ctx: ViewContext): void;
  /** Attach listeners for controls that are not chart marks (forms, record lists). */
  wire?(root: HTMLElement, ctx: ViewContext): void;
}

/**
 * A renderer for one payload shape. `P` defaults to the untrusted envelope;
 * the registry in views/index.ts binds each view tag to its contract type, so
 * a view receives its own payload interface instead of casting from this one.
 */
export type View<P = BasePayload> = (payload: P, options: ViewOptions) => ViewResult;

/** A payload's filters without the ones that were not set, as tool arguments. */
export const activeFilters = (filters: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(filters ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== ""));

/** Filters as readable "field: value" phrases, exact terms spelled out. */
export function describeFilters(values: Record<string, unknown> | undefined): string[] {
  return Object.entries(activeFilters(values)).filter(([, v]) => v !== false).flatMap(([key, value]) =>
    key === "exact" && value && typeof value === "object"
      ? Object.entries(value).map(([field, terms]) => [
          `exact.${field}`,
          Array.isArray(terms) ? terms.join(" AND ") : String(terms),
        ])
      : [[key, Array.isArray(value) ? value.join(" OR ") : typeof value === "object" ? JSON.stringify(value) : value]],
  ).map(([k, v]) => `${k}: ${v}`);
}

/** Filter chips; renders a muted placeholder if there are none. */
export function chips(values: Record<string, unknown> | undefined): string {
  const display = describeFilters(values);
  if (!display.length) return '<span class="chip muted">no filters</span>';
  return display.map((d) => `<span class="chip">${esc(d)}</span>`).join("");
}

/**
 * The in-flight state between the model's tool call and its result: what is
 * being computed and over which filters, so the frame is not a bare "Loading"
 * line for the seconds an aggregate takes. Workbench calls nest their filters
 * under `selection`; they are lifted out so the chips read like the chart's.
 */
export function pending(tool: string | undefined, args: Record<string, unknown> | undefined): string {
  const { selection, ...rest } = args ?? {};
  const filters =
    selection && typeof selection === "object" && !Array.isArray(selection) ? { ...rest, ...selection } : args;
  const what = tool?.replace(/^(?:get|search|list)_/, "").replaceAll("_", " ");
  return `<div class="pending" role="status"><p class="totals">${esc(
    what ? `Computing ${what}…` : "Computing the result…",
  )}</p><div class="chips">${chips(filters)}</div></div>`;
}

/** The empty state — a real sentence, not a blank panel. */
export const empty = (message: string): string => `<p class="empty">${esc(message)}</p>`;

/**
 * Captioned charts. By default each takes the full width, one above the other;
 * `small` sets rings and gauges side by side.
 */
export function panels(items: { title: string; body: string }[], size?: "small"): string {
  const drawn = items.filter((p) => p.body);
  if (!drawn.length) return "";
  return `<div class="panels${size ? ` ${size}` : ""}">${drawn
    .map((p) => `<div class="panel"><h2>${esc(p.title)}</h2>${p.body}</div>`)
    .join("")}</div>`;
}

/**
 * A CSV cell. Quotes anything containing a delimiter, quote or newline, and
 * prefixes the formula-injection characters so a spreadsheet treats an
 * exported title like `=cmd` as text. A number is never such a formula: a
 * negative longitude or component has to stay a number.
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export const csv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
