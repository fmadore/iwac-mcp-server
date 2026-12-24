import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { foldSmallGroups, sharePercent } from "../src/tools/stats.js";

describe("foldSmallGroups", () => {
  const months = Array.from({ length: 24 }, (_, i) => `${2000 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
  const series = (n: number) => Object.fromEntries(months.map((m) => [m, n]));
  const sum = (s: Record<string, Record<string, number>>) => Object.values(s).flatMap(Object.values).reduce((a, b) => a + b, 0);
  const counts = { small: series(1), large: series(9), middle: series(5) };

  it("leaves an answer that fits alone, and one group however long", () => {
    assert.equal(foldSmallGroups(counts, undefined, 10_000), undefined);
    assert.equal(foldSmallGroups({ only: series(1) }, undefined, 10), undefined);
  });

  it("keeps the largest groups whole and the total intact", () => {
    const folded = foldSmallGroups({ ...counts, tiny: series(1) }, undefined, JSON.stringify(counts).length + 10);
    assert.deepEqual(Object.keys(folded?.counts ?? {}), ["large", "middle", "(other groups)"]);
    assert.deepEqual(folded?.counts["(other groups)"], series(2));
    assert.deepEqual([folded?.kept, folded?.others], [2, 2]);
    assert.equal(sum(folded?.counts ?? {}), sum(counts) + 24);
  });

  it("folds the denominators the same way, including a group with no numerator", () => {
    const folded = foldSmallGroups(counts, { ...counts, unmatched: series(7) }, 1_000);
    assert.deepEqual(Object.keys(folded?.denominators ?? {}), ["large", "(other groups)"]);
    assert.deepEqual(folded?.denominators?.["(other groups)"], series(13));
    assert.deepEqual(Object.keys(folded?.counts["(other groups)"] ?? {}), months);
  });
});

describe("sharePercent", () => {
  it("divides each bucket by its own base, and keeps a small share visible", () => {
    assert.deepEqual(
      sharePercent({ all: { 1995: 5, 1996: 1, 1997: 3 } }, { all: { 1995: 10, 1996: 4_000, 1998: 7, 1999: 0 } }),
      { all: { 1995: 50, 1996: 0.025, 1998: 0 } },
    );
  });
  it("counts a group without a match as 0 of its items", () => {
    assert.deepEqual(sharePercent({}, { Togo: { 2001: 3 } }), { Togo: { 2001: 0 } });
  });
});
