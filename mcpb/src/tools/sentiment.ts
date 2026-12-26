import { filterInputs, selectionFilters, withScope } from "./aggregates/shared.js";
import { agreementMetrics } from "./shared/agreement.js";
import type { ChartPayload, ModelBlock } from "../viewContract.js";
import { chartResult } from "./shared/chartResults.js";
import { z } from "zod";
import { ensureView, q, query, queryOne, queryScalarSingle, viewName, type Bindable } from "../db.js";
import { CHARTS_UI_META, VIEW } from "./appUi.js";
import { itemAt } from "../checked.js";
import {
  capOffset,
  CENTRALITY_VALUES,
  COUNTRIES,
  colsFor,
  CONSENSUS_COLS,
  CONSENSUS_DISPUTE_COL,
  CONSENSUS_INSTRUMENT_COL,
  countryParam,
  DEFAULT_SENTIMENT_MODEL,
  didYouMean,
  DISPUTE_FIELDS,
  emptySelectionNote,
  errorResult,
  foldedEquals,
  joinNotes,
  pipeValueEquals,
  pipeValueFilterIfExists,
  POLARITY_VALUES,
  pubDateOrder,
  resolveLimit,
  resolveSentimentModel,
  runListQuery,
  SENTIMENT_MODEL_IDS,
  SENTIMENT_MODELS,
  sentimentCols,
  subjectFilter,
  subjectivityRank,
  SUBJECTIVITY_VALUES,
  textResult,
  toolMeta,
  unknownModelError,
  validateEnum,
  type SentimentModel,
  type Server,
} from "./_shared.js";

/**
 * Shipped with every subjectivity block. Pairwise κ across the six generation-2
 * models, measured upstream on the whole 2026-10-27 revision, runs 0.16-0.52 —
 * the weakest of the three scales by a wide margin (centrality runs 0.44-0.74 on
 * the same rows) — and on the 2026-07-29 pilot one model reproduced its own answer
 * on a re-run only 47% of the time. That is weak enough that a reader who gets
 * the number without the caveat will over-read it, and the number is cheap
 * enough to ship that withholding it entirely is worse.
 */
const SUBJECTIVITY_CAVEAT =
  "Weakest of the three scales: inter-model agreement κ 0.16-0.52 across the six models, and self-consistency as " +
  "low as 47% on re-run. Treat as weak evidence and never report it without this caveat; polarity and centrality " +
  "are far stronger.";

// Small, stable envelope → worth a structured-output contract. Distributions
// are optional because the sentiment columns may be absent from a revision.
const SENTIMENT_DISTRIBUTION_OUTPUT = z.object({
  view: z.string(),
  model: z.string(),
  total_articles: z.number(),
  filters: z.looseObject({}),
  polarity_distribution: z.record(z.string(), z.number()).optional(),
  centrality_distribution: z.record(z.string(), z.number()).optional(),
  // How many articles this model actually placed on each scale. Not decorative:
  // the models do NOT all cover the same articles, and the distributions drop
  // their unscored key, so without this the shortfall is invisible.
  coverage: z.record(z.string(), z.number()).optional(),
  model_caveat: z.string().optional(),
  subjectivity: z.looseObject({}).optional(),
  models: z.array(z.string()).optional(),
  by_model: z.record(z.string(), z.looseObject({})).optional(),
  agreement: z.looseObject({}).optional(),
  agreement_matrix: z.looseObject({}).optional(),
  // The panel's conclusion. Present under model:"consensus" (where its fields
  // are spread across the payload root) and alongside agreement under "all".
  consensus: z.looseObject({}).optional(),
  subjectivity_median_rank: z.looseObject({}).optional(),
  disputed: z.looseObject({}).optional(),
  instrument_ids: z.record(z.string(), z.number()).optional(),
  note: z.string().optional(),
});

/**
 * Count every label of every listed column in ONE scan. Each label column used
 * to be read by its own GROUP BY, so `model:"all"` ran some fifteen scans,
 * each re-evaluating the filter per row; with a pipe-split, accent-folded
 * `subject` filter that was ~400 ms even with the scans side by side. UNPIVOT
 * turns the columns into (column, label) pairs and counts them together. Each
 * column is cast to VARCHAR first because UNPIVOT needs one type, and rows come
 * back count-descending then label, the order the per-column tallies used.
 * Empty labels are dropped, as rowsToMap drops them.
 */
async function labelDistributions(
  columns: string[],
  whereSql: string,
  params: Bindable[],
): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>(columns.map((c) => [c, {}]));
  if (!columns.length) return out;
  const rows = await query(
    `SELECT f, k, COUNT(*) AS c FROM (
       UNPIVOT (SELECT ${columns.map((c) => `CAST(${q(c)} AS VARCHAR) AS ${q(c)}`).join(", ")}
                FROM ${viewName("articles")} ${whereSql})
       ON ${columns.map(q).join(", ")} INTO NAME f VALUE k
     ) GROUP BY ALL ORDER BY f, c DESC, k`,
    params,
  );
  for (const r of rows) {
    if (r.k == null || String(r.k).trim() === "") continue;
    const bucket = out.get(String(r.f));
    if (bucket) bucket[String(r.k)] = Number(r.c);
  }
  return out;
}

export function registerSentimentTools(server: Server): void {
  // === search_by_sentiment =================================================
  server.registerTool(
    "search_by_sentiment",
    {
      ...toolMeta("Filter articles by AI sentiment"),
      description:
        `Filter articles by ${DEFAULT_SENTIMENT_MODEL.id} sentiment labels (accent/case-insensitive exact ` +
        `match). One model's reading, not a consensus: ${SENTIMENT_MODEL_IDS.length - 1} others scored most of the ` +
        'same articles and often disagree; get_sentiment_distribution with model:"all" shows by how much. ' +
        "`subjectivity` is much the weakest scale: a set selected on it is a lead to read, not a finding.",
      inputSchema: z.strictObject({
        polarity: z
          .string()
          .optional()
          .describe("Très positif | Positif | Neutre | Négatif | Très négatif | Non applicable"),
        centrality: z
          .string()
          .optional()
          .describe("Très central | Central | Secondaire | Marginal | Non abordé"),
        subjectivity: z
          .string()
          .optional()
          .describe(
            `${SUBJECTIVITY_VALUES.join(" | ")} (least to most subjective). Unscored where the model ` +
              "answered Non abordé, so this filter also excludes those.",
          ),
        country: countryParam(),
        subject: z.string().optional().describe("One tag, any usual name"),
        disputed: z
          .string()
          .optional()
          .describe(
            `${DISPUTE_FIELDS.join(" | ")}: only articles the panel SPLIT on for that field ` +
              "(French field names, as stored). Selects contested readings, not a sentiment value.",
          ),
        limit: z.number().int().optional().describe("Default 20, max 100"),
        offset: z.number().int().optional(),
      }),
    },
    async (args) => {
      const schema = await ensureView("articles");
      const polarity = validateEnum(args.polarity, POLARITY_VALUES, "polarity");
      if (polarity.err) return errorResult(polarity.err);
      const disputed = validateEnum(args.disputed, DISPUTE_FIELDS, "disputed");
      if (disputed.err) return errorResult(disputed.err);
      const centrality = validateEnum(args.centrality, CENTRALITY_VALUES, "centrality");
      if (centrality.err) return errorResult(centrality.err);
      const subjectivity = validateEnum(args.subjectivity, SUBJECTIVITY_VALUES, "subjectivity");
      if (subjectivity.err) return errorResult(subjectivity.err);
      const country = validateEnum(args.country, COUNTRIES, "country");
      if (country.err) return errorResult(country.err);
      const limit = resolveLimit(args.limit, 20, 100);
      const offset = capOffset(args.offset);
      const cols = sentimentCols(DEFAULT_SENTIMENT_MODEL);
      const where: string[] = [];
      const params: Bindable[] = [];

      // A requested filter whose column this revision lacks is an error, not a
      // dropped clause: silently returning the unfiltered corpus reads as "every
      // article is Très négatif". Reachable on a cache predating the
      // generation-2 sentiment columns.
      for (const f of [
        { field: "polarity", value: polarity.canonical, column: cols.polarity },
        { field: "centrality", value: centrality.canonical, column: cols.centrality },
        { field: "subjectivity", value: subjectivity.canonical, column: cols.subjectivity },
      ]) {
        if (!f.value) continue;
        if (!schema.has(f.column)) {
          return errorResult({
            error: `This dataset revision has no ${f.column} column, so ${f.field} cannot be filtered`,
          });
        }
        where.push(foldedEquals(q(f.column)));
        params.push(f.value);
      }
      // Asked for and unavailable is an error, not a dropped clause: the whole
      // point of this filter is to NARROW to contested articles, so silently
      // returning the uncontested ones alongside them inverts the answer.
      if (disputed.canonical && !schema.has(CONSENSUS_DISPUTE_COL)) {
        return errorResult({
          error: `This dataset revision has no ${CONSENSUS_DISPUTE_COL} column, so disputed cannot be filtered`,
        });
      }
      pipeValueFilterIfExists(schema, where, params, CONSENSUS_DISPUTE_COL, disputed.canonical);
      pipeValueFilterIfExists(schema, where, params, "country", country.canonical);
      const tagNote = await subjectFilter("articles", schema, where, params, args.subject);

      const env = await runListQuery({
        subset: "articles",
        where,
        params,
        cols: colsFor("articles", schema, "sentiment"),
        order: pubDateOrder(schema),
        limit,
        offset,
      });
      if (tagNote) env.note = tagNote;
      if (env.total_matches === 0) Object.assign(env, await didYouMean("articles", schema, args));
      return textResult(env);
    },
  );

  // === get_sentiment_distribution =========================================
  server.registerTool(
    "get_sentiment_distribution",
    {
      ...toolMeta("Aggregate AI sentiment"),
      description:
        'Aggregate AI labels over a shared selection. model:"all" compares independent annotators and their coverage; ' +
        'model:"consensus" reads the stored panel majority. compare_models and agreement_field give pairwise ' +
        "Cohen's kappa and quadratic weighted kappa, with explicit denominators. Labels are interpretations, not ground truth; " +
        "subjectivity is weak evidence, and results carry its caveat.",
      _meta: CHARTS_UI_META,
      inputSchema: z.strictObject({
        ...filterInputs(),
        model: z.string().optional().describe(
          `${SENTIMENT_MODEL_IDS.join(" | ")} | all | consensus; default ${DEFAULT_SENTIMENT_MODEL.id}. Vendor aliases accepted; retired models rejected.`,
        ),
        compare_models: z.tuple([z.string(), z.string()]).optional().describe('Pair of model IDs or aliases; requires model:"all"'),
        agreement_field: z.enum(["polarity", "centrality", "subjectivity"]).optional(),
      }),
      outputSchema: SENTIMENT_DISTRIBUTION_OUTPUT,
    },
    async (args) => {
      const schema = await ensureView("articles");
      const filtered = await selectionFilters("articles", schema, args);
      if (filtered.err) return errorResult(filtered.err);
      const { where, params, echo } = filtered;

      // Not validateEnum: the vendor shorthands are accepted but are not part of
      // the canonical vocabulary, so resolution and the valid_values list differ.
      const raw = args.model?.trim();
      const wantsAll = raw !== undefined && raw.toLowerCase() === "all";
      // "consensus" is NOT routed through resolveSentimentModel, and must never
      // be: no annotator produced those columns, so admitting it to the model
      // registry would let a derived aggregate be echoed back in a `model` field
      // that otherwise always names the exact model that judged.
      const wantsConsensus = raw !== undefined && raw.toLowerCase() === "consensus";
      const resolved =
        raw === undefined || raw === "" ? DEFAULT_SENTIMENT_MODEL : resolveSentimentModel(raw);
      if (raw && !wantsAll && !wantsConsensus && !resolved)
        return errorResult({ ...unknownModelError(raw), valid_values: [...SENTIMENT_MODEL_IDS, "all", "consensus"] });
      const requested = wantsAll ? "all" : wantsConsensus ? "consensus" : (resolved as SentimentModel).id;
      if ((args.compare_models || args.agreement_field) && !wantsAll) {
        return errorResult({ error: 'compare_models and agreement_field require model:"all"' });
      }

      // Only the models this revision actually carries. Asking for a missing
      // one is an error naming the real list, not a silent all-zero envelope.
      const available = SENTIMENT_MODELS.filter((m) => schema.has(sentimentCols(m).polarity));
      if (!available.length && !wantsConsensus) {
        return errorResult({ error: "This dataset revision carries no AI sentiment columns" });
      }
      if (!wantsAll && !wantsConsensus && !available.includes(resolved as SentimentModel)) {
        return errorResult({
          error: `Model '${requested}' is not in this dataset revision`,
          valid_values: available.map((m) => m.id),
        });
      }
      const models: SentimentModel[] = wantsAll || wantsConsensus ? [...available] : [resolved as SentimentModel];
      const [rowModel, colModel] = args.compare_models?.map(resolveSentimentModel) ?? available;
      const pair =
        rowModel && colModel && rowModel !== colModel && available.includes(rowModel) && available.includes(colModel)
          ? ([rowModel, colModel] as const)
          : undefined;
      if (wantsAll && !pair && (args.compare_models || args.agreement_field)) {
        return errorResult({ error: "Comparison requires two distinct available models", valid_values: available.map((m) => m.id) });
      }

      // With a keyword, the matching ids are scoped ONCE: the label pass, the
      // consensus queries, the agreement row and the pair matrix below would
      // otherwise each re-run the accent-folded match over the OCR.
      return withScope("articles", { where, params }, Boolean(args.keyword), async ({ params, whereSql }) => {
        // Every label column this call reports, counted in ONE pass beside the
        // total (see labelDistributions).
        const labelCols = [
          ...(wantsConsensus ? [] : models.flatMap((m) => Object.values(sentimentCols(m)))),
          ...(wantsConsensus || wantsAll ? [CONSENSUS_COLS.polarity, CONSENSUS_COLS.centrality] : []),
        ].filter((c) => schema.has(c));
        const [totalRaw, labels] = await Promise.all([
          queryScalarSingle<number | bigint>(`SELECT COUNT(*) FROM ${viewName("articles")} ${whereSql}`, params),
          labelDistributions(labelCols, whereSql, params),
        ]);
        const total = Number(totalRaw ?? 0);
        const payload: z.output<typeof SENTIMENT_DISTRIBUTION_OUTPUT> & ChartPayload<"sentiment"> & Record<string, unknown> = {
          view: VIEW.sentiment,
          model: requested,
          total_articles: total,
          filters: echo,
        };
        const note = joinNotes(await emptySelectionNote("articles", schema, total, args), filtered.note);
        if (note) payload.note = note;

        /** Polarity, centrality and subjectivity for one model, under this filter. */
        const distributionsFor = async (model: SentimentModel): Promise<ModelBlock> => {
          const cols = sentimentCols(model);
          const out: ModelBlock = {};
          // Read from the one counting pass rather than a GROUP BY per column.
          const tally = (col: string) => (schema.has(col) ? (labels.get(col) ?? {}) : undefined);
          const polarity = tally(cols.polarity);
          const centrality = tally(cols.centrality);
          const subjectivity = tally(cols.subjectivity);
          if (polarity) out.polarity_distribution = polarity;
          if (centrality) out.centrality_distribution = centrality;
          // Subjectivity is an ordinal LABEL, so the distribution is the answer and
          // the scalars are derived: mean_rank/median_rank come from ranking the
          // five labels 1-5 in TypeScript, not from anything stored. They are named
          // `_rank` for that reason — a bare `mean: 2.12` reads as "21% subjective"
          // to anyone assuming a normalised score, and here it is not even a score.
          if (subjectivity) {
            const distribution = subjectivity;
            const ranked = Object.entries(distribution)
              .map(([label, n]) => ({ rank: subjectivityRank(label), n }))
              .filter((e): e is { rank: number; n: number } => e.rank !== undefined)
              .sort((a, b) => a.rank - b.rank);
            const scored = Object.values(distribution).reduce((a, b) => a + b, 0);
            if (scored) {
              const rankedN = ranked.reduce((a, e) => a + e.n, 0);
              // Median of an ordinal: the rank at which the cumulative count
              // crosses the halfway mark, not an average of the two middle values
              // — halfway between "Plutôt objectif" and "Mixte" is not a label.
              let cumulative = 0;
              let median: number | undefined;
              for (const e of ranked) {
                cumulative += e.n;
                if (cumulative >= rankedN / 2) {
                  median = e.rank;
                  break;
                }
              }
              out.subjectivity = {
                scale: `${SUBJECTIVITY_VALUES.join(" | ")} (ordinal, least to most subjective)`,
                scored,
                unscored: total - scored,
                distribution,
                ...(rankedN
                  ? {
                      mean_rank: Math.round((ranked.reduce((a, e) => a + e.rank * e.n, 0) / rankedN) * 1000) / 1000,
                      median_rank: median,
                      rank_scale: "1 = Très objectif … 5 = Très subjectif; derived here, not stored",
                    }
                  : {}),
                caveat: SUBJECTIVITY_CAVEAT,
              };
            }
          }
          // Coverage last, derived from the distributions above rather than from
          // fresh SQL. The panel's models do NOT all score the same articles, and
          // rowsToMap drops the unscored key, so a model that answered 200 fewer
          // articles than its neighbour looks identical to one that answered all
          // of them unless the denominator is stated outright.
          const coverage: Record<string, number> = {};
          const sum = (d: Record<string, number>) => Object.values(d).reduce((a, b) => a + b, 0);
          if (out.polarity_distribution) coverage.polarity = sum(out.polarity_distribution);
          if (out.centrality_distribution) coverage.centrality = sum(out.centrality_distribution);
          const subj = out.subjectivity;
          if (subj?.scored !== undefined) coverage.subjectivity = subj.scored;
          if (Object.keys(coverage).length) {
            coverage.matched_articles = total;
            out.coverage = coverage;
          }
          // A model-level caveat travels beside that model's numbers, from the
          // registry rather than from prose written here.
          if (model.caveat) out.model_caveat = model.caveat;
          return out;
        };

        /**
         * The panel's own conclusion, read from the precomputed columns rather
         * than recomputed here. Worth serving next to `agreement` precisely
         * because the two treat abstentions differently: `agreement` is measured
         * on articles EVERY model scored, so a row one model skipped leaves it
         * entirely, where the majority still decides that row on the votes cast.
         */
        const consensusBlock = async (): Promise<ModelBlock> => {
          const out: ModelBlock = {};
          const coverage: Record<string, number> = { matched_articles: total };
          let split: Record<(typeof DISPUTE_FIELDS)[number] | "any", number> | undefined;
          if (schema.has(CONSENSUS_DISPUTE_COL)) {
            // The FILTER placeholders sit in the SELECT list, so their parameters
            // bind BEFORE the WHERE clause's.
            const row = await queryOne(
              `SELECT ${DISPUTE_FIELDS.map((f) => `COUNT(*) FILTER (WHERE ${pipeValueEquals(q(CONSENSUS_DISPUTE_COL))}) AS ${f}`).join(", ")},
                      COUNT(*) FILTER (WHERE NULLIF(trim(${q(CONSENSUS_DISPUTE_COL)}), '') IS NOT NULL) AS any_field
               FROM ${viewName("articles")} ${whereSql}`,
              [...DISPUTE_FIELDS, ...params],
            );
            split = {
              polarite: Number(row?.polarite ?? 0),
              centralite: Number(row?.centralite ?? 0),
              subjectivite: Number(row?.subjectivite ?? 0),
              any: Number(row?.any_field ?? 0),
            };
          }
          for (const [field, col, disputeField] of [
            ["polarity", CONSENSUS_COLS.polarity, "polarite"],
            ["centrality", CONSENSUS_COLS.centrality, "centralite"],
          ] as const) {
            if (!schema.has(col)) continue;
            const dist = labels.get(col) ?? {};
            const decided = Object.values(dist).reduce((a, b) => a + b, 0);
            out[`${field}_distribution`] = dist;
            coverage[field] = decided;
            if (!split) continue;
            // Two reasons for having no majority, and only one is a finding: the
            // panel split, or too few models read the article to form one.
            coverage[`${field}_no_majority`] = split[disputeField];
            coverage[`${field}_under_two_votes`] = total - decided - split[disputeField];
          }
          // Subjectivity is a MEDIAN RANK stored as a float, not a label, so it
          // gets a numeric summary and never a SUBJECTIVITY_VALUES lookup: an
          // even number of voters lands on a half-rank that names no label.
          const subjCol = CONSENSUS_COLS.subjectivity;
          if (schema.has(subjCol)) {
            const rows = await query(
              `SELECT ${q(subjCol)} AS k, COUNT(*) AS c FROM ${viewName("articles")} ${whereSql} GROUP BY 1 ORDER BY 1`,
              params,
            );
            const ranks = rows
              .filter((r) => r.k !== null && r.k !== undefined && r.k !== "")
              .map((r) => ({ rank: Number(r.k), n: Number(r.c) }))
              .filter((e) => Number.isFinite(e.rank))
              .sort((a, b) => a.rank - b.rank);
            const scored = ranks.reduce((a, e) => a + e.n, 0);
            if (scored) {
              coverage.subjectivity = scored;
              let cumulative = 0;
              let median: number | undefined;
              for (const e of ranks) {
                cumulative += e.n;
                if (cumulative >= scored / 2) {
                  median = e.rank;
                  break;
                }
              }
              out.subjectivity_median_rank = {
                scale: `1 = ${SUBJECTIVITY_VALUES[0]} … 5 = ${SUBJECTIVITY_VALUES[4]}`,
                scored,
                mean: Math.round((ranks.reduce((a, e) => a + e.rank * e.n, 0) / scored) * 1000) / 1000,
                median,
                distribution: Object.fromEntries(ranks.map((e) => [String(e.rank), e.n])),
                note:
                  "Median of the votes cast, NOT a majority label, which is why it resolves for more articles " +
                  "than the two label fields. Half-ranks (1.5, 2.5, …) come from an even number of voters and " +
                  "correspond to no label; never map these back onto the five labels.",
                caveat: SUBJECTIVITY_CAVEAT,
              };
            }
          }
          if (split) {
            out.disputed = {
              ...split,
              note:
                "Fields the panel split on. On polarity and centrality a split leaves no majority, so the article " +
                "has no consensus value; on subjectivity the median still resolved, so a disputed row still carries " +
                "one. Read the articles behind these with search_by_sentiment(disputed=…).",
            };
          }
          if (schema.has(CONSENSUS_INSTRUMENT_COL)) {
            const rows = await query(
              `SELECT ${q(CONSENSUS_INSTRUMENT_COL)} AS k, COUNT(*) AS c FROM ${viewName("articles")} ${whereSql}
               GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
              params,
            );
            const ids = rows.filter((r) => r.k !== null && r.k !== "").map((r) => [String(r.k), Number(r.c)]);
            if (ids.length) out.instrument_ids = Object.fromEntries(ids);
          }
          out.coverage = coverage;
          out.note =
            "Majority of the generation-2 panel, computed upstream and served as stored; instrument_ids fingerprints " +
            "the panel and rule behind each row. The threshold follows " +
            "the votes ACTUALLY CAST (over half, minimum two), so an article one model skipped is still decided " +
            "by the rest, and these counts can exceed agreement.scored_by_all. coverage counts the articles without a " +
            "consensus by reason: NO MAJORITY (at least two votes, and the panel split) or under two votes (no majority " +
            "was possible, which is not disagreement). No single model produced these, so do not attribute them to one.";
          return out;
        };

        if (wantsConsensus) {
          if (!schema.has(CONSENSUS_COLS.polarity)) {
            return errorResult({ error: "This dataset revision carries no consensus columns" });
          }
          const consensus = await consensusBlock();
          Object.assign(payload, consensus, { note: joinNotes(payload.note, consensus.note) });
          return chartResult(payload);
        }

        if (!wantsAll) {
          Object.assign(payload, await distributionsFor(resolved as SentimentModel));
          return chartResult(payload);
        }

        const byModel: Record<string, ModelBlock> = {};
        // One block per model, fetched concurrently; assigned in panel order so
        // `by_model` keeps the same key order as `models`.
        const blocks = await Promise.all(models.map(distributionsFor));
        models.forEach((m, i) => {
          byModel[m.id] = itemAt(blocks, i);
        });
        payload.models = models.map((m) => m.id);
        payload.by_model = byModel;

        if (pair) {
          // Agreement is measured on polarity: the field most likely to differ
          // between models and the one whose number gets quoted the most.
          const cols = models.map((m) => q(sentimentCols(m).polarity));
          const scoredExpr = cols.map((c) => `NULLIF(trim(${c}), '') IS NOT NULL`).join(" AND ");
          const sameExpr = cols.slice(1).map((c) => `${cols[0]} = ${c}`).join(" AND ");
          const pairExprs = models.flatMap((a, i) =>
            models.slice(i + 1).map((b) => ({
              key: `${a.id}~${b.id}`,
              sql: `COUNT(*) FILTER (WHERE ${q(sentimentCols(a).polarity)} = ${q(sentimentCols(b).polarity)} AND ${scoredExpr})`,
            })),
          );
          const row = await queryOne(
            `SELECT COUNT(*) FILTER (WHERE ${scoredExpr}) AS scored,
                    COUNT(*) FILTER (WHERE ${scoredExpr} AND ${sameExpr}) AS unanimous,
                    ${pairExprs.map((p, i) => `${p.sql} AS pair_${i}`).join(", ")}
             FROM ${viewName("articles")} ${whereSql}`,
            params,
          );
          const scoredN = Number(row?.scored ?? 0);
          const unanimous = Number(row?.unanimous ?? 0);
          const pairwise: Record<string, number> = {};
          pairExprs.forEach((p, i) => {
            pairwise[p.key] = Number(row?.[`pair_${i}`] ?? 0);
          });
          // Every count here — unanimous AND each pairwise one — is measured on
          // the same base: articles all listed models scored. That is what makes
          // the pairs comparable with one another, and it is also why a model
          // with thinner coverage shrinks the base for pairs it is not part of.
          // Say so, and carry the caveat of any model whose coverage differs (a
          // short one shrinks the base; a wide one has rows the base leaves out)
          // rather than leaving a
          // reader to assume the base is the whole corpus.
          const shortfalls = models.filter((m) => m.caveat);
          payload.agreement = {
            field: "polarity",
            scored_by_all: scoredN,
            unanimous,
            unanimous_percent: scoredN ? Math.round((unanimous / scoredN) * 100) : 0,
            pairwise,
            base: `articles scored on polarity by all ${models.length} models (of ${total} matched)`,
            ...(shortfalls.length
              ? { base_caveats: Object.fromEntries(shortfalls.map((m) => [m.id, m.caveat as string])) }
              : {}),
          };

          const field = args.agreement_field ?? "polarity";
          const [a, b] = pair;
          if (!schema.has(sentimentCols(a)[field]) || !schema.has(sentimentCols(b)[field])) {
            return errorResult({ error: `Both selected models must have ${field} columns in this dataset revision` });
          }
          const labels = field === "polarity" ? POLARITY_VALUES : field === "centrality" ? CENTRALITY_VALUES : SUBJECTIVITY_VALUES;
          const cells = await query(
            `SELECT ${q(sentimentCols(a)[field])} AS ra, ${q(sentimentCols(b)[field])} AS rb, COUNT(*) AS c
             FROM ${viewName("articles")} ${whereSql} GROUP BY 1, 2 ORDER BY 1, 2`,
            params,
          );
          const counts: Record<string, Record<string, number>> = {};
          for (const r of cells) {
            const ka = String(r.ra ?? "");
            const kb = String(r.rb ?? "");
            if (!(labels as readonly string[]).includes(ka) || !(labels as readonly string[]).includes(kb)) continue;
            counts[ka] ??= {};
            counts[ka][kb] = Number(r.c);
          }
          const ordinal = labels.filter((label) => label !== "Non applicable");
          const metrics = agreementMetrics(counts, ordinal);
          payload.agreement_matrix = {
            rows: a.id, cols: b.id, field, counts, matched_articles: total, ...metrics,
            excluded_articles: total - metrics.common_scored,
            notes: [
              "Pair statistics use only articles with recognized labels from BOTH selected models; missing or unknown labels are excluded. The panel agreement above uses the all-model intersection.",
              "Cohen's kappa includes Non applicable; quadratic weighted kappa excludes it and uses weighted_n. Null means undefined (empty population or degenerate marginals). Agreement is not accuracy or calibrated confidence.",
              ...(field === "subjectivity" ? [SUBJECTIVITY_CAVEAT] : []),
            ],
          };
        }

        // "How often do they concur" is only half the question; the other half is
        // what the panel concluded. Attached here so a caller comparing the six
        // readings does not have to know a second call exists.
        if (schema.has(CONSENSUS_COLS.polarity)) payload.consensus = await consensusBlock();

        return chartResult(payload, { preserveNulls: true });
      });
    },
  );
}
