import type { TemporalPayload } from "../../viewContract.js";
import { selectionFrom } from "../../selection.js";
import { csv, empty, panels, type ViewContext, type ViewResult } from "../shell.js";
import { columns, legend } from "../svg.js";
import { esc, fmtInt, fmtShare, palette, sentence } from "../theme.js";
import { timeAxis } from "../timeAxis.js";

/** Series drawn in their own colour. Grouping by newspaper returns dozens, far
 * more than there are colours to tell apart, so the rest share one band. */
const MAX_SERIES = 12;

export function carryFilters(p: TemporalPayload): Record<string, unknown> {
  return { ...selectionFrom(p.filters) };
}
export function temporalView(p: TemporalPayload): ViewResult {
  const grouped = p.distribution_by_group;
  const groups = [...new Set([...Object.keys(grouped ?? { all: 0 }), ...Object.keys(p.denominators ?? {})])].sort();
  const maps = grouped ?? { all: p.distribution ?? {} };
  const buckets = [
    ...new Set([...Object.values(maps), ...Object.values(p.denominators ?? {})].flatMap((s) => Object.keys(s))),
  ].sort();
  const granularity = p.granularity ?? "year",
    subset = p.subset ?? "articles",
    other = granularity === "year" ? "month" : "year";
  const axis = `${p.calendar === "hijri" ? "Hijri " : ""}${granularity}`;
  const normalized = Boolean(p.normalize_by);
  const value = (g: string, b: string) =>
    normalized
      ? p.denominators?.[g]?.[b]
        ? (100 * (maps[g]?.[b] ?? 0)) / p.denominators[g][b]
        : Number.NaN
      : (maps[g]?.[b] ?? 0);
  // Which groups get a colour, and the band the others are folded into. The
  // table and the CSV keep every group.
  const totals = new Map(groups.map((g) => [g, Object.values(maps[g] ?? {}).reduce((a, b) => a + b, 0)]));
  const ranked = [...groups].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  const folded = new Set(groups.length > MAX_SERIES + 1 ? ranked.slice(MAX_SERIES) : []);
  const named = groups.filter((g) => !folded.has(g));
  const foldedValue = (b: string): number => {
    let count = 0;
    let base = 0;
    for (const g of folded) {
      count += maps[g]?.[b] ?? 0;
      base += p.denominators?.[g]?.[b] ?? 0;
    }
    return normalized ? (base ? (100 * count) / base : Number.NaN) : count;
  };
  const span = timeAxis(buckets);
  const drawn = [...span.buckets, ...span.other];
  const hues = palette();
  const series = named.map((label, i) => ({
    label,
    values: drawn.map((b) => value(label, b)),
    color: hues[i % hues.length] ?? "var(--muted)",
  }));
  if (folded.size) series.push({ label: `Other (${folded.size})`, values: drawn.map(foldedValue), color: "var(--muted)" });
  // Shares side by side stop being readable at a few groups times sixty years,
  // and unlike counts they cannot be stacked: one panel each, on one scale.
  const split = normalized && series.length > 2;
  const chart = (list: typeof series, extra: { height?: number; peak?: number; label?: string } = {}): string =>
    columns({
      categories: drawn,
      series: list,
      mode: normalized ? "grouped" : "stacked",
      ...(normalized ? { format: fmtShare } : {}),
      height: extra.height,
      peak: extra.peak,
      ariaLabel: `${subset} per ${axis}${normalized ? ", percent of denominator" : ""}${extra.label ? `: ${extra.label}` : ""}`,
    });
  const peak = Math.max(...series.flatMap((s) => s.values.map((v) => v || 0)));
  const args = {
    subset,
    granularity,
    calendar: p.calendar,
    ...(p.group_by ? { group_by: p.group_by } : {}),
    ...(p.normalize_by ? { normalize_by: p.normalize_by } : {}),
    ...carryFilters(p),
  };
  const rows: unknown[][] = [[axis, "group", "count", "denominator", "percent"]];
  for (const b of buckets)
    for (const g of groups)
      rows.push([
        b,
        g,
        maps[g]?.[b] ?? 0,
        p.denominators?.[g]?.[b] ?? "",
        normalized && Number.isFinite(value(g, b)) ? value(g, b).toFixed(2) : "",
      ]);
  const table = `<details><summary>Counts and denominators</summary><div class="scroll"><table>${rows.map((r, i) => `<tr>${r.map((v) => `<${i ? "td" : "th"}>${esc(v)}</${i ? "td" : "th"}>`).join("")}</tr>`).join("")}</table></div></details>`;
  const nextGroup = p.group_by === "country" ? "newspaper" : p.group_by === "newspaper" ? null : "country";
  return {
    title: `${sentence(subset)} per ${axis}${normalized ? " — share (%)" : ""}`,
    subtitle: `${fmtInt(p.total_matches ?? 0)} matching · ${fmtInt(p.dated_count ?? 0)} dated`,
    chips: p.filters,
    body:
      (buckets.length
        ? split
          ? panels(series.map((s) => ({ title: s.label, body: chart([s], { height: 160, peak, label: s.label }) })))
          : chart(series) + legend(series.map((s) => s.label), series.map((s) => s.color))
        : empty("No dated items match these filters.")) + table,
    notes: [
      folded.size
        ? `The ${MAX_SERIES} largest groups are drawn separately; “Other” is the remaining ${folded.size} together. The table and the CSV have all ${groups.length}.`
        : undefined,
      split ? "All panels share one vertical scale." : undefined,
      span.note,
      p.undated_count
        ? `${fmtInt(p.undated_count)} matching ${p.undated_count === 1 ? "item carries" : "items carry"} no usable date and ${p.undated_count === 1 ? "is" : "are"} absent from the plot.`
        : undefined,
      // The server's own note, when it has one, says this in full.
      p.imprecise_date_count && !p.note?.includes("too imprecise")
        ? `${fmtInt(p.imprecise_date_count)} dates are too imprecise for this calendar.`
        : undefined,
      normalized
        ? `Denominator: ${p.normalize_by === "searchable" ? "items with available body text" : "all collection items"} in the same country/outlet/date scope, with thematic filters removed. Missing denominator is unavailable, not zero.`
        : undefined,
      p.note,
    ],
    actions: [
      {
        id: "gran",
        label: `Switch to ${other}ly`,
        run: (ctx) => ctx.run("get_temporal_distribution", { ...args, granularity: other }),
      },
      {
        id: "lunar",
        label: "Show lunar cycle",
        run: (ctx) => ctx.run("get_temporal_distribution", { ...args, granularity: "lunar_month", calendar: "hijri" }),
      },
      {
        id: "group",
        label: nextGroup ? `Group by ${nextGroup}` : "Ungroup",
        run: (ctx) => {
          const { group_by: _old, ...rest } = args;
          return ctx.run("get_temporal_distribution", { ...rest, ...(nextGroup ? { group_by: nextGroup } : {}) });
        },
      },
      {
        id: "normalize",
        label: normalized ? "Show raw counts" : "Show share of the collection",
        run: (ctx) => {
          const { normalize_by: _old, ...rest } = args;
          return ctx.run("get_temporal_distribution", { ...rest, ...(!normalized ? { normalize_by: "scope" } : {}) });
        },
      },
      // Only the denominator that is not already on screen.
      ...(p.normalize_by === "searchable"
        ? [
            {
              id: "scope",
              label: "Show share of the collection",
              run: (ctx: ViewContext) => ctx.run("get_temporal_distribution", { ...args, normalize_by: "scope" }),
            },
          ]
        : [
            {
              id: "searchable",
              label: "Show share of items with full text",
              run: (ctx: ViewContext) => ctx.run("get_temporal_distribution", { ...args, normalize_by: "searchable" }),
            },
          ]),
      {
        id: "csv",
        label: "Download CSV",
        run: (ctx) =>
          ctx.download(
            `iwac-${subset}-per-${granularity}.csv`,
            "text/csv",
            csv(
              normalized
                ? rows
                : grouped
                  ? [[axis, p.group_by ?? "group", "count"], ...rows.slice(1).map((r) => r.slice(0, 3))]
                  : [[axis, "count"], ...rows.slice(1).map((r) => [r[0], r[2]])],
            ),
          ),
      },
    ],
  };
}
export type { TemporalPayload } from "../../viewContract.js";
