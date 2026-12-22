import type { LexicalGroup, LexicalPayload } from "../../viewContract.js";
// get_lexical_metrics → how the press writes, by year, newspaper or country.
//
// Three metrics on three axes rather than one chart, because they do not share
// a scale and should not share an axis: readability runs 0-100, MATTR 0-1, and
// word count into the thousands.
//
// Two things this view refuses to do, both because they would be wrong:
//   * normalise MATTR by word count, or bin by length. It is a moving-average
//     type-token ratio and is ALREADY length-robust; that is the whole reason
//     the pipeline uses it over raw TTR.
//   * present the non-French items as unreadable. Readability is scored against
//     a French lexicon, so the server leaves those rows out of that metric and
//     this view says how many, rather than ranking them at the bottom.
import { activeFilters, csv, empty, panels, type ViewResult } from "../shell.js";
import { columns, horizontalBar } from "../svg.js";
import { fmtInt, fmtNum } from "../theme.js";
import { timeAxis } from "../timeAxis.js";

const SERIES: { key: keyof LexicalGroup; title: string; places: number }[] = [
  { key: "readability_avg", title: "Readability (French, higher = easier)", places: 1 },
  { key: "mattr_avg", title: "Lexical richness (MATTR)", places: 3 },
  { key: "words_avg", title: "Words per item", places: 0 },
];

export function lexicalView(p: LexicalPayload): ViewResult {
  const groups = (p.groups ?? []).filter((g) => (g.items ?? 0) > 0);
  const groupBy = p.group_by ?? "year";

  if (!groups.length) {
    return {
      title: "Press language",
      chips: p.filters,
      body: empty("No item in this selection carries the lexical metric columns."),
    };
  }

  const byYear = groupBy === "year" ? timeAxis(groups.map((g) => g.group ?? "")) : undefined;
  const lookup = new Map(groups.map((g) => [g.group ?? "", g]));
  // A year axis is ordered and dense, so it reads as a trend; newspapers and
  // countries are an unordered set and read as a ranking.
  const draw = (key: keyof LexicalGroup, places: number): string => {
    const values = groups.map((g) => Number(g[key] ?? 0));
    if (!values.some((v) => v > 0)) return "";
    const format = (v: number) => (places ? fmtNum(v, places) : fmtInt(v));
    return byYear
      ? columns({
          categories: byYear.buckets,
          series: [{ label: String(key), values: byYear.buckets.map((y) => Number(lookup.get(y)?.[key] ?? 0)) }],
          format,
          height: 200,
          ariaLabel: String(key),
        })
      : horizontalBar({
          items: groups.map((g, i) => ({ label: g.group ?? "", value: values[i] ?? 0, note: `${fmtInt(g.items ?? 0)} items` })),
          format,
          ariaLabel: String(key),
        });
  };

  return {
    title: `Press language by ${groupBy}`,
    subtitle: `${fmtInt(groups.length)} ${groups.length === 1 ? groupBy : groupBy === "country" ? "countries" : `${groupBy}s`} · ${fmtInt(p.total_matches ?? 0)} items`,
    chips: p.filters,
    body: panels(SERIES.map((s) => ({ title: s.title, body: draw(s.key, s.places) }))),
    notes: [
      p.readability_excluded
        ? `${fmtInt(p.readability_excluded)} non-French item${p.readability_excluded === 1 ? "" : "s"} ` +
          `are excluded from the readability average — a French-lexicon score says nothing useful about them. ` +
          `They are still counted in MATTR and word length, which need no lexicon.`
        : null,
      "MATTR is a moving-average type-token ratio and is already length-robust: comparing it across groups of " +
        "different article lengths is valid, and normalising it by word count would not be.",
      byYear?.other.length ? `Not on the year axis: ${byYear.other.join(", ")}. The CSV has them.` : null,
      byYear?.note,
      "The scores are computed upstream from the collection's own OCR, so they cover articles whose full text this " +
        "dataset does not ship.",
      p.note,
    ],
    actions: [
      {
        id: "group",
        label: groupBy === "year" ? "Group by newspaper" : "Group by year",
        run: (ctx) =>
          ctx.run("get_lexical_metrics", {
            group_by: groupBy === "year" ? "newspaper" : "year",
            ...activeFilters(p.filters),
          }),
      },
      {
        id: "csv",
        label: "Download CSV",
        run: (ctx) =>
          ctx.download(
            `iwac-press-language-by-${groupBy}.csv`,
            "text/csv",
            csv([
              [groupBy, "items", "readability_avg", "readability_n", "mattr_avg", "words_avg"],
              ...groups.map((g) => [
                g.group,
                g.items,
                g.readability_avg,
                g.readability_n,
                g.mattr_avg,
                g.words_avg,
              ]),
            ]),
          ),
      },
    ],
  };
}

export type { LexicalPayload } from "../../viewContract.js";
