import { test } from "node:test";
import assert from "node:assert/strict";
import { agreementMetrics } from "../src/tools/shared/agreement.js";
import { requireSemanticFilters } from "../src/tools/_semantic.js";
import { colsFor, labelledBy } from "../src/tools/shared/fields.js";
import { DEFAULT_SENTIMENT_MODEL, sentimentCols } from "../src/tools/shared/sentiment.js";

test("kappa uses each pair's marginals and keeps ordinal denominator explicit", () => {
  // 20 observations, 80% agreement, 50% chance agreement => kappa 0.6.
  const result = agreementMetrics({ a: { a: 8, b: 2 }, b: { a: 2, b: 8 } }, ["a", "b"]);
  assert.equal(result.common_scored, 20);
  assert.equal(result.kappa, 0.6);
  assert.equal(result.weighted_kappa, 0.6);
  const nonordinal = agreementMetrics({ a: { a: 8, b: 2 }, b: { a: 2, b: 8 }, "Non applicable": { "Non applicable": 10 } }, ["a", "b"]);
  assert.equal(nonordinal.common_scored, 30);
  assert.equal(nonordinal.weighted_n, 20);
  assert.equal(nonordinal.weighted_kappa, 0.6);
});

test("weighted kappa squares the distance between ordinal labels", () => {
  // Two labels cannot tell a squared weight from a linear one; three can.
  // 10 pairs, uniform on the diagonal but for one a/c: observed 4, and the
  // expected disagreement from the marginals (4,3,3)x(3,3,4) is 137.
  const counts = { a: { a: 3, c: 1 }, b: { b: 3 }, c: { c: 3 } };
  const expected = 1 * (4 * 3 + 3 * 3 + 3 * 4 + 3 * 3) + 4 * (4 * 4 + 3 * 3);
  assert.equal(agreementMetrics(counts, ["a", "b", "c"]).weighted_kappa, 1 - (10 * 4) / expected);
  // Swapping the raters changes nothing; swapping the order of the scale does.
  const swapped = { a: { a: 3 }, b: { b: 3 }, c: { a: 1, c: 3 } };
  assert.equal(agreementMetrics(swapped, ["a", "b", "c"]).weighted_kappa, 1 - 40 / expected);
  assert.notEqual(agreementMetrics(counts, ["a", "c", "b"]).weighted_kappa, 1 - 40 / expected);
});

test("empty or degenerate marginals do not produce misleading kappa or NaN", () => {
  for (const counts of [{}, { a: { a: 12 } }] as Record<string, Record<string, number>>[]) {
    const result = agreementMetrics(counts, ["a", "b"]);
    assert.equal(result.kappa, null);
    assert.equal(result.weighted_kappa, null);
  }
  assert.equal(agreementMetrics({}, ["a", "b"]).agreement_percent, null);
  assert.equal(agreementMetrics({ a: { b: 5 }, b: { a: 5 } }, ["a", "b"]).kappa, -1);
});

test("inline sentiment identifies its scorer only when a label is projected", () => {
  const schema = new Set(["o:id", sentimentCols(DEFAULT_SENTIMENT_MODEL).polarity]);
  // On the record itself when it is read alone, once for the list otherwise.
  for (const view of ["detail", "fetch"] as const) {
    assert.match(colsFor("articles", schema, view), /'claude-haiku-5-5' AS sentiment_model/);
    assert.doesNotMatch(colsFor("articles", new Set(["o:id"]), view), /sentiment_model/);
  }
  for (const view of ["summary", "triage", "sentiment"] as const) assert.doesNotMatch(colsFor("articles", schema, view), /sentiment_model/);
  assert.deepEqual(labelledBy([{ id: 1 }, { id: 2, polarity: "" }]), { sentiment_model: "claude-haiku-5-5" });
  assert.deepEqual(labelledBy([{ id: 1 }]), {});
});

test("semantic prefilters reject absent requested columns", () => {
  assert.throws(() => requireSemanticFilters(new Set(), { country: "Benin" }), /no country column/);
  assert.doesNotThrow(() => requireSemanticFilters(new Set(), { country: undefined }));
});
