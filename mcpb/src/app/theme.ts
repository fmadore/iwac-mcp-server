// Colour, theme and text helpers shared by every IWAC chart view.
//
// Split out of the original coverage.ts so the palette lives in exactly one
// place: it is copied from the IwacVisualizations Omeka module and drifts
// silently if the module's changes. See docs/mcp-apps-roadmap.md §7.

/**
 * The IWAC chart palette, mirrored from the IwacVisualizations Omeka module
 * (`asset/js/iwac-theme.js`: `[--primary, --secondary, ...PALETTE_REST.slice(1)]`)
 * so a country breakdown here is coloured the same way as the equivalent chart
 * on islam.zmo.de. Two sets, because the module resolves `--primary` /
 * `--secondary` per theme and the iframe cannot read the site's CSS variables:
 * slots 0-1 are the theme-dependent brand colours, the rest are the module's
 * hand-picked categorical hues, which already read well in both modes.
 */
const PALETTE_REST = [
  "#4a8c6f", "#c5504d", "#7c5295", "#d4a574", "#2c5f7c",
  "#8b6f47", "#5ba3a0", "#cc8963", "#4a8aab", "#a68e6d",
  "#d49b6a", "#6fb08e", "#9e7bb8", "#e0a88a", "#8e7cb8",
];
const BRAND = {
  light: ["#ce4115", "#394f68"],
  dark: ["#ec653f", "#708093"],
};

/** Endpoints of the sequential ramp used by heatmaps and gauges. */
const RAMP = {
  light: { from: "#f2ede8", to: "#ce4115" },
  dark: { from: "#241d17", to: "#ec653f" },
};

let dark = false;

/**
 * Adopt the host's declared theme. MCP hosts send `theme` in the initialize
 * handshake and again on every change, which is more reliable than
 * `prefers-color-scheme` inside a sandboxed iframe — the iframe inherits the
 * OS preference, not the host app's, and the two disagree whenever the user
 * has overridden the theme in Claude.
 */
export function setTheme(theme: string | undefined): void {
  dark = theme === "dark" || (theme === undefined && matchesDarkMedia());
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

function matchesDarkMedia(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}


/** Categorical colours, in the order series should consume them. */
export const palette = (): string[] => [...(dark ? BRAND.dark : BRAND.light), ...PALETTE_REST];


/**
 * The AI sentiment vocabularies are ORDINAL five-point French scales, not
 * unordered categories, so charting them needs a fixed order and a scale that
 * carries the ordering — alphabetical buckets in arbitrary hues would throw
 * away half of what the data says. Values outside these lists (a future
 * vocabulary change) fall back to the categorical palette and sort last.
 */
export const POLARITY_ORDER = [
  "Très positif",
  "Positif",
  "Neutre",
  "Négatif",
  "Très négatif",
  "Non applicable",
];

export const CENTRALITY_ORDER = ["Très central", "Central", "Secondaire", "Marginal", "Non abordé"];

export const SUBJECTIVITY_ORDER = [
  "Très objectif",
  "Plutôt objectif",
  "Mixte",
  "Plutôt subjectif",
  "Très subjectif",
];

/** Diverging green→red for polarity; sequential for centrality. */
const POLARITY_COLORS: Record<string, string> = {
  "Très positif": "#2f6b52",
  Positif: "#6fb08e",
  Neutre: "#a68e6d",
  Négatif: "#d4796f",
  "Très négatif": "#a83a2e",
  "Non applicable": "#9a9a9a",
};
const CENTRALITY_COLORS: Record<string, string> = {
  "Très central": "#ce4115",
  Central: "#e08a5f",
  Secondaire: "#c9a98d",
  Marginal: "#b8b3ac",
  "Non abordé": "#9a9a9a",
};
// Subjectivity runs factual → opinionated, so it gets its own sequential ramp
// rather than borrowing polarity's diverging one: objective is not "good".
const SUBJECTIVITY_COLORS: Record<string, string> = {
  "Très objectif": "#3d6b7d",
  "Plutôt objectif": "#7ba3b0",
  Mixte: "#c2b8a3",
  "Plutôt subjectif": "#d99a63",
  "Très subjectif": "#b5622a",
};

/** Sort keys by a known ordinal scale, leaving unknown values alphabetical at the end. */
export function orderBy(keys: string[], scale: string[]): string[] {
  const rank = (k: string): number => {
    const i = scale.indexOf(k);
    return i < 0 ? scale.length : i;
  };
  return [...keys].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "fr"));
}

/** Colour for an ordinal sentiment value, or undefined to use the palette. */
export function ordinalColor(label: string, scale: string[]): string | undefined {
  const table =
    scale === POLARITY_ORDER
      ? POLARITY_COLORS
      : scale === CENTRALITY_ORDER
        ? CENTRALITY_COLORS
        : scale === SUBJECTIVITY_ORDER
          ? SUBJECTIVITY_COLORS
          : null;
  return table?.[label];
}

const hex = (c: string): [number, number, number] => [
  Number.parseInt(c.slice(1, 3), 16),
  Number.parseInt(c.slice(3, 5), 16),
  Number.parseInt(c.slice(5, 7), 16),
];

/**
 * Sequential ramp position `t` in [0, 1]. Interpolated in plain sRGB: the
 * ramps below are short and low-chroma enough that the usual sRGB-blending
 * complaint (a muddy midpoint) does not show up, and a perceptual space would
 * cost more code than a heatmap legend is worth.
 */
export function ramp(t: number): string {
  const { from, to } = dark ? RAMP.dark : RAMP.light;
  const [r, g, b] = hex(from);
  const [r2, g2, b2] = hex(to);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const mix = (v: number, w: number): number => Math.round(v + (w - v) * clamped);
  return `rgb(${mix(r, r2)},${mix(g, g2)},${mix(b, b2)})`;
}

// -----------------------------------------------------------------------------
// Size
// -----------------------------------------------------------------------------

/** Width figures are drawn at when nothing is known about the page, and for exports. */
export const DEFAULT_WIDTH = 900;
let available = DEFAULT_WIDTH;

/** Adopt the page's inner width, in CSS pixels (0 or unknown: the default). */
export function setChartWidth(px: number): void {
  available = px > 0 ? px : DEFAULT_WIDTH;
}

/**
 * Drawing width for a chart that can reflow. Charts with text are laid out FOR
 * the page rather than scaled to it, so an 11-unit label is 11 px on a phone
 * and in fullscreen alike.
 */
export const chartWidth = (max: number): number => Math.round(Math.max(280, Math.min(max, available)));

// -----------------------------------------------------------------------------
// Text
// -----------------------------------------------------------------------------

/** Escape for both text nodes and attribute values (quotes included). */
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Thousands separators, without depending on the iframe's locale — that is the
 * HOST's locale, not the corpus's, and would render a francophone collection's
 * counts as "12,287".
 *
 * The separator is U+202F NARROW NO-BREAK SPACE: the French convention these
 * charts should follow, and no-break so a count never wraps mid-number inside
 * an SVG label. Exported so tests can assert it without a lookalike literal.
 */
export const THOUSANDS_SEP = " ";

export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const digits = Math.round(Math.abs(n)).toString();
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += THOUSANDS_SEP;
    out += digits[i];
  }
  return neg ? `-${out}` : out;
}

/** Fixed-precision float that drops a trailing ".0". */
export function fmtNum(n: number, places = 2): string {
  if (!Number.isFinite(n)) return "—";
  return Number.parseFloat(n.toFixed(places)).toString();
}

export const fmtPct = (t: number): string => `${fmtNum(t * 100, 1)}%`;

/**
 * A share already on the 0..100 scale (the normalised temporal, lunar and
 * research charts). Two places under 1% and one above, trailing zeros dropped:
 * an axis whose peak is 1.6% must read 0.4/0.8/1.2/1.6, not 0/0/1/1/1, and a
 * tooltip must keep its decimals and its % sign.
 */
export function fmtShare(v: number): string {
  if (!Number.isFinite(v)) return "—";
  return `${fmtNum(v, Math.abs(v) < 1 ? 2 : 1)}%`;
}

/** First letter upper-cased: view titles start with a subset or field name. */
export const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

let ruler: CanvasRenderingContext2D | null | undefined;

/**
 * Measure labels in the font the page really uses. The stack ends in the
 * reader's system font, and those differ by a fifth in width: room estimated
 * for one cut labels off in another. Call before drawing, as the font can
 * change with the host's styles.
 */
export function measureText(): void {
  ruler ??= document.createElement("canvas").getContext?.("2d") ?? null;
  if (ruler) ruler.font = `11px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
}

/**
 * Width of a label in viewBox units, with a little to spare for the few drawn
 * in semibold. Without a canvas (the unit tests) it is estimated by character
 * class: counting characters alone would clip "Ouagadougou" and leave room to
 * spare after "Lilli".
 */
export function textWidth(s: string, size = 11): number {
  if (ruler) return (ruler.measureText(s).width * 1.05 * size) / 11;
  let w = 0;
  for (const c of s) w += /[iljtfrI.,'’:;|()\-·\s]/.test(c) ? 3.8 : /[mwMW@%—…↔]/.test(c) ? 9.6 : /\p{Lu}/u.test(c) ? 7.6 : 6.3;
  return (w * size) / 11;
}

/** Truncate to a width rather than a character count. */
export function fit(s: string, width: number, size = 11): string {
  if (textWidth(s, size) <= width) return s;
  let out = s;
  while (out.length > 1 && textWidth(`${out}…`, size) > width) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

/** Truncate for an axis label, keeping the ellipsis inside the budget. */
export function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
}
