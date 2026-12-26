import { narrowSelection, selectionFrom } from "../../selection.js";
import type { ModelBlock, SentimentPayload } from "../../viewContract.js";
// get_sentiment_distribution → the AI polarity and centrality mixes, and —
// with model:"all" — how far the panel's models agree.
//
// All three vocabularies are ordinal French scales, so the slices go round in
// scale order with a scale-carrying palette (diverging for polarity, sequential
// for centrality and subjectivity). Alphabetical slices in arbitrary hues would
// throw away the ordering, which is most of what these fields say.
//
// The cross-model half is deliberately blunt. When six models score the same
// article and all six agree less than a third of the time, the honest headline
// is the agreement rate, and the confusion matrix showing WHERE they part is
// worth more than any one model's donut.
//
// Every count here comes from the payload's own `models` array, never from a
// number written into the prose: the panel gained a fourth member in v3.2.0, a
// fifth in v3.4.0 and a sixth in v6.0.0, and a chart that says "three models"
// over six rings is worse than one that says nothing. The same rule now covers
// coverage: the members do not all score the same articles, so a ring's own
// denominator is read from its `coverage` block rather than assumed to be the
// corpus.
import { activeFilters, csv, empty, panels, type ViewResult } from "../shell.js";
import { donut, heatmapMatrix, horizontalBar, legend } from "../svg.js";
import {
  CENTRALITY_ORDER,
  esc,
  fmtInt,
  fmtPct,
  ordinalColor,
  orderBy,
  palette,
  POLARITY_ORDER,
  sentence,
  SUBJECTIVITY_ORDER,
} from "../theme.js";

function ring(dist: Record<string, number> | undefined, scale: string[], centerLabel: string, size = 200): string {
  if (!dist || !Object.keys(dist).length) return "";
  const labels = orderBy(Object.keys(dist), scale);
  const colors = labels.map((l) => ordinalColor(l, scale) ?? "#888");
  return (
    donut({
      slices: labels.map((label, i) => ({ label, value: dist[label] ?? 0, color: colors[i] ?? "#888" })),
      centerLabel,
      size,
    }) + legend(labels, colors)
  );
}

const sum = (d: Record<string, number> | undefined): number => Object.values(d ?? {}).reduce((a, b) => a + b, 0);

/** "polarite 429 · centralite 465 · subjectivite 3,184" from the disputed block,
 * skipping the `any` roll-up and the prose note it ships alongside. */
function fmtDisputed(disputed: Record<string, number | string>): string {
  return Object.entries(disputed)
    .filter(([k, v]) => k !== "any" && k !== "note" && typeof v === "number")
    .map(([k, v]) => `${k} ${fmtInt(v as number)}`)
    .join(" · ");
}

const articles = (n: number): string => `${fmtInt(n)} matching article${n === 1 ? "" : "s"}`;

/**
 * Why the consensus polarity ring leaves articles out. Two reasons, and only
 * the first is a finding: most of the second are recent articles one model has
 * read, which a reader must not take for a panel that disagreed.
 */
function withoutMajority(coverage: Record<string, number> | undefined): (string | null)[] {
  const split = coverage?.polarity_no_majority ?? 0;
  const few = coverage?.polarity_under_two_votes ?? 0;
  return [
    split
      ? `${articles(split)} reached NO majority on polarity and are not in its ring. That is a split panel, not a ` +
        "missing judgement."
      : null,
    few
      ? `${articles(few)} had fewer than two votes, so no majority was possible and the ring leaves them out too. ` +
        "That is one reading at most, not a split panel."
      : null,
  ];
}

/** Panels for ONE model: what the tool has always returned. */
function singleModel(p: SentimentPayload, block: ModelBlock, model: string): ViewResult {
  // The consensus is not a model, so the prose below must not treat it as one:
  // nothing "scored" these articles, and telling the reader to go compare the
  // models is advice they have already taken.
  const isConsensus = model === "consensus";
  const counted = isConsensus ? "decided" : "scored";
  const polarity = ring(block.polarity_distribution, POLARITY_ORDER, counted);
  const centrality = ring(block.centrality_distribution, CENTRALITY_ORDER, counted);
  const subj = block.subjectivity;
  const subjectivity = subj?.distribution ? ring(subj.distribution, SUBJECTIVITY_ORDER, counted) : "";

  if (!polarity && !centrality && !subjectivity) {
    // Three different nothings. An empty distribution is a column that holds
    // no label for these articles; only an absent one is an old revision.
    const hasColumns = block.polarity_distribution || block.centrality_distribution || subj;
    return {
      title: "AI sentiment",
      chips: p.filters,
      body: empty(
        !hasColumns
          ? "This dataset revision carries no AI sentiment columns."
          : isConsensus
            ? "The panel reached no majority on any matching article."
            : `${model} scored none of the matching articles.`,
      ),
      notes: isConsensus ? withoutMajority(block.coverage) : [],
    };
  }

  const scored = sum(block.polarity_distribution) || sum(block.centrality_distribution);
  const matched = p.total_articles ?? scored;
  const median = block.subjectivity_median_rank;

  return {
    title: isConsensus ? "AI sentiment — panel consensus" : `AI sentiment (${model})`,
    subtitle: isConsensus
      ? `${fmtInt(matched)} articles matched · ${fmtInt(scored)} carry a majority`
      : `${fmtInt(matched)} articles matched · ${fmtInt(scored)} scored`,
    chips: p.filters,
    body: panels([
      { title: "Polarity", body: polarity },
      { title: "Centrality of Islam / Muslims", body: centrality },
      { title: "Subjectivity", body: subjectivity },
    ], "small"),
    notes: [
      ...(isConsensus ? withoutMajority(block.coverage) : []),
      !isConsensus && scored < matched
        ? `${fmtInt(matched - scored)} matching articles carry no ${model} score and are not in the rings.`
        : null,
      isConsensus && median?.median !== undefined
        ? `Subjectivity is the MEDIAN of the votes cast (mean ${median.mean}, median ${median.median} on a ` +
          `1-5 scale), known for ${articles(median.scored ?? 0)}: a median resolves even where no majority label ` +
          "could form. It is not a label and must not be read as one."
        : null,
      isConsensus && block.disputed ? `Split panel by field — ${fmtDisputed(block.disputed)}.` : null,
      p.note,
      // The caveat travels with the chart, not just the JSON: a donut is the
      // easiest thing here to screenshot and quote out of context, and this is
      // the field least able to survive that.
      subj?.caveat ? `Subjectivity — ${subj.caveat}` : null,
      subj?.mean_rank !== undefined
        ? `Subjectivity labels are ordinal and are ranked only so they can be averaged ` +
          `(${subj.rank_scale?.split(";")[0] ?? "1 to 5"}): mean rank ${subj.mean_rank}, median ${subj.median_rank}. That is a position on a five-point ` +
          `scale, NOT ${fmtPct(subj.mean_rank / 5)} subjective.`
        : null,
      isConsensus
        ? null
        : `${model} scored articles whether or not their full text ships, ` +
          // The labels do not depend on public text; which articles a keyword
          // finds does, and with it every share drawn above.
          (p.filters?.keyword
            ? "but a keyword reads full text only where it is public, so which articles are counted here does " +
              "depend on the OCR coverage limit."
            : "so these shares are not affected by the OCR coverage limit" +
              (scored < matched ? " — the reconciliation above is the only coverage gap." : ".")),
      isConsensus
        ? null
        : "Several models scored this corpus independently. Ask for all of them to see how far they agree before " +
          "quoting any single one.",
    ],
    actions: [
      {
        id: "all",
        label: "Compare all models",
        run: (ctx) =>
          ctx.run("get_sentiment_distribution", {
            model: "all",
            ...activeFilters(p.filters),
          }),
      },
      {
        id: "csv",
        label: "Download CSV",
        run: (ctx) =>
          ctx.download(
            `iwac-sentiment-${model}.csv`,
            "text/csv",
            csv([
              ["field", "value", "articles"],
              ...orderBy(Object.keys(block.polarity_distribution ?? {}), POLARITY_ORDER).map((k) => [
                "polarity",
                k,
                block.polarity_distribution?.[k],
              ]),
              ...orderBy(Object.keys(block.centrality_distribution ?? {}), CENTRALITY_ORDER).map((k) => [
                "centrality",
                k,
                block.centrality_distribution?.[k],
              ]),
              ...orderBy(Object.keys(subj?.distribution ?? {}), SUBJECTIVITY_ORDER).map((k) => [
                "subjectivity",
                k,
                subj?.distribution?.[k],
              ]),
            ]),
          ),
      },
    ],
  };
}

/** Panels for model:"all": one polarity ring per model, the agreement rates, and where they part. */
function allModels(p: SentimentPayload): ViewResult {
  const models = p.models ?? Object.keys(p.by_model ?? {});
  const byModel = p.by_model ?? {};

  // The members do not all score the same articles. Annotate only the ones that
  // depart from the panel's USUAL coverage (the most common count, ties to the
  // larger): six rings each captioned with an identical denominator is noise,
  // and one ring silently drawn on 200 fewer, or 4,300 more, articles than its
  // neighbours is a misreading waiting to happen. Measuring against the fullest
  // ring instead stopped working once a member reached past the rest: every
  // other ring would have been captioned as short.
  const coverageOf = (m: string) => byModel[m]?.coverage?.polarity;
  const tally = new Map<number, number>();
  for (const m of models) {
    const c = coverageOf(m);
    if (c !== undefined) tally.set(c, (tally.get(c) ?? 0) + 1);
  }
  const usual = [...tally].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
  const offBy = (m: string) => {
    const c = coverageOf(m);
    return c !== undefined && usual > 0 ? c - usual : 0;
  };
  const rings = models.map((m) => {
    const d = offBy(m);
    return {
      title: d ? `${m} · ${fmtInt(Math.abs(d))} ${d < 0 ? "fewer" : "more"} articles scored` : m,
      body: ring(byModel[m]?.polarity_distribution, POLARITY_ORDER, "scored", 170),
    };
  });
  const shortModels = models.filter((m) => offBy(m) < 0);
  const wideModels = models.filter((m) => offBy(m) > 0);

  // The panel's conclusion sits in its OWN panel row rather than among the
  // model rings: drawn beside them it would read as a sixth annotator, which is
  // the one thing it is not.
  const consensus = p.consensus;
  const consensusRing = ring(consensus?.polarity_distribution, POLARITY_ORDER, "decided", 170);

  const agreement = p.agreement;
  const pairs = Object.entries(agreement?.pairwise ?? {});
  const scoredAll = agreement?.scored_by_all ?? 0;
  const pairChart = pairs.length
    ? horizontalBar({
        items: [
          ...pairs.map(([key, n]) => ({ label: key.replace("~", " ↔ "), value: n })),
          // Not one more pair, so not the pairs' colour.
          { label: `all ${models.length}`, value: agreement?.unanimous ?? 0, color: palette()[1] },
        ],
        format: (v) => `${fmtInt(v)} (${fmtPct(scoredAll ? v / scoredAll : 0)})`,
        gutter: 320,
        ariaLabel: "Polarity agreement between models",
      })
    : "";

  // A pair has its own common-scored population, independent of the all-model
  // polarity agreement bars. Never silently intersect it with other models.
  const cm = p.agreement_matrix;
  const field = cm?.field ?? "polarity";
  const scale = field === "centrality" ? CENTRALITY_ORDER : field === "subjectivity" ? SUBJECTIVITY_ORDER : POLARITY_ORDER;
  const rowLabels = cm?.counts ? orderBy(Object.keys(cm.counts), scale) : [];
  const colLabels = cm?.counts
    ? orderBy([...new Set(Object.values(cm.counts).flatMap((r) => Object.keys(r)))], scale)
    : [];
  const confusion = rowLabels.length
    ? heatmapMatrix({
        rows: rowLabels,
        cols: colLabels,
        // Blank the agreeing diagonal: it holds most of the mass and would
        // flatten the ramp over exactly the disagreements this chart is for.
        values: rowLabels.map((r) => colLabels.map((c) => (r === c ? Number.NaN : (cm?.counts?.[r]?.[c] ?? 0)))),
        clickable: true,
        cell: 46,
        showValues: true,
        ariaLabel: `${cm?.rows} vs ${cm?.cols} ${field}`,
      })
    : "";

  const selectModels = (selected: string | undefined) => models.map((m) => `<option value="${esc(m)}"${m === selected ? " selected" : ""}>${esc(m)}</option>`).join("");
  const pairControls = `<form class="pair-controls"><fieldset><legend>Inspect model disagreement</legend><label>Rows <select name="rows" aria-label="Row model">${selectModels(cm?.rows ?? models[0])}</select></label> <label>Columns <select name="cols" aria-label="Column model">${selectModels(cm?.cols ?? models[1])}</select></label> <label>Field <select name="field" aria-label="Agreement field">${["polarity", "centrality", "subjectivity"].map((f) => `<option value="${f}"${field === f ? " selected" : ""}>${f}</option>`).join("")}</select></label> <button type="submit">Compare pair</button><p class="pair-error warn" role="alert"></p></fieldset></form>`;
  const pairCount = cm?.common_scored;
  const pairNotes = cm && pairCount !== undefined ? [
    `Pair matrix: ${fmtInt(pairCount)} articles have recognized ${field} labels from both ${cm.rows} and ${cm.cols}; ${fmtInt(cm.excluded_articles ?? 0)} matching articles are excluded.`,
    `Pair agreement: ${cm.agreement_percent === null || cm.agreement_percent === undefined ? "undefined (no shared labels)" : `${cm.agreement_percent}%`}. Cohen's κ: ${cm.kappa === null || cm.kappa === undefined ? "undefined (insufficient variation or no shared labels)" : cm.kappa.toFixed(3)}. Agreement is not a measure of historical truth or calibrated confidence.`,
    ...(cm.weighted_n !== undefined ? [`Weighted κ: ${cm.weighted_kappa === null || cm.weighted_kappa === undefined ? "undefined" : cm.weighted_kappa.toFixed(3)} over ${fmtInt(cm.weighted_n ?? pairCount)} articles. ${cm.notes?.join(" ") ?? ""}`] : cm.notes ?? []),
  ] : [];

  return {
    title: `AI sentiment — ${models.length} models compared`,
    subtitle:
      `${fmtInt(p.total_articles ?? 0)} articles · unanimous on polarity for ` +
      `${fmtInt(agreement?.unanimous ?? 0)} (${agreement?.unanimous_percent ?? 0}%)`,
    chips: p.filters,
    body:
      pairControls + panels(rings, "small") +
      (consensusRing
        ? panels([{ title: "Panel consensus — majority of the votes actually cast", body: consensusRing }], "small")
        : "") +
      panels([
        { title: "Polarity agreement", body: pairChart },
        { title: `${sentence(field)}: ${cm?.rows} (rows) vs ${cm?.cols} (cols)`, body: confusion },
      ]),
    notes: [
      p.note,
      ...pairNotes,
      agreement && agreement.unanimous_percent !== undefined
        ? `All ${models.length} models agree on polarity for ${agreement.unanimous_percent}% of scored articles. ` +
          `This describes model agreement on the common scored base; it is not a calibrated confidence score.`
        : null,
      confusion
        ? "The confusion matrix blanks its agreeing diagonal, which holds most of the mass; the colour scale is " +
          "over the disagreements only."
        : null,
      // The consensus is counted on a DIFFERENT set from the agreement bars
      // above it, and the two are easy to read as one number if nothing says so.
      consensusRing && consensus?.coverage?.polarity !== undefined
        ? `The consensus ring is not drawn on the same articles as the bars above: a majority needs only over ` +
          `half the votes CAST, so it decides ${fmtInt(consensus.coverage.polarity)} articles where the ` +
          `agreement base holds ${fmtInt(scoredAll)}. No model produced it.`
        : null,
      consensusRing && consensus?.disputed
        ? `The panel split on ${fmtDisputed(consensus.disputed)}. A split leaves polarity and centrality without ` +
          "a majority; the subjectivity median still resolves."
        : null,
      shortModels.length || wideModels.length
        ? "The panel does not cover one common set" +
          (shortModels.length ? `: ${shortModels.join(", ")} scored fewer articles than the rest` : "") +
          (wideModels.length
            ? `${shortModels.length ? ", and" : ":"} ${wideModels.join(", ")} scored more, so its ring includes ` +
              "articles no other model read"
            : "") +
          `. Every bar above is measured on the ${fmtInt(scoredAll)} articles all ${models.length} models ` +
          "judged, so pairs that exclude the short members are still counted on that reduced base, and articles " +
          "only one model read are not in it."
        : `All ${models.length} scored the same articles, whether or not their full text ships — see ` +
          `scored_by_all above for how many carry all ${models.length} judgements.`,
    ],
    wire(root, ctx) {
      const form = root.querySelector<HTMLFormElement>(".pair-controls");
      form?.addEventListener("submit", (event) => {
        event.preventDefault();
        const row = form.querySelector<HTMLSelectElement>('[name="rows"]')?.value;
        const col = form.querySelector<HTMLSelectElement>('[name="cols"]')?.value;
        const chosenField = form.querySelector<HTMLSelectElement>('[name="field"]')?.value;
        const error = form.querySelector(".pair-error");
        if (!row || !col || row === col) {
          if (error) error.textContent = "Choose two different models.";
          return;
        }
        if (error) error.textContent = "";
        void ctx.run("get_sentiment_distribution", {
          ...selectionFrom(p.filters), model: "all", compare_models: [row, col], agreement_field: chosenField,
        });
      });
    },
    onMark(row, col, ctx) {
      if (!cm?.rows || !cm.cols || !row || !col) return;
      let selection = narrowSelection(selectionFrom(p.filters), `${field}:${cm.rows}`, row);
      selection = narrowSelection(selection, `${field}:${cm.cols}`, col);
      void ctx.run("explore_corpus", { mode: "items", subset: "articles", selection });
    },
    actions: [
      {
        id: "one",
        label: `Back to ${models[0]} only`,
        run: (ctx) =>
          ctx.run("get_sentiment_distribution", {
            model: models[0],
            ...activeFilters(p.filters),
          }),
      },
      {
        id: "csv",
        label: "Download CSV",
        run: (ctx) => {
          const labels = orderBy(
            [...new Set(models.flatMap((m) => Object.keys(byModel[m]?.polarity_distribution ?? {})))],
            POLARITY_ORDER,
          );
          return ctx.download(
            "iwac-sentiment-models.csv",
            "text/csv",
            csv([
              ["model", ...labels, "subjectivity_mean_rank"],
              ...models.map((m) => [
                m,
                ...labels.map((l) => byModel[m]?.polarity_distribution?.[l] ?? 0),
                byModel[m]?.subjectivity?.mean_rank ?? "",
              ]),
            ]),
          );
        },
      },
    ],
  };
}

export function sentimentView(p: SentimentPayload): ViewResult {
  if (p.total_articles === 0) {
    return { title: "AI sentiment", chips: p.filters, body: empty("No article matches this selection.") };
  }
  if (p.by_model && Object.keys(p.by_model).length > 1) return allModels(p);
  // The model id comes from the payload rather than a default here: the view
  // must never name a model that did not produce the numbers it is drawing.
  const model = (p.model === "all" ? p.models?.[0] : p.model) ?? Object.keys(p.by_model ?? {})[0] ?? "the AI model";
  const block: ModelBlock = p.by_model?.[model] ?? p;
  return singleModel(p, block, model);
}

export type { SentimentPayload } from "../../viewContract.js";
