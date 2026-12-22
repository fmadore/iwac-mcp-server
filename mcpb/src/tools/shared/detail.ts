import { ensureView, getById } from "../../db.js";
import { config, type Subset } from "../../config.js";
import { colsFor } from "./fields.js";
import { errorResult, textResult } from "./results.js";
import { attachOcrOrExcerpts } from "./text.js";

/**
 * The body of every get_<item> tool: one record's `detail` projection, or a
 * not-found error naming what was asked for.
 *
 * `text` names the long body column, which is capped (or replaced by keyword
 * excerpts) on the way out. Routing the five tools through one place is the
 * point: get_audiovisual was the one tool that returned its body raw, and a
 * transcription can run to ~470k characters.
 */
export async function detailResult(
  subset: Subset,
  label: string,
  id: number,
  text?: { key: string; keyword?: string; contextChars?: number; maxExcerpts?: number; offset?: number },
): Promise<ReturnType<typeof textResult> | ReturnType<typeof errorResult>> {
  const schema = await ensureView(subset);
  const row = await getById(subset, colsFor(subset, schema, "detail"), id);
  if (!row) return errorResult({ error: `${label} ${id} not found` });
  // Without this, a record whose body is withheld looked complete: over half
  // the articles carry no public OCR, and a keyword aimed at one was dropped
  // without a word.
  if (text && !String(row[text.key] ?? "").trim()) {
    row.note =
      `No ${text.key} for this item in this dataset` +
      (config.privateDataset ? "" : " (the public dataset carries text only where the source is public on islam.zmo.de)") +
      `${text.keyword ? "; the keyword was not looked for" : ""}. Cite its metadata and description, or open its url.`;
  }
  if (text) {
    const { key, keyword, ...opts } = text;
    attachOcrOrExcerpts(row, key, keyword, opts);
  }
  return textResult(row);
}
