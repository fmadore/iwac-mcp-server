import { narrowSelection, selectionFrom } from "../../selection.js";
import type { FieldPayload } from "../../viewContract.js";
// get_field_distribution → ranked values of one field, plus how its coverage
// moves over time.
//
// One view for what the roadmap listed as two apps: "place ranking" and "press
// bylines" are the same chart pointed at `spatial` and `author`. The
// over-time panel is what makes the bylines case work — the interesting fact
// about `author` is not who tops the list but that the signed SHARE climbs as
// the press professionalises, which a ranking alone cannot show.
import { activeFilters, csv, empty, panels, type ViewResult } from "../shell.js";
import { columns, horizontalBar } from "../svg.js";
import { fmtInt, fmtPct, sentence } from "../theme.js";
import { timeAxis } from "../timeAxis.js";

/** How a field reads in a heading; a column id never does. */
const FIELD_TITLES: Record<string, string> = {
  subject: "Subjects",
  spatial: "Places named",
  author: "Bylines",
  language: "Languages",
  newspaper: "Newspapers",
  country: "Countries",
  lda_topic_id: "Topics",
};
export const fieldTitle = (field: string): string => FIELD_TITLES[field] ?? sentence(field.replaceAll("_", " "));

export function fieldView(p: FieldPayload): ViewResult {
  const field = p.field ?? "subject";
  const values = (p.values ?? []).filter((v) => (v.count ?? 0) > 0);
  const total = p.total_matches ?? 0;
  const filled = p.items_with_value ?? 0;

  if (!values.length) {
    return {
      title: fieldTitle(field),
      chips: p.filters,
      body: empty(`No item in this selection carries a '${field}' value.`),
    };
  }

  const ranking = horizontalBar({
    items: values.map((v) => ({ label: v.value ?? "", value: v.count ?? 0 })),
    clickable: true,
    ariaLabel: `Items per ${field}`,
  });

  // Coverage over time: the SHARE with a value, not the count, because the
  // count just retraces the corpus's own volume curve.
  const coverage = p.coverage_by_year ?? {};
  const { buckets: years, note: spanNote } = timeAxis(Object.keys(coverage));
  const share = years.length
    ? columns({
        categories: years,
        series: [
          {
            label: "share with a value",
            values: years.map((y) => {
              const c = coverage[y];
              return c?.total ? (c.with_value ?? 0) / c.total : 0;
            }),
          },
        ],
        format: fmtPct,
        height: 220,
        ariaLabel: `Share of items carrying a ${field}, per year`,
      })
    : "";

  return {
    title: fieldTitle(field),
    subtitle:
      `${fmtInt(p.distinct_values ?? values.length)} distinct values · ` +
      `${fmtInt(filled)} of ${fmtInt(total)} items carry one (${fmtPct(total ? filled / total : 0)})`,
    chips: p.filters,
    body: share
      ? panels([
          { title: `Top ${fieldTitle(field).toLowerCase()}`, body: ranking },
          { title: "Share of items with a value, per year", body: share },
        ])
      : ranking,
    notes: [
      p.note,
      p.other_values
        ? `Showing the top ${fmtInt(values.length)}; ${fmtInt(p.other_values)} further values are not plotted.`
        : null,
      share ? null : "Ask for over_time to see how the share of items carrying this field moves across the years.",
      spanNote,
      "Click a value to chart the coverage that carries it.",
    ],
    actions: [
      {
        id: "time",
        label: share ? "Hide the coverage trend" : "Show coverage over time",
        run: (ctx) =>
          ctx.run("get_field_distribution", {
            field,
            subset: p.subset,
            ...(share ? {} : { over_time: true }),
            ...activeFilters(p.filters),
          }),
      },
      {
        id: "csv",
        label: "Download CSV",
        run: (ctx) =>
          ctx.download(
            `iwac-${field}-ranking.csv`,
            "text/csv",
            csv([[field, "items"], ...values.map((v) => [v.value, v.count])]),
          ),
      },
    ],
    onMark(value, _key2, ctx) {
      if (!value || !p.field) return;
      void ctx.run("get_temporal_distribution", {
        subset: p.subset ?? "articles",
        ...narrowSelection(selectionFrom(p.filters), p.field, value),
      });
    },
  };
}

export type { FieldPayload } from "../../viewContract.js";
