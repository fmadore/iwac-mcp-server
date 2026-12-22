// Evenly spaced time axes.
//
// The server returns only the buckets that hold something. Drawn as they come,
// 1975, 1990 and 1991 sit side by side and a fifteen-year silence disappears,
// so every yearly or monthly chart fills the gaps before it draws.

const YEAR = /^\d{4}$/;
const MONTH = /^(\d{4})-(\d{2})$/;
/** Longest axis still drawn with every bucket; past it a bar is under a pixel. */
const MAX_YEARS = 240;
const MAX_MONTHS = 800;

export interface TimeAxis {
  /** Buckets to draw, in order, with the empty ones filled in. */
  buckets: string[];
  /** Keys that are not a year or month ("(undated)", an interval): never drawn
   * as if they were one more year, so the view has to mention them. */
  other: string[];
  /** Set when the span is too long to fill, so the view can say so. */
  note?: string;
}

export function timeAxis(keys: Iterable<string>): TimeAxis {
  const all = [...new Set(keys)].sort();
  const pattern = all.some((k) => YEAR.test(k)) ? YEAR : MONTH;
  const buckets = all.filter((k) => pattern.test(k));
  const other = all.filter((k) => !pattern.test(k));
  const first = buckets[0];
  const last = buckets.at(-1);
  if (!first || !last) return { buckets, other };

  const monthly = pattern === MONTH;
  const index = (k: string): number => (monthly ? Number(k.slice(0, 4)) * 12 + Number(k.slice(5)) - 1 : Number(k));
  const name = (i: number): string =>
    monthly
      ? `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`
      : String(i).padStart(4, "0");
  const from = index(first);
  const length = index(last) - from + 1;
  if (length === buckets.length) return { buckets, other };
  if (length > (monthly ? MAX_MONTHS : MAX_YEARS)) {
    const unit = monthly ? "month" : "year";
    return { buckets, other, note: `The span is too long to draw every ${unit}: empty ${unit}s are skipped on the axis.` };
  }
  return { buckets: Array.from({ length }, (_, i) => name(from + i)), other };
}

/**
 * Axis text for a run of categories, blank where a label would crowd its
 * neighbour. A continuous run of years is labelled on round years (1970, 1975,
 * …) and a long run of months on its Januaries, rather than on every nth bucket
 * counted from wherever the data happens to start.
 */
export function axisTicks(categories: string[], maxTicks: number): string[] {
  const n = categories.length;
  if (n <= maxTicks) return categories;
  const round = (years: number): number => [1, 2, 5, 10, 20, 25, 50].find((s) => years / s <= maxTicks) ?? 100;
  const first = categories[0] ?? "";
  if (categories.every((c) => YEAR.test(c)) && Number(categories[n - 1]) - Number(first) === n - 1) {
    const step = round(n);
    return categories.map((c) => (Number(c) % step === 0 ? c : ""));
  }
  if (n >= 48 && categories.every((c) => MONTH.test(c))) {
    const step = round(n / 12);
    return categories.map((c) => (c.endsWith("-01") && Number(c.slice(0, 4)) % step === 0 ? c.slice(0, 4) : ""));
  }
  const every = Math.ceil(n / maxTicks);
  return categories.map((c, i) => (i % every === 0 ? c : ""));
}
