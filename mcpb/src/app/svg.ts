// The SVG chart kernel: hand-rolled primitives, no charting library.
//
// MCP App resources render under a deny-by-default CSP, so nothing can be
// fetched — not ECharts, not a stylesheet, not a font. Every primitive here
// returns a self-contained `<svg>` STRING, which the views concatenate into the
// page. That keeps each chart a pure function of its data (trivially testable
// in Node with no DOM) and keeps the shared app bundle small: the whole kernel
// is a few kb, against ~1 MB for an inlined ECharts.
//
// The vocabulary deliberately mirrors the subset of the IwacVisualizations
// module's `C.*` helpers that survives the CSP, so a chart here and the same
// chart on islam.zmo.de stay recognisably related.
//
// Interactivity convention: clickable marks carry `data-key` (and sometimes
// `data-key2`). charts.ts listens once on the page and hands the activated
// mark's keys to the view's `onMark`; the view tools find marks by the same
// attributes.
import { chartWidth, clip, esc, fit, fmtInt, fmtNum, palette, ramp, textWidth } from "./theme.js";
import { axisTicks } from "./timeAxis.js";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Frame {
  /** viewBox width. Charts with text default to the page's own width, so a unit
   * is a pixel; maps and scatters keep one shape and scale. */
  width?: number;
  height?: number;
  /**
   * CSS min-width, below which the chart scrolls inside its own box instead of
   * shrinking. Defaults to 80% of the drawing width, which keeps 11-unit text
   * near 9 px; a chart with no text can set it lower.
   */
  minWidth?: number;
  ariaLabel: string;
  /** Width of the row labels (a `.stay` group) that keep their place while the
   * rest (`.slide`) scrolls beneath them; see `holdLabels`. */
  stay?: number;
}

/** Largest enlargement: a small chart must not balloon in a wide frame. */
const MAX_SCALE = 1.15;

const PAD = { top: 16, right: 10, bottom: 34, left: 52 };

/**
 * Wrap chart body markup in a sized, labelled `<svg>`. A chart with clickable
 * marks is a `group`, not an `img`: children of `img` are presentational in
 * ARIA, so the focusable buttons the shell makes of its marks would go
 * unannounced. Static charts stay `img`. The `.plot` box is what scrolls when
 * the chart is wider than the page, so its legend and notes stay in view.
 */
export function frame(body: string, f: Frame): string {
  const w = f.width ?? 900;
  const h = f.height ?? 300;
  const min = f.minWidth ?? Math.round(w * 0.8);
  const role = body.includes(' data-key="') ? "group" : "img";
  return (
    `<div class="plot"${f.stay ? ` style="scroll-padding-left:${f.stay}px"` : ""}><svg viewBox="0 0 ${w} ${h}" role="${role}" aria-label="${esc(f.ariaLabel)}" ` +
    `style="min-width:${min}px;max-width:${Math.round(w * MAX_SCALE)}px">${body}</svg></div>`
  );
}

/**
 * Keep a wide matrix's row labels in view while it scrolls: they move with the
 * box, and the cells passing under them are clipped, because the page's own
 * background is the host's and unknown, so nothing here could cover them.
 */
export function holdLabels(plot: Element): void {
  const svg = plot.querySelector("svg");
  const labels = plot.querySelector<SVGGElement>(".stay");
  const body = plot.querySelector<SVGGElement>(".slide");
  if (!svg || !labels || !body) return;
  const drawn = Number(svg.getAttribute("viewBox")?.split(" ")[2]) || 1;
  const by = plot.scrollLeft * (drawn / (svg.clientWidth || drawn));
  labels.style.transform = by ? `translateX(${by}px)` : "";
  body.style.clipPath = by ? `inset(0 0 0 ${by}px)` : "";
}

const n = (v: number): string => (Math.round(v * 10) / 10).toString();

/**
 * The attributes that make a mark clickable: `data-key` / `data-key2`, which
 * the page's one listener reads, and `class="hit"` for the pointer cursor and
 * hover. One builder, so no primitive can write one without the other.
 */
function hit(key: string, key2?: string, cls?: string): string {
  return (
    ` class="${cls ? `${cls} ` : ""}hit" data-key="${esc(key)}"` +
    (key2 === undefined ? "" : ` data-key2="${esc(key2)}"`)
  );
}

/**
 * Axis ticks at 1/2/2.5/5×10ⁿ, and the rounded-up maximum they imply. Charts
 * scale to that maximum rather than to the raw peak, so the top gridline is a
 * round number instead of "12 287".
 *
 * 2.5 earns its place in the ladder: without it a peak of 97 rounds to a step
 * of 50 and the axis degenerates to 0/50/100, where 0/25/50/75/100 reads the
 * intermediate values far better.
 *
 * `integer` is for counts: a peak of 1 stepped by 0.25 would otherwise print
 * 0, 0, 1, 1, 1 once rounded.
 */
export function ticks(peak: number, count = 4, integer = false): { max: number; values: number[] } {
  if (!(peak > 0)) return { max: 1, values: [0, 1] };
  const rough = integer ? Math.max(1, peak / count) : peak / count;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough && (!integer || Number.isInteger(s))) ?? 10 * mag;
  const max = Math.ceil(peak / step) * step;
  const values: number[] = [];
  for (let v = 0; v <= max + step / 2; v += step) values.push(Math.round(v * 1e6) / 1e6);
  return { max, values };
}

/** Horizontal gridlines + left-hand value labels; a label that would repeat the
 * one below it (a rounding format) is left out. */
function yAxis(max: number, values: number[], plot: Box, fmt: (v: number) => string): string {
  return values
    .map((v, i) => {
      const y = plot.y + plot.h - (v / max) * plot.h;
      const label = fmt(v);
      return (
        `<line x1="${n(plot.x)}" x2="${n(plot.x + plot.w)}" y1="${n(y)}" y2="${n(y)}" class="grid"/>` +
        (i > 0 && label === fmt(values[i - 1] ?? 0)
          ? ""
          : `<text x="${n(plot.x - 8)}" y="${n(y + 4)}" class="tick" text-anchor="end">${esc(label)}</text>`)
      );
    })
    .join("");
}

/** Year and month labels along the bottom, thinned and fitted to never overlap. */
function xAxis(categories: string[], plot: Box, baseline: number): string {
  const step = plot.w / categories.length;
  const maxTicks = Math.max(2, Math.floor(plot.w / 52));
  const room = step * Math.max(1, Math.ceil(categories.length / maxTicks)) - 4;
  return axisTicks(categories, maxTicks)
    .map((c, i) =>
      c
        ? `<text x="${n(plot.x + i * step + step / 2)}" y="${n(baseline)}" class="tick" text-anchor="middle">${esc(fit(c, Math.max(30, room)))}</text>`
        : "",
    )
    .join("");
}

export interface Series {
  label: string;
  /** One value per category; missing entries count as 0. */
  values: number[];
  color?: string;
}

export interface ColumnOptions extends Partial<Frame> {
  categories: string[];
  series: Series[];
  mode?: "stacked" | "grouped";
  /** Formats the y-axis labels and tooltips. */
  format?: (v: number) => string;
  /** Emitted as `data-key` on every bar, for delegated click handling. */
  clickable?: boolean;
  /** Top of the scale, for panels that must share one axis. */
  peak?: number;
  /**
   * A dashed horizontal baseline with a label — for the charts whose whole
   * question is "which bars are above the line?". Drawn under the bars so it
   * never obscures a value, labelled in the margin so no bar covers the label,
   * and folded into the peak so a reference above every bar is still visible.
   */
  reference?: { value: number; label: string };
  /**
   * Direct value labels above the bars, by category index. Selective by design:
   * a number on every bar is noise, but the two or three that carry the finding
   * should not need a hover to read.
   */
  labelled?: Set<number>;
  /**
   * Axis text, when it must be shorter than the category name. `categories`
   * still supplies the tooltip and the accessible name, so shortening the axis
   * never costs the full label — it just stops long names colliding. Same
   * length and order as `categories`. Given, every one is printed: named
   * categories cannot be thinned like years, so they slant when space is short.
   */
  axisLabels?: string[];
}

/**
 * Vertical bars — the workhorse. `stacked` sums the series per category (one
 * column, bands within it); `grouped` puts them side by side.
 */
export function columns(o: ColumnOptions): string {
  const { categories, series } = o;
  const height = o.height ?? 300;
  const fmt = o.format ?? fmtInt;
  const mode = o.mode ?? "stacked";
  if (!categories.length || !series.length) return "";

  const sides = PAD.left + (o.reference ? textWidth(o.reference.label) + 10 : PAD.right);
  // Never so many bars that one falls under a pixel: past that the chart is
  // wider than the page and scrolls.
  const width =
    o.width ?? Math.ceil(Math.max(chartWidth(1100), sides + categories.length * (mode === "grouped" ? 2 * series.length + 1 : 1)));
  const longest = Math.max(0, ...(o.axisLabels ?? []).map((l) => textWidth(l)));
  const slanted = longest > (width - sides) / categories.length - 4;
  const bottom = slanted ? Math.ceil(longest * Math.SQRT1_2) + 20 : PAD.bottom;
  const plot: Box = {
    x: PAD.left,
    y: PAD.top,
    w: width - sides,
    h: height - PAD.top - bottom,
  };
  const rawPeak =
    mode === "stacked"
      ? Math.max(...categories.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0)))
      : Math.max(...series.flatMap((s) => s.values.map((v) => v || 0)));
  // A reference line above every bar would otherwise be clipped off the top.
  const peak = Math.max(rawPeak, o.reference?.value ?? 0, o.peak ?? 0);
  const scale = ticks(peak, 4, !o.format);

  const colors = palette();
  const step = plot.w / categories.length;
  const slot = Math.max(1, Math.min(step * 0.78, mode === "grouped" ? 40 * series.length : 40));
  const barW = mode === "grouped" ? slot / series.length : slot;

  const bars: string[] = [];
  categories.forEach((cat, i) => {
    const left = plot.x + i * step + (step - slot) / 2;
    let stackY = plot.y + plot.h;
    series.forEach((s, si) => {
      const v = s.values[i] || 0;
      if (!v) return;
      const h = (v / scale.max) * plot.h;
      const x = mode === "grouped" ? left + si * barW : left;
      if (mode !== "grouped") stackY -= h;
      const y = mode === "grouped" ? plot.y + plot.h - h : stackY;
      const title = series.length > 1 ? `${cat} · ${s.label}: ${fmt(v)}` : `${cat}: ${fmt(v)}`;
      bars.push(
        `<rect x="${n(x)}" y="${n(y)}" width="${n(Math.max(1, barW - (mode === "grouped" ? 1 : 0)))}" height="${n(h)}" ` +
          `fill="${s.color ?? colors[si % colors.length]}" rx="1"${o.clickable ? hit(cat, s.label) : ""}>` +
            `<title>${esc(title)}</title></rect>`,
      );
    });
  });

  // Drawn between the gridlines and the bars: visible against the plot, never
  // over a value.
  let refMarkup = "";
  if (o.reference) {
    const y = plot.y + plot.h - (o.reference.value / scale.max) * plot.h;
    refMarkup =
      `<line x1="${n(plot.x)}" x2="${n(plot.x + plot.w)}" y1="${n(y)}" y2="${n(y)}" class="refline"/>` +
      `<text x="${n(plot.x + plot.w + 6)}" y="${n(y + 4)}" class="reflbl">${esc(o.reference.label)}</text>`;
  }

  // Where the last label ended, so that on a narrow page two neighbours of the
  // same height do not run together: the second gives way, its tooltip stays.
  let last = { right: 0, y: 0 };
  const directLabels = o.labelled
    ? categories
        .map((_cat, i) => {
          if (!o.labelled?.has(i)) return "";
          const total = series.reduce((a, s) => a + (s.values[i] || 0), 0);
          if (!total) return "";
          const y = plot.y + plot.h - (total / scale.max) * plot.h;
          const half = textWidth(fmt(total)) / 2;
          const x = plot.x + i * step + step / 2;
          if (x - half < last.right && Math.abs(y - last.y) < 12) return "";
          last = { right: x + half, y };
          return (
            `<text x="${n(x)}" y="${n(y - 5)}" class="barlbl" ` +
            `text-anchor="middle">${esc(fmt(total))}</text>`
          );
        })
        .join("")
    : "";

  return frame(
    yAxis(scale.max, scale.values, plot, fmt) +
      refMarkup +
      bars.join("") +
      directLabels +
      (o.axisLabels
        ? o.axisLabels
            .map((l, i) => {
              const x = n(plot.x + i * step + step / 2 + (slanted ? 4 : 0));
              const y = n(plot.y + plot.h + (slanted ? 14 : 20));
              return `<text x="${x}" y="${y}" class="tick" text-anchor="${slanted ? "end" : "middle"}"${slanted ? ` transform="rotate(-45 ${x} ${y})"` : ""}>${esc(l)}</text>`;
            })
            .join("")
        : xAxis(categories, plot, plot.y + plot.h + 20)),
    { width, height, minWidth: o.minWidth, ariaLabel: o.ariaLabel ?? "Bar chart" },
  );
}

/** Single-series convenience wrapper over {@link columns}. */
export function bar(o: Omit<ColumnOptions, "series" | "mode"> & { values: number[]; label?: string }): string {
  return columns({ ...o, series: [{ label: o.label ?? "count", values: o.values }], mode: "stacked" });
}

/** Multi-series convenience wrapper over {@link columns}. */
export function stackedBar(o: ColumnOptions): string {
  return columns({ ...o, mode: "stacked" });
}

export interface RankItem {
  key?: string;
  label: string;
  value: number;
  /** Optional right-hand annotation (e.g. a date range). */
  note?: string;
  color?: string;
}

export interface HorizontalBarOptions extends Partial<Frame> {
  items: RankItem[];
  format?: (v: number) => string;
  clickable?: boolean;
  /** Widest the label gutter may grow, in viewBox units. It takes only what the
   * longest label needs. */
  gutter?: number;
  rowHeight?: number;
}

/** The label gutter: as wide as the longest label, up to `max` or 45% of the chart. */
const gutterFor = (labels: string[], max: number, width = Number.POSITIVE_INFINITY): number =>
  Math.min(max, Math.round(width * 0.45), Math.ceil(Math.max(...labels.map((l) => textWidth(l)))) + 16);

/**
 * One row of a labelled chart as a single mark. The whole band is the target,
 * label and value included, because the shortest bars are the ones a pointer
 * misses. The transparent rect is what catches a click between the parts.
 */
function row(attrs: string, title: string, y: number, width: number, height: number, body: string): string {
  return (
    `<g${attrs}><title>${esc(title)}</title>` +
    `<rect x="0" y="${n(y)}" width="${width}" height="${height}" class="row" fill="transparent"/>${body}</g>`
  );
}

/**
 * Ranked horizontal bars: labels in a left gutter, value at the bar's end. One
 * measure, so one hue: a colour per bar would read as a legend that is missing.
 */
export function horizontalBar(o: HorizontalBarOptions): string {
  const items = o.items;
  if (!items.length) return "";
  const fmt = o.format ?? fmtInt;
  const rowH = o.rowHeight ?? 22;
  const width = o.width ?? chartWidth(780);
  const gutter = gutterFor(items.map((i) => i.label), o.gutter ?? 230, width);
  const height = o.height ?? items.length * rowH + 16;
  const right = Math.ceil(Math.max(...items.map((i) => textWidth(fmt(i.value))))) + 14;
  const plotW = width - gutter - right;
  const peak = Math.max(...items.map((i) => i.value)) || 1;
  const [hue] = palette();

  const rows = items
    .map((it, i) => {
      const y = 8 + i * rowH;
      const w = Math.max(1, (it.value / peak) * plotW);
      const base = n(y + rowH / 2 + 4);
      return row(
        o.clickable ? hit(it.key ?? it.label) : "",
        `${it.label}: ${fmt(it.value)}${it.note ? ` (${it.note})` : ""}`,
        y,
        width,
        rowH,
        `<text x="${gutter - 8}" y="${base}" class="tick lbl" text-anchor="end">${esc(fit(it.label, gutter - 14))}</text>` +
          `<rect x="${gutter}" y="${n(y + 3)}" width="${n(w)}" height="${n(rowH - 7)}" rx="1" fill="${it.color ?? hue}"/>` +
          `<text x="${n(gutter + w + 6)}" y="${base}" class="tick">${esc(fmt(it.value))}</text>`,
      );
    })
    .join("");

  return frame(rows, { width, height, minWidth: o.minWidth, ariaLabel: o.ariaLabel ?? "Ranked bar chart" });
}

export interface PairedBarOptions extends Partial<Frame> {
  categories: string[];
  series: Series[];
  format?: (v: number) => string;
  gutter?: number;
}

/**
 * Several series per category as horizontal bars. Names of newspapers or topics
 * have a gutter to be read in here; under vertical columns they collide.
 */
export function pairedBars(o: PairedBarOptions): string {
  const { categories, series } = o;
  if (!categories.length || !series.length) return "";
  const fmt = o.format ?? fmtInt;
  const width = o.width ?? chartWidth(780);
  const bar = 12;
  const rowH = bar * series.length + 10;
  const values = series.flatMap((s) => s.values.map((v) => v || 0));
  const gutter = gutterFor(categories, o.gutter ?? 270, width);
  const right = Math.ceil(Math.max(...values.map((v) => textWidth(fmt(v))))) + 14;
  const plotW = width - gutter - right;
  const peak = Math.max(...values) || 1;
  const colors = palette();

  const rows = categories
    .map((c, i) => {
      const y = 6 + i * rowH;
      return (
        `<text x="${gutter - 8}" y="${n(y + rowH / 2 + 4)}" class="tick lbl" text-anchor="end">${esc(fit(c, gutter - 14))}<title>${esc(c)}</title></text>` +
        series
          .map((s, si) => {
            const v = s.values[i] || 0;
            const top = y + 5 + si * bar;
            const w = v ? Math.max(1, (v / peak) * plotW) : 0;
            return row(
              "",
              `${c} · ${s.label}: ${fmt(v)}`,
              top,
              width,
              bar,
              `<rect x="${gutter}" y="${n(top)}" width="${n(w)}" height="${bar - 2}" rx="1" fill="${s.color ?? colors[si % colors.length]}"/>` +
                `<text x="${n(gutter + w + 6)}" y="${n(top + 9)}" class="tick">${esc(fmt(v))}</text>`,
            );
          })
          .join("")
      );
    })
    .join("");

  return frame(rows, {
    width,
    height: categories.length * rowH + 12,
    minWidth: o.minWidth,
    ariaLabel: o.ariaLabel ?? "Paired bar chart",
  });
}

export interface GanttRow {
  key?: string;
  label: string;
  start: number;
  end: number;
  /** Drives bar thickness — e.g. how many issues fall inside the run. */
  weight?: number;
  note?: string;
}

export interface GanttOptions extends Partial<Frame> {
  rows: GanttRow[];
  gutter?: number;
  rowHeight?: number;
  clickable?: boolean;
}

/**
 * Runs on a shared numeric (year) axis. Bar thickness encodes `weight`, which
 * is how a run of 695 issues reads differently from a run of 12 across the same
 * span — the span alone would draw them identically.
 */
export function gantt(o: GanttOptions): string {
  const rows = o.rows;
  if (!rows.length) return "";
  const rowH = o.rowHeight ?? 20;
  const width = o.width ?? chartWidth(1000);
  const gutter = gutterFor(rows.map((r) => r.label), o.gutter ?? 230, width);
  const height = o.height ?? rows.length * rowH + 34;
  const plot: Box = { x: gutter, y: 8, w: width - gutter - 16, h: rows.length * rowH };

  const lo = Math.min(...rows.map((r) => r.start));
  const hi = Math.max(...rows.map((r) => r.end));
  const span = Math.max(1, hi - lo);
  const at = (year: number): number => plot.x + ((year - lo) / span) * plot.w;

  const maxWeight = Math.max(1, ...rows.map((r) => r.weight ?? 1));
  const [hue] = palette();

  // Decade gridlines, as many as have room for their label.
  const stepYears = Math.max(1, Math.ceil(span / Math.max(2, Math.min(12, plot.w / 44)) / 10) * 10);
  const grid: string[] = [];
  for (let y = Math.ceil(lo / stepYears) * stepYears; y <= hi; y += stepYears) {
    grid.push(
      `<line x1="${n(at(y))}" x2="${n(at(y))}" y1="${plot.y}" y2="${n(plot.y + plot.h)}" class="grid"/>` +
        `<text x="${n(at(y))}" y="${n(plot.y + plot.h + 18)}" class="tick" text-anchor="middle">${y}</text>`,
    );
  }

  const bars = rows
    .map((r, i) => {
      const y = plot.y + i * rowH;
      const thick = 4 + ((rowH - 10) * Math.sqrt(r.weight ?? 1)) / Math.sqrt(maxWeight);
      const x1 = at(r.start);
      const x2 = at(r.end);
      const span1 = Math.max(2, x2 - x1);
      const label = `${r.label}: ${r.start}–${r.end}${r.weight ? ` · ${fmtInt(r.weight)} issues` : ""}`;
      return row(
        o.clickable ? hit(r.key ?? r.label) : "",
        `${label}${r.note ? ` — ${r.note}` : ""}`,
        y,
        width,
        rowH,
        `<text x="${gutter - 8}" y="${n(y + rowH / 2 + 4)}" class="tick lbl" text-anchor="end">${esc(fit(r.label, gutter - 14))}</text>` +
          `<rect x="${n(x1)}" y="${n(y + (rowH - thick) / 2)}" width="${n(span1)}" height="${n(thick)}" rx="${n(Math.min(3, thick / 2))}" fill="${hue}"/>`,
      );
    })
    .join("");

  return frame(grid.join("") + bars, {
    width,
    height,
    minWidth: o.minWidth,
    ariaLabel: o.ariaLabel ?? "Publication runs over time",
  });
}

export interface Slice {
  label: string;
  value: number;
  color?: string;
}

export interface DonutOptions extends Partial<Frame> {
  slices: Slice[];
  /** Big number in the hole; defaults to the total. */
  centerValue?: string;
  centerLabel?: string;
  size?: number;
}

/**
 * Ring chart. Every non-zero slice is drawn, however thin; the legend and the
 * tooltips carry the small ones.
 */
export function donut(o: DonutOptions): string {
  const total = o.slices.reduce((a, s) => a + s.value, 0);
  if (total <= 0) return "";
  const size = o.size ?? 190;
  const r = size / 2 - 6;
  const inner = r * 0.62;
  const cx = size / 2;
  const cy = size / 2;
  const colors = palette();

  let angle = -Math.PI / 2;
  const arcs = o.slices
    .filter((s) => s.value > 0)
    .map((s, i) => {
      const sweep = (s.value / total) * Math.PI * 2;
      const a0 = angle;
      angle += sweep;
      const a1 = angle;
      const large = sweep > Math.PI ? 1 : 0;
      const p = (rad: number, ang: number) => `${n(cx + rad * Math.cos(ang))} ${n(cy + rad * Math.sin(ang))}`;
      const circle = (rad: number) =>
        `M ${n(cx - rad)} ${cy} a ${n(rad)} ${n(rad)} 0 1 0 ${n(2 * rad)} 0 a ${n(rad)} ${n(rad)} 0 1 0 ${n(-2 * rad)} 0 Z`;
      // An arc whose two ends round to the same point draws nothing, so a slice
      // that (nearly) closes the ring is drawn as one: two circles, the inner a hole.
      const d =
        sweep > Math.PI * 2 - 0.01
          ? `${circle(r)} ${circle(inner)}`
          : `M ${p(r, a0)} A ${n(r)} ${n(r)} 0 ${large} 1 ${p(r, a1)} ` +
            `L ${p(inner, a1)} A ${n(inner)} ${n(inner)} 0 ${large} 0 ${p(inner, a0)} Z`;
      return (
        `<path d="${d}" fill-rule="evenodd" fill="${s.color ?? colors[i % colors.length]}">` +
        `<title>${esc(s.label)}: ${fmtInt(s.value)} (${fmtNum((s.value / total) * 100, 1)}%)</title></path>`
      );
    })
    .join("");

  const center =
    `<text x="${cx}" y="${cy + (o.centerLabel ? 0 : 6)}" text-anchor="middle" class="big">${esc(o.centerValue ?? fmtInt(total))}</text>` +
    (o.centerLabel
      ? `<text x="${cx}" y="${cy + 17}" text-anchor="middle" class="tick">${esc(o.centerLabel)}</text>`
      : "");

  return frame(arcs + center, {
    width: size,
    height: size,
    minWidth: o.minWidth ?? 130,
    ariaLabel: o.ariaLabel ?? "Donut chart",
  });
}

/**
 * Squarified treemap layout (Bruls, Huizing & van Wijk 2000). Returns one box
 * per input value, in input order, laid out to keep cells close to square.
 */
// biome-ignore-start lint/style/noNonNullAssertion: layout geometry; every index is a position in `values`, `area` or `out` (all one length) or taken from `order`, a permutation of those positions, so a guard per read would only add bundle bytes.
export function squarify(values: number[], rect: Box): Box[] {
  const out: Box[] = values.map(() => ({ x: rect.x, y: rect.y, w: 0, h: 0 }));
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  if (total <= 0 || rect.w <= 0 || rect.h <= 0) return out;

  // Descending order is what makes the layout squarish; remember the mapping.
  const order = values.map((_v, i) => i).sort((a, b) => values[b]! - values[a]!);
  const area = values.map((v) => (Math.max(0, v) / total) * rect.w * rect.h);

  let free: Box = { ...rect };
  let row: number[] = [];
  let rowArea = 0;

  const worst = (extra: number): number => {
    const side = Math.min(free.w, free.h);
    const sum = rowArea + extra;
    if (sum <= 0 || side <= 0) return Number.POSITIVE_INFINITY;
    const areas = row.map((i) => area[i]!).concat(extra > 0 ? [extra] : []);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };

  const flushRow = (): void => {
    if (!row.length) return;
    const side = Math.min(free.w, free.h);
    const thickness = rowArea / side;
    let offset = 0;
    const horizontal = free.w >= free.h;
    for (const i of row) {
      const length = (area[i]! / rowArea) * side;
      out[i] = horizontal
        ? { x: free.x, y: free.y + offset, w: thickness, h: length }
        : { x: free.x + offset, y: free.y, w: length, h: thickness };
      offset += length;
    }
    free = horizontal
      ? { x: free.x + thickness, y: free.y, w: free.w - thickness, h: free.h }
      : { x: free.x, y: free.y + thickness, w: free.w, h: free.h - thickness };
    row = [];
    rowArea = 0;
  };

  for (const i of order) {
    const a = area[i]!;
    if (a <= 0) continue;
    if (row.length && worst(a) > worst(0)) flushRow();
    row.push(i);
    rowArea += a;
  }
  flushRow();
  return out;
}
// biome-ignore-end lint/style/noNonNullAssertion: (see start)

export interface TreemapOptions extends Partial<Frame> {
  items: RankItem[];
  format?: (v: number) => string;
  clickable?: boolean;
}

/** Proportional area map — good for "how big is each subset / topic". */
export function treemap(o: TreemapOptions): string {
  const items = o.items.filter((i) => i.value > 0);
  if (!items.length) return "";
  const width = o.width ?? chartWidth(1000);
  const height = o.height ?? 320;
  const fmt = o.format ?? fmtInt;
  const boxes = squarify(
    items.map((i) => i.value),
    { x: 1, y: 1, w: width - 2, h: height - 2 },
  );
  const colors = palette();

  const cells = items
    .map((it, i) => {
      const b = boxes[i];
      if (!b || b.w < 1 || b.h < 1) return "";
      // Only label cells with room for it; the <title> covers the rest.
      const showLabel = b.w > 58 && b.h > 26;
      const showValue = b.w > 58 && b.h > 40;
      return (
        `<g${o.clickable ? hit(it.key ?? it.label) : ""}>` +
        `<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w - 1)}" height="${n(b.h - 1)}" rx="2" fill="${it.color ?? colors[i % colors.length]}">` +
        // `note` carries the untruncated name: treemap cells show a short
        // label, so the tooltip is the only place the full one survives.
        `<title>${esc(it.note ?? it.label)}: ${esc(fmt(it.value))}</title></rect>` +
        (showLabel
          ? `<text x="${n(b.x + 7)}" y="${n(b.y + 17)}" class="cell">${esc(fit(it.label, b.w - 12, 12.5))}</text>`
          : "") +
        (showValue ? `<text x="${n(b.x + 7)}" y="${n(b.y + 33)}" class="cell dim">${esc(fmt(it.value))}</text>` : "") +
        `</g>`
      );
    })
    .join("");

  return frame(cells, { width, height, minWidth: o.minWidth, ariaLabel: o.ariaLabel ?? "Treemap" });
}

export interface MatrixOptions extends Partial<Frame> {
  rows: string[];
  cols: string[];
  /** values[rowIndex][colIndex]; non-finite entries render as an empty cell. */
  values: number[][];
  format?: (v: number) => string;
  /** Which cells open something; a predicate leaves the rest inert. */
  clickable?: boolean | ((row: string, col: string) => boolean);
  gutter?: number;
  cell?: number;
  /** Print each value in its cell, for a matrix small enough to read that way. */
  showValues?: boolean;
}

/** Smallest cell still worth pressing. */
const MIN_CELL = 15;

/** Co-occurrence / agreement matrix on a sequential ramp. */
export function heatmapMatrix(o: MatrixOptions): string {
  const { rows, cols, values } = o;
  if (!rows.length || !cols.length) return "";
  const fmt = o.format ?? fmtInt;
  const full = o.cell ?? 26;
  const page = chartWidth(1100);
  const most = Math.min(o.gutter ?? 190, Math.round(page * 0.36));
  const rowLabels = rows.map((r) => fit(r, most - 14));
  const gutter = gutterFor(rowLabels, most);
  // Column labels climb at 45°, so each needs its length × sin 45° above the
  // grid, and the last ones the same again beyond its right edge.
  const colText = cols.map((c) => fit(c, 120));
  const slant = colText.map((c) => textWidth(c) * Math.SQRT1_2);
  const spread = (size: number): number =>
    Math.ceil(Math.max(...slant.map((w, j) => gutter + (j + 0.5) * size + w), gutter + cols.length * size) + 10);
  // On a page too narrow for that (`frame` may shrink it by a fifth), the cells give way first, with the labels
  // upright over them. A matrix that still does not fit keeps its full size and
  // scrolls: smaller cells could be neither read nor pressed.
  const squeezed = Math.floor((page - gutter - 10) / cols.length);
  const upright = spread(full) * 0.8 > page && squeezed >= MIN_CELL && !o.showValues;
  const cell = upright ? Math.min(full, squeezed) : full;
  const topLabels = Math.ceil(upright ? Math.max(...colText.map((c) => textWidth(c))) : Math.max(...slant)) + 16;
  const width = o.width ?? (upright ? gutter + cols.length * cell + 10 : spread(cell));
  const height = o.height ?? topLabels + rows.length * cell + 10;
  const opens = (r: string, c: string): boolean => (typeof o.clickable === "function" ? o.clickable(r, c) : Boolean(o.clickable));

  const flat = values.flat().filter((v) => Number.isFinite(v));
  const peak = Math.max(1, ...flat);

  const colLabels = colText
    .map((c, j) => {
      const x = n(gutter + j * cell + cell / 2 + (upright ? 4 : 3));
      return `<text x="${x}" y="${topLabels - 6}" class="tick" transform="rotate(${upright ? -90 : -45} ${x} ${topLabels - 6})">${esc(c)}</text>`;
    })
    .join("");

  const labels = rowLabels
    .map(
      (r, i) =>
        `<text x="${gutter - 8}" y="${n(topLabels + i * cell + cell / 2 + 4)}" class="tick lbl" text-anchor="end">${esc(r)}</text>`,
    )
    .join("");
  const body = rows
    .map((r, i) => {
      const y = topLabels + i * cell;
      return cols
        .map((c, j) => {
          const v = values[i]?.[j];
          if (!Number.isFinite(v)) return "";
          const x = gutter + j * cell;
          return (
            `<rect x="${n(x)}" y="${n(y)}" width="${cell - 1}" height="${cell - 1}" rx="1" ` +
            `fill="${ramp((v as number) / peak)}"${opens(r, c) ? hit(r, c) : ""}>` +
            `<title>${esc(r)} × ${esc(c)}: ${esc(fmt(v as number))}</title></rect>` +
            (o.showValues
              ? `<text x="${n(x + cell / 2)}" y="${n(y + cell / 2 + 4)}" class="val" text-anchor="middle" fill="${(v as number) / peak > 0.45 ? "#fff" : "var(--fg)"}">${esc(fmt(v as number))}</text>`
              : "")
          );
        })
        .join("");
    })
    .join("");

  // The bare path pins the group's left edge to the grid's, even when its first
  // column is empty: that edge is where `holdLabels` measures its clip from.
  return frame(
    `<g class="slide"><path d="M${gutter} 0V${height}"/>${colLabels}${body}</g><g class="stay">${labels}</g>`,
    { width, height, minWidth: o.minWidth, ariaLabel: o.ariaLabel ?? "Matrix heatmap", stay: gutter },
  );
}

export interface MapPoint {
  key?: string;
  label: string;
  lat: number;
  lng: number;
  value: number;
}

export interface BubbleMapOptions extends Partial<Frame> {
  /** Country outlines, from the generated basemap. */
  countries: { name: string; iwac: boolean; rings: [number, number][][] }[];
  bounds: { west: number; east: number; south: number; north: number };
  points: MapPoint[];
  /** Per-country totals, for the choropleth fill. */
  choropleth?: Record<string, number>;
  format?: (v: number) => string;
  clickable?: boolean;
}

/**
 * Choropleth plus proportional bubbles, on an equirectangular projection with
 * a cos(lat) correction so West Africa is not visibly stretched.
 *
 * No basemap and no tiles, ever — MCP App resources render under a
 * deny-by-default CSP, so nothing can be fetched. The coastline is the vendored,
 * simplified Natural Earth geometry in src/app/basemap.ts. Points outside
 * `bounds` are NOT plotted; the caller is responsible for saying how many,
 * because the collection names plenty of places (La Mecque above all) that fall
 * outside West Africa.
 */
export function bubbleMap(o: BubbleMapOptions): string {
  const { bounds } = o;
  const width = o.width ?? 900;
  const fmt = o.format ?? fmtInt;
  // Equirectangular with the standard parallel at the middle of the frame:
  // one degree of longitude is cos(lat) of one degree of latitude.
  const midLat = ((bounds.north + bounds.south) / 2) * (Math.PI / 180);
  const lonSpan = (bounds.east - bounds.west) * Math.cos(midLat);
  const latSpan = bounds.north - bounds.south;
  const height = o.height ?? Math.round((width * latSpan) / Math.max(0.001, lonSpan));
  const x = (lng: number): number => ((lng - bounds.west) * Math.cos(midLat) * width) / lonSpan;
  const y = (lat: number): number => ((bounds.north - lat) * height) / latSpan;

  const peakCountry = Math.max(1, ...Object.values(o.choropleth ?? {}));
  const shapes = o.countries
    .map((c) => {
      const d = c.rings.map((ring) => `M${ring.map(([lng, lat]) => `${n(x(lng))} ${n(y(lat))}`).join("L")}Z`).join("");
      const total = o.choropleth?.[c.name];
      const fill = c.iwac ? (total === undefined ? "var(--land)" : ramp(0.15 + 0.85 * (total / peakCountry))) : "none";
      return (
        `<path d="${d}" fill="${fill}"` +
        `${o.clickable && c.iwac ? hit(`country:${c.name}`, undefined, "land") : ` class="${c.iwac ? "land" : "neighbour"}"`}>` +
        `<title>${esc(c.name)}${total === undefined ? "" : `: ${esc(fmt(total))}`}</title></path>`
      );
    })
    .join("");

  // Area-proportional radii: encoding a count as radius exaggerates the top of
  // the range by its square, which on a map reads as a much bigger claim.
  const inFrame = o.points.filter(
    (p) => p.lng >= bounds.west && p.lng <= bounds.east && p.lat >= bounds.south && p.lat <= bounds.north,
  );
  const peak = Math.max(1, ...inFrame.map((p) => p.value));
  const bubbles = [...inFrame]
    .sort((a, b) => b.value - a.value)
    .map((p) => {
      const r = 22 * Math.sqrt(p.value / peak);
      return (
        `<circle cx="${n(x(p.lng))}" cy="${n(y(p.lat))}" r="${n(r)}"` +
        `${o.clickable ? hit(p.key ?? p.label, undefined, "bubble") : ` class="bubble"`}>` +
        `<title>${esc(p.label)}: ${esc(fmt(p.value))}</title></circle>`
      );
    })
    .join("");

  return frame(shapes + bubbles, {
    width,
    height,
    // No text to keep legible, so a map may shrink to a side panel.
    minWidth: o.minWidth ?? 280,
    ariaLabel: o.ariaLabel ?? "Places named, on a map of West Africa",
  });
}

export interface NetworkNode {
  label: string;
  /** Drives node size — the value's own item count. */
  weight: number;
}

export interface NetworkEdge {
  /** Positions in NetworkOptions.nodes; forceGraph reads them unchecked. */
  source: number;
  target: number;
  weight: number;
}

export interface NetworkOptions extends Partial<Frame> {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
  clickable?: boolean;
  format?: (v: number) => string;
  /** Iterations of the layout. 300 converges a ~30-node graph in ~10 ms. */
  iterations?: number;
}

/**
 * Force-directed co-mention graph, laid out IN THE BROWSER.
 *
 * The IwacVisualizations module precomputes a ForceAtlas2 layout offline over
 * the whole graph; nothing precomputed ships with this dataset, so the layout
 * has to happen here. That is only viable for a filtered top-N — this is an
 * O(n²) repulsion pass, fine at 30 nodes and hopeless at 3,000 — so callers
 * must cap the node count and say in the UI that they did.
 *
 * Deterministic on purpose: nodes start on a circle rather than at random
 * positions, so the same data always draws the same picture. A graph that
 * reshuffles itself on every re-render is unreadable as evidence.
 */
export function forceGraph(o: NetworkOptions): string {
  const nodes = o.nodes;
  if (!nodes.length) return "";
  const width = o.width ?? 760;
  const height = o.height ?? 460;
  const fmt = o.format ?? fmtInt;
  const iterations = o.iterations ?? 300;

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.36;
  // biome-ignore-start lint/style/noNonNullAssertion: the O(n² × iterations) force simulation; i and j run over the node positions, px, py, dx and dy are all nodes.length long, and edge endpoints are node positions by contract (NetworkEdge), so a guard per read would cost bundle bytes and time for a branch that cannot run.
  // Seeded on the circle, largest first, so the hubs start spread apart.
  const order = nodes.map((_, i) => i).sort((a, b) => nodes[b]!.weight - nodes[a]!.weight);
  const px = new Array<number>(nodes.length);
  const py = new Array<number>(nodes.length);
  order.forEach((idx, rank) => {
    const angle = (rank / nodes.length) * Math.PI * 2;
    px[idx] = cx + radius * Math.cos(angle);
    py[idx] = cy + radius * Math.sin(angle);
  });

  const maxEdge = Math.max(1, ...o.edges.map((e) => e.weight));
  const k = Math.sqrt((width * height) / Math.max(1, nodes.length)) * 0.55;

  for (let step = 0; step < iterations; step++) {
    // Cooling schedule: big moves early, fine adjustment late.
    const temperature = k * 0.12 * (1 - step / iterations) ** 1.5;
    const dx = new Array<number>(nodes.length).fill(0);
    const dy = new Array<number>(nodes.length).fill(0);

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        let ax = px[i]! - px[j]!;
        let ay = py[i]! - py[j]!;
        let d2 = ax * ax + ay * ay;
        if (d2 < 1e-4) {
          // Coincident nodes have no direction to separate along; nudge them
          // apart deterministically by index rather than randomly.
          ax = (i - j) * 1e-3;
          ay = 1e-3;
          d2 = ax * ax + ay * ay;
        }
        const force = (k * k) / d2;
        dx[i]! += ax * force;
        dy[i]! += ay * force;
        dx[j]! -= ax * force;
        dy[j]! -= ay * force;
      }
    }
    for (const e of o.edges) {
      const ax = px[e.source]! - px[e.target]!;
      const ay = py[e.source]! - py[e.target]!;
      const d = Math.max(0.01, Math.hypot(ax, ay));
      // Attraction scales with the pair's co-mention strength, so strongly
      // linked values end up adjacent — which is the whole point of the chart.
      const force = ((d * d) / k) * (0.25 + (0.75 * e.weight) / maxEdge) * 0.02;
      dx[e.source]! -= (ax / d) * force * d;
      dy[e.source]! -= (ay / d) * force * d;
      dx[e.target]! += (ax / d) * force * d;
      dy[e.target]! += (ay / d) * force * d;
    }
    for (let i = 0; i < nodes.length; i++) {
      const d = Math.hypot(dx[i]!, dy[i]!) || 1;
      px[i]! += (dx[i]! / d) * Math.min(d, temperature);
      py[i]! += (dy[i]! / d) * Math.min(d, temperature);
      // Gentle pull to the centre keeps loosely-connected nodes in frame.
      px[i]! += (cx - px[i]!) * 0.008;
      py[i]! += (cy - py[i]!) * 0.008;
    }
  }

  // Rescale to fill the frame: the simulation's absolute scale is arbitrary.
  const pad = 34;
  const minX = Math.min(...px);
  const maxX = Math.max(...px);
  const minY = Math.min(...py);
  const maxY = Math.max(...py);
  const sx = maxX - minX < 1 ? 1 : (width - 2 * pad) / (maxX - minX);
  const sy = maxY - minY < 1 ? 1 : (height - 2 * pad) / (maxY - minY);
  const X = (i: number): number => pad + (px[i]! - minX) * sx;
  const Y = (i: number): number => pad + (py[i]! - minY) * sy;

  const peak = Math.max(1, ...nodes.map((n2) => n2.weight));
  const [hue] = palette();

  const links = o.edges
    .map(
      (e) =>
        `<line x1="${n(X(e.source))}" y1="${n(Y(e.source))}" x2="${n(X(e.target))}" y2="${n(Y(e.target))}" ` +
        `class="link" stroke-width="${n(0.5 + (3 * e.weight) / maxEdge)}">` +
        `<title>${esc(nodes[e.source]!.label)} + ${esc(nodes[e.target]!.label)}: ${esc(fmt(e.weight))}</title></line>`,
    )
    .join("");
  // biome-ignore-end lint/style/noNonNullAssertion: (see start)

  const dots = nodes
    .map((node, i) => {
      const r = 4 + 13 * Math.sqrt(node.weight / peak);
      return (
        `<circle cx="${n(X(i))}" cy="${n(Y(i))}" r="${n(r)}" fill="${hue}"` +
        `${o.clickable ? hit(node.label, undefined, "node") : ` class="node"`}>` +
        `<title>${esc(node.label)}: ${esc(fmt(node.weight))}</title></circle>` +
        `<text x="${n(X(i))}" y="${n(Y(i) - r - 4)}" class="tick" text-anchor="middle">${esc(clip(node.label, 18))}</text>`
      );
    })
    .join("");

  return frame(links + dots, {
    width,
    height,
    minWidth: o.minWidth,
    ariaLabel: o.ariaLabel ?? "Co-mention network",
  });
}

export interface ScatterPoint {
  key?: string;
  x: number;
  y: number;
  label: string;
  group?: string;
}

export interface ScatterOptions extends Partial<Frame> {
  points: ScatterPoint[];
  /** Group order, which fixes the colour assignment and the legend. */
  groups?: string[];
  clickable?: boolean;
}

/** Plain 2-D scatter, autoscaled to the data. Used by the semantic map. */
export function scatter(o: ScatterOptions): string {
  const pts = o.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!pts.length) return "";
  const width = o.width ?? 760;
  const height = o.height ?? 460;
  const pad = 16;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const sx = maxX - minX < 1e-9 ? 0 : (width - 2 * pad) / (maxX - minX);
  const sy = maxY - minY < 1e-9 ? 0 : (height - 2 * pad) / (maxY - minY);
  const X = (v: number): number => pad + (sx ? (v - minX) * sx : (width - 2 * pad) / 2);
  // SVG y grows downward; flip so "up" on the chart is a larger component score.
  const Y = (v: number): number => height - pad - (sy ? (v - minY) * sy : (height - 2 * pad) / 2);

  const colors = palette();
  const groups = o.groups ?? [];
  // Radius shrinks as the cloud gets denser, so 2,000 points stay legible.
  const r = pts.length > 900 ? 2 : pts.length > 300 ? 2.8 : 4;

  const dots = pts
    .map((p) => {
      const gi = p.group ? groups.indexOf(p.group) : -1;
      // Points outside the named groups are grey. They used to take colors[0],
      // which is the LARGEST group's colour, so the long tail was drawn as if it
      // belonged to the biggest group.
      const fill = gi >= 0 ? colors[gi % colors.length] : groups.length ? "var(--muted)" : colors[0];
      return (
        `<circle cx="${n(X(p.x))}" cy="${n(Y(p.y))}" r="${r}" fill="${fill}"` +
        `${o.clickable ? hit(p.key ?? p.label, undefined, "dot") : ` class="dot"`}>` +
        `<title>${esc(clip(p.label, 90))}${p.group ? ` — ${esc(p.group)}` : ""}</title></circle>`
      );
    })
    .join("");

  return frame(dots, {
    width,
    height,
    minWidth: o.minWidth ?? 280,
    ariaLabel: o.ariaLabel ?? "Semantic scatter",
  });
}

export interface GaugeOptions {
  /** 0..1 */
  value: number;
  label: string;
  caption?: string;
  width?: number;
}

/** A single proportion, as a labelled bar. Used for full-text coverage. */
export function gauge(o: GaugeOptions): string {
  const width = o.width ?? 300;
  const t = Math.max(0, Math.min(1, o.value));
  return frame(
    `<text x="0" y="13" class="tick lbl">${esc(o.label)}</text>` +
      (o.caption ? `<text x="${width}" y="13" class="tick" text-anchor="end">${esc(o.caption)}</text>` : "") +
      `<rect x="0" y="21" width="${width}" height="12" rx="6" class="track"/>` +
      `<rect x="0" y="21" width="${n(width * t)}" height="12" rx="6" fill="${ramp(0.75)}"><title>${esc(o.label)}</title></rect>`,
    { width, height: 36, minWidth: 130, ariaLabel: o.caption ? `${o.label}: ${o.caption}` : o.label },
  );
}

/** Colour key shared by every multi-series chart. */
export function legend(labels: string[], colors?: string[]): string {
  if (labels.length < 2) return "";
  const c = colors ?? palette();
  return `<ul class="legend">${labels
    .map((l, i) => `<li><span class="swatch" style="background:${c[i % c.length]}"></span>${esc(l)}</li>`)
    .join("")}</ul>`;
}
