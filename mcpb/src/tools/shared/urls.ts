import { z } from "zod";
import { ALL_SUBSETS, type Subset } from "../../config.js";
import { ensureView, q, query, viewName } from "../../db.js";
import { requestSignal } from "../../request.js";
import type { ErrorCode } from "./results.js";

// -----------------------------------------------------------------------------
// The canonical IWAC item URL, and every form of item reference a client may
// hand back. One module, so the URL a result carries and the URLs an input
// accepts cannot drift apart.
//
// Since IWAC-SEO 1.9.0 (islam.zmo.de, 2026-12-16) an item's public page is
//   https://islam.zmo.de/afrique_ouest/item/iwac-article-0000123
// named by the record's `dcterms:identifier` in the `iwac-<kind>-NNNNNNN`
// pattern, and `https://islam.zmo.de/afrique_ouest/item/<o:id>` for a record
// without one. The `/s/<slug>/item/<o:id>` form the dataset's `iwac_url` still
// stores answers a 301 to it. The URL is DERIVED here from `identifier` and
// `o:id` rather than read from `iwac_url`, so it is right before and after the
// dataset is regenerated, and on a pinned older revision.
// -----------------------------------------------------------------------------

export const IWAC_ORIGIN = "https://islam.zmo.de";

/** The site slug results cite: the French site, as before the change. */
export const IWAC_SITE_SLUG = "afrique_ouest";

/** Both public sites; an input URL may name either. */
export const IWAC_SITE_SLUGS = ["afrique_ouest", "westafrica"] as const;

/** `<origin>/<slug>`: the item path is `${IWAC_SITE_BASE}/item/<segment>`. */
export const IWAC_SITE_BASE = `${IWAC_ORIGIN}/${IWAC_SITE_SLUG}`;

/**
 * An item identifier as IWAC-SEO reads it (`iwac-collection-…` names item sets,
 * which no subset holds). The same text serves DuckDB's `regexp_full_match`
 * (RE2) and JavaScript.
 */
export const IWAC_IDENTIFIER_PATTERN = "iwac-(article|issue|video|document|image|reference|index)-[0-9]{7}";
const IDENTIFIER_RE = new RegExp(`^${IWAC_IDENTIFIER_PATTERN}$`);

/** The subset holding each identifier kind (checked against the December 2026 dataset). */
export const IDENTIFIER_SUBSET: Record<string, Subset> = {
  article: "articles",
  issue: "publications",
  video: "audiovisual",
  document: "documents",
  image: "images",
  reference: "references",
  index: "index",
};

/**
 * The record's IWAC identifier, or undefined. `identifier` can hold more than
 * one pipe-separated value, and on index and reference records other ids
 * (Wikidata, ORCID…) share it: the `iwac-` value is chosen, never the first,
 * as IWAC-SEO chooses it.
 */
export function iwacIdentifier(stored: unknown): string | undefined {
  if (typeof stored !== "string") return undefined;
  return stored
    .split("|")
    .map((part) => part.trim())
    .find((part) => IDENTIFIER_RE.test(part));
}

/** The canonical page of a record: its IWAC identifier when it has one, else its `o:id`. */
export function canonicalUrl(id: string | number, identifier?: unknown): string {
  return `${IWAC_SITE_BASE}/item/${iwacIdentifier(identifier) ?? String(id).trim()}`;
}

/**
 * `canonicalUrl` as a SQL expression over a subset's view, for every projection
 * that returns `url`. A revision without the `identifier` column falls back to
 * the `o:id` form. Requires `o:id`.
 */
export function canonicalUrlSql(schema: Set<string>): string {
  const oid = `CAST(${q("o:id")} AS VARCHAR)`;
  if (!schema.has("identifier")) return `'${IWAC_SITE_BASE}/item/' || ${oid}`;
  const iwac =
    `list_filter(list_transform(str_split(coalesce(CAST(${q("identifier")} AS VARCHAR), ''), '|'), ` +
    `lambda x: trim(x)), lambda x: regexp_full_match(x, '${IWAC_IDENTIFIER_PATTERN}'))[1]`;
  return `'${IWAC_SITE_BASE}/item/' || coalesce(${iwac}, ${oid})`;
}

// -----------------------------------------------------------------------------
// Input: every way a client may name one item.
// -----------------------------------------------------------------------------

/**
 * A parsed item reference, before any lookup.
 *   id          an `o:id`, with the subset when the reference named one
 *               (`category` keeps a namespace prefix that names no subset, so
 *               the caller can refuse it with the valid list)
 *   identifier  an IWAC identifier, whose kind names the subset
 */
export type ItemRef =
  | { kind: "id"; id: string; subset?: Subset; category?: string }
  | { kind: "identifier"; identifier: string; subset: Subset };

const isSubset = (s: string): s is Subset => (ALL_SUBSETS as string[]).includes(s);

/** The last path segment of an IWAC item URL, or undefined for any other URL. */
function itemUrlSegment(raw: string): string | undefined {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : /^(www\.)?islam\.zmo\.de\//i.test(raw) ? `https://${raw}` : "";
  if (!withScheme) return undefined;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || !/^(www\.)?islam\.zmo\.de$/i.test(url.hostname)) return undefined;
  // `/s/<slug>/item/<seg>` (before IWAC-SEO 1.9.0) and `/<slug>/item/<seg>` (since).
  const m = /^\/(?:s\/)?([a-z_]+)\/item\/([^/]+)\/?$/i.exec(url.pathname);
  if (!m?.[1] || !m[2] || !(IWAC_SITE_SLUGS as readonly string[]).includes(m[1].toLowerCase())) return undefined;
  try {
    return decodeURIComponent(m[2]);
  } catch {
    return undefined;
  }
}

/** Whether `raw` is an item URL on islam.zmo.de (either site, old or new form). */
export function isIwacItemUrl(raw: string): boolean {
  return itemUrlSegment(raw.trim()) !== undefined;
}

/** A bare segment: an IWAC identifier or a numeric `o:id`. */
function segmentRef(segment: string): ItemRef | null {
  const lower = segment.trim().toLowerCase();
  const m = IDENTIFIER_RE.exec(lower);
  if (m?.[1]) {
    const subset = IDENTIFIER_SUBSET[m[1]];
    return subset ? { kind: "identifier", identifier: lower, subset } : null;
  }
  return /^\d+$/.test(lower) ? { kind: "id", id: lower } : null;
}

/**
 * Parse an item reference in any accepted form:
 *   - a namespaced id, `articles:28576` (what `search` returns; unchanged)
 *   - an item URL on either site, old (`/s/afrique_ouest/item/28576`) or new
 *     (`/westafrica/item/28576`, `/afrique_ouest/item/iwac-article-0000123`)
 *   - a bare IWAC identifier, `iwac-article-0000123`
 *   - a bare `o:id`, `28576` (subset unknown)
 * Null for anything else. `<subset>:<iwac identifier>` is accepted too.
 */
export function parseItemRef(raw: string): ItemRef | null {
  const value = raw.trim();
  if (!value) return null;
  const segment = itemUrlSegment(value);
  if (segment !== undefined) return segmentRef(segment);
  // Any other URL (another host, an item set, a media page) names no item.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(www\.)?islam\.zmo\.de\//i.test(value)) return null;
  const namespaced = /^([a-z_]+):(.+)$/i.exec(value);
  if (namespaced?.[1] && namespaced[2] !== undefined) {
    const category = namespaced[1].toLowerCase();
    const rest = namespaced[2].trim();
    const inner = segmentRef(rest);
    if (inner?.kind === "identifier") return isSubset(category) ? inner : { kind: "id", id: rest, category };
    return isSubset(category) ? { kind: "id", id: rest, subset: category } : { kind: "id", id: rest, category };
  }
  return segmentRef(value);
}

/**
 * The id input of a get_* tool: a number, as published to the client. Results
 * carry ids as strings, and `search` as `articles:28576`, so both are read
 * too, as is a page URL that ends in the number.
 */
export const itemId = (subset: Subset) =>
  z.preprocess(
    (value) => {
      const ref = typeof value === "string" ? parseItemRef(value) : null;
      return ref?.kind === "id" && (ref.subset ?? subset) === subset && !ref.category && /^\d+$/.test(ref.id) ? Number(ref.id) : value;
    },
    z.number({ error: "Pass the item's number. `fetch` takes any id, identifier or item URL." }).int(),
  );

export interface ResolvedItem {
  subset: Subset;
  id: string;
}

export type Resolution =
  | { ok: true; item: ResolvedItem }
  | { ok: false; error: string; candidates?: string[]; code?: ErrorCode };

/** The SQL predicate "`identifier` holds this value among its pipe-separated ones". */
export const IDENTIFIER_MATCH_SQL = `list_contains(list_transform(str_split(coalesce(CAST(${q("identifier")} AS VARCHAR), ''), '|'), lambda x: lower(trim(x))), ?)`;

/**
 * The `o:id` an IWAC identifier names. A scan of one column of one subset
 * (measured at ~10 ms warm on the 16,715 articles of December 2026, the
 * largest subset), so no index is kept. An identifier on two rows is reported
 * as ambiguous rather than resolved to one of them.
 */
export async function resolveIdentifier(identifier: string, subset: Subset): Promise<Resolution> {
  const schema = await ensureView(subset);
  if (!schema.has("identifier") || !schema.has("o:id")) {
    return { ok: false, error: `This dataset revision has no identifier column for ${subset}; pass '${subset}:<number>' instead.` };
  }
  const rows = await query(
    `SELECT CAST(${q("o:id")} AS VARCHAR) AS id FROM ${viewName(subset)} WHERE ${IDENTIFIER_MATCH_SQL} ORDER BY id LIMIT 5`,
    [identifier.toLowerCase()],
  );
  const first = rows[0];
  if (!first) return { ok: false, error: `No ${subset} item with identifier '${identifier}'.` };
  if (rows.length > 1) {
    const candidates = rows.map((r) => `${subset}:${String(r.id)}`);
    return { ok: false, error: `Identifier '${identifier}' names more than one ${subset} record; pass one of the ids.`, candidates };
  }
  return { ok: true, item: { subset, id: String(first.id) } };
}

/**
 * The subset holding a bare `o:id` (an un-namespaced number or a numeric URL).
 * Omeka ids are unique per installation, but every subset is checked and two
 * hits are reported as ambiguous rather than guessed between. A subset that
 * cannot be loaded is skipped while another holds the id; when none does, the
 * item may be in the one that failed, so "not found" would be a false absence.
 */
export async function resolveBareId(id: string, subsets: readonly Subset[] = ALL_SUBSETS): Promise<Resolution> {
  const failed: Subset[] = [];
  const hits = await Promise.all(
    subsets.map(async (subset) => {
      try {
        const schema = await ensureView(subset);
        if (!schema.has("o:id")) return [];
        const rows = await query(`SELECT 1 FROM ${viewName(subset)} WHERE CAST(${q("o:id")} AS VARCHAR) = ? LIMIT 1`, [id]);
        return rows.length ? [subset] : [];
      } catch {
        requestSignal()?.throwIfAborted();
        failed.push(subset);
        return [];
      }
    }),
  );
  const found = hits.flat();
  const first = found[0];
  if (!first && failed.length) {
    return {
      ok: false,
      code: "unavailable",
      error: `Id '${id}' is in none of the categories that could be loaded, but ${failed.join(", ")} could not be. Retry shortly.`,
    };
  }
  if (!first) return { ok: false, error: `No IWAC item with id '${id}'.` };
  if (found.length > 1) {
    const candidates = found.map((s) => `${s}:${id}`);
    return { ok: false, error: `Id '${id}' exists in more than one category; pass one of the namespaced ids.`, candidates };
  }
  return { ok: true, item: { subset: first, id } };
}
