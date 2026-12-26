import { createHash } from "node:crypto";
import { foldKey, foldText, termMatcher } from "../shared/fold.js";
import { codePointBoundary } from "../shared/text.js";
import { CONTEXT_CHARS, type ConcordanceContext } from "../../viewContract.js";

/** Count literal matches with bounded context storage, including very long OCR. */
export function concordanceContexts(source: string, terms: string[], sourceField: string) {
  const normalized = source.normalize("NFC");
  const haystack = foldText(normalized);
  const reliableOffsets = normalized === source && haystack.length === source.length;
  const hash = createHash("sha256").update(source).digest("hex");
  const contexts: ConcordanceContext[] = [];
  const matchedTerms: string[] = [];
  const seen = new Set<string>();
  let matchCount = 0;
  for (const raw of terms) {
    const term = raw.trim();
    const key = foldKey(term);
    const matcher = termMatcher(term, haystack);
    if (!matcher || seen.has(key)) continue;
    seen.add(key);
    let coveredUntil = -1;
    let matched = false;
    for (const found of haystack.matchAll(matcher)) {
      const start = found.index;
      const end = start + found[0].length;
      matchCount++;
      matched = true;
      // A future fold that expands characters must never slice the source at
      // shifted positions. Counts still remain useful without contexts.
      if (haystack.length !== normalized.length || contexts.length >= 3 || start < coveredUntil) continue;
      const leftStart = codePointBoundary(normalized, Math.max(0, start - CONTEXT_CHARS));
      const rightEnd = codePointBoundary(normalized, Math.min(normalized.length, end + CONTEXT_CHARS));
      coveredUntil = rightEnd;
      contexts.push({
        term,
        match: normalized.slice(start, end),
        left: normalized.slice(leftStart, start),
        right: normalized.slice(end, rightEnd),
        ...(reliableOffsets ? { start, end, offset_unit: "utf16" as const } : {}),
      });
    }
    if (matched) matchedTerms.push(term);
  }
  return {
    contexts,
    matched_terms: matchedTerms,
    match_count: matchCount,
    source_field: sourceField,
    source_text_sha256: hash,
    source_offsets_available: reliableOffsets,
  };
}
