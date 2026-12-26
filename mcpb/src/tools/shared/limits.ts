

/** Maximum length of any single free-text field returned to the model. */
export const CHARACTER_LIMIT = 25000;

// -----------------------------------------------------------------------------
// Input capping (lenient clamp, not rejection)
// -----------------------------------------------------------------------------

export function capOffset(v: number | undefined): number {
  return Math.max(0, v ?? 0);
}

/**
 * A limit clamped to [min, max] that REMEMBERS the original request, so a tool can
 * surface a visible cap (`requested_limit` + `limit_warning`) instead of silently
 * truncating. A list that quietly returns 200 of the 500 rows asked for reads as
 * "that's all there is" — the opposite of what happened.
 *
 * `capped` covers BOTH bounds. The low end matters as much as the high one:
 * `limit: 0` used to return exactly one row with nothing saying why, which reads
 * as "the collection holds one match" — the same silent-truncation trap in
 * miniature.
 */
export interface ResolvedLimit {
  value: number;
  requested: number | undefined;
  capped: boolean;
  min: number;
  max: number;
  /** Why this call's maximum is lower than the tool's documented one, when it
   * is. Without it, a caller who asked for 100 and got 25 has no way to tell a
   * per-call cap from a typo in the docs. */
  reason?: string;
}

export function resolveLimit(
  v: number | undefined,
  def: number,
  max: number,
  { min = 1, reason }: { min?: number; reason?: string } = {},
): ResolvedLimit {
  const value = Math.max(min, Math.min(v ?? def, max));
  return { value, requested: v, capped: v !== undefined && v !== value, min, max, reason };
}

/** One sentence saying that `name` was clamped, or "" when it was not. */
export function limitSentence(limit: ResolvedLimit, name = "limit"): string {
  if (!limit.capped || limit.requested === undefined) return "";
  const bound = limit.requested > limit.max ? `exceeds the maximum ${limit.max}` : `is below the minimum ${limit.min}`;
  return `Requested ${name} ${limit.requested} ${bound}; applied ${limit.value}.${limit.reason && limit.requested > limit.max ? ` ${limit.reason}` : ""}`;
}

/** The visible-cap fields (`requested_limit` + `limit_warning`) for a clamped
 * limit, or {} when nothing was clamped. Single source of the warning wording. */
export function limitWarning(limit: ResolvedLimit): Record<string, unknown> {
  if (!limit.capped || limit.requested === undefined) return {};
  return { requested_limit: limit.requested, limit_warning: limitSentence(limit) };
}

/**
 * Longest string any argument may carry. Not advertised as `maxLength` in the
 * schemas: ~150 string fields would add ~900 tokens to every turn, past the
 * footprint ceiling, for a bound no legitimate call comes near (the longest
 * real inputs are semantic queries describing a photograph). Checked once, for
 * every tool and nested field, before any query runs (wrapToolCallback in
 * register.ts), and on the decoded selection of an iwac://export resource.
 */
export const MAX_INPUT_STRING_CHARS = 2_000;

/** The path of the first string in `value` longer than `max`, if any. */
export function overlongString(value: unknown, max = MAX_INPUT_STRING_CHARS, path = ""): string | undefined {
  if (typeof value === "string") return value.length > max ? path || "(argument)" : undefined;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = overlongString(item, max, `${path}[${i}]`);
      if (hit) return hit;
    }
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const hit = overlongString(item, max, path ? `${path}.${key}` : key);
      if (hit) return hit;
    }
  }
  return undefined;
}
