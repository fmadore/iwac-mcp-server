// The searchable text of the two large subsets, folded once and kept in memory.
//
// A keyword is compared with strip_accents(lower(text)). Over the full text of
// the articles and the periodicals, reading and folding that column is the
// whole cost of a keyword search: 1.0 s and 2.0 s on a desktop, 5 to 9 s on the
// one-core public host, paid again by every count, page and chart. The first
// keyword call copies the result of that work into a table, which takes about
// as long as one such search; later ones read it in 10 to 65 ms.
//
// The copy holds, column by column, exactly what the plain predicate computes,
// so a search answers the same with or without it (test/findability.test.mjs).
// It costs ~185 MB (December 2026), so a desktop install, which stays open for
// days between searches, gives it back after a quiet spell; the shared endpoint
// keeps it. IWAC_TEXT_CACHE=false does without.
import { setTimeout as delay } from "node:timers/promises";
import { ensureView, q, query, queryScalarSingle, viewGeneration, viewName } from "../../db.js";
import { config, type Subset } from "../../config.js";
import { REQUEST_DEADLINE_MS, requestSignal, requestSnapshots, runSharedWork, waitForSharedWork } from "../../request.js";
import { TEXT_COLS } from "./fields.js";
import { foldTextSql } from "./fold.js";

/** The others are matched in a few milliseconds as they are. */
const COPIED: ReadonlySet<Subset> = new Set<Subset>(["articles", "publications"]);

interface Copy {
  /** The view generation whose rows it holds (db.ts viewGeneration). */
  generation: number;
  table: string;
  ready: boolean;
  /** Nothing served this subset's keywords before it, so callers wait for it. */
  first: boolean;
  /** When a request last named the table. */
  usedAt: number;
  /** When the build failed, if it did. */
  failedAt?: number;
  job: Promise<void>;
}
const copies = new Map<Subset, Copy>();
let sequence = 0;

/** The table to match a keyword in, once it is built over the rows this request reads. */
export function foldedCopy(subset: Subset): string | undefined {
  const copy = copies.get(subset);
  if (!copy?.ready || copy.generation !== viewGeneration(subset)) return undefined;
  copy.usedAt = Date.now();
  return copy.table;
}

/** A copy no keyword has used for this long is dropped, unless `warmFoldedText`
 * asked to keep it. Far longer than any request, so none can still name it. */
const IDLE_MS = 15 * 60_000;
/** How long the plain path serves after a failed build before the next attempt:
 * the build may only have lacked memory for a moment. */
const RETRY_MS = 15 * 60_000;
let kept = false;
let idleTimer: NodeJS.Timeout | undefined;

/** Drop the copies idle at `now`; the next keyword search builds them again. */
export async function releaseIdleCopies(now = Date.now()): Promise<void> {
  const idle = [...copies].filter(([, copy]) => copy.ready && now - copy.usedAt >= IDLE_MS);
  for (const [subset] of idle) copies.delete(subset);
  for (const [, { table }] of idle) await query(`DROP TABLE IF EXISTS ${table}`);
}

function watchIdle(): void {
  if (kept || idleTimer) return;
  idleTimer = setInterval(() => {
    void runSharedWork(() => releaseIdleCopies()).catch((err) => console.error(`[iwac] warning: folded text not released: ${(err as Error).message}`));
    if (copies.size) return;
    clearInterval(idleTimer);
    idleTimer = undefined;
  }, 60_000);
  idleTimer.unref();
}

/**
 * Have the copy ready before a keyword filter is built. The first call waits
 * for it: a plain scan would take as long. After a dataset refresh the plain
 * path answers until the new copy is built, and for a while after a failed build.
 */
export async function prepareFoldedText(subset: Subset): Promise<void> {
  if (!config.textCache || !COPIED.has(subset)) return;
  const schema = await ensureView(subset);
  const generation = viewGeneration(subset);
  const failedAt = copies.get(subset)?.failedAt;
  if (failedAt !== undefined && Date.now() - failedAt >= RETRY_MS) copies.delete(subset);
  const current = copies.get(subset);
  // A request that started before a refresh still reads the older files.
  if (current && generation < current.generation) return;
  let copy = current;
  if (copy?.generation !== generation) {
    const made: Copy = {
      generation, table: `__folded_${subset}_${++sequence}`, ready: false, first: !current, usedAt: Date.now(), job: Promise.resolve(),
    };
    made.job = runSharedWork(() => build(subset, schema, made, current), { snapshots: requestSnapshots() }).catch((err) => {
      made.failedAt = Date.now();
      console.error(`[iwac] warning: no folded copy of ${subset}, keyword searches stay slower: ${(err as Error).message}`);
    });
    copies.set(subset, made);
    copy = made;
    watchIdle();
  }
  if (copy.first) await waitForSharedWork(copy.job);
}

async function build(subset: Subset, schema: Set<string>, copy: Copy, previous: Copy | undefined): Promise<void> {
  if (previous) {
    // Requests already running may still name the old table; none outlives its
    // deadline. Dropping it first keeps two copies from adding up.
    await previous.job;
    await delay(REQUEST_DEADLINE_MS + 5_000, undefined, { ref: false, signal: requestSignal() });
    await query(`DROP TABLE IF EXISTS ${previous.table}`);
  }
  const columns = TEXT_COLS[subset].filter((column) => schema.has(column));
  if (!columns.length) return;
  const folded = columns.map((column) => `${foldTextSql(q(column))} AS ${q(column)}`).join(", ");
  try {
    await query(`CREATE OR REPLACE TABLE ${copy.table} AS SELECT "o:id" AS __id, ${folded} FROM ${viewName(subset)}`);
    // The copy is read back by id, one row for one row.
    if (!(await queryScalarSingle<boolean>(`SELECT COUNT(*) = COUNT(DISTINCT __id) FROM ${copy.table}`)))
      throw new Error("o:id is not unique in this dataset revision");
  } catch (err) {
    await query(`DROP TABLE IF EXISTS ${copy.table}`).catch(() => {});
    throw err;
  }
  copy.usedAt = Date.now();
  copy.ready = true;
}

/** Build both copies without waiting and keep them, so every search on a shared
 * endpoint is a fast one. */
export function warmFoldedText(): void {
  if (!config.textCache) return;
  kept = true;
  void runSharedWork(async () => {
    for (const subset of COPIED) await prepareFoldedText(subset);
  }, { untimed: true }).catch((err) => console.error(`[iwac] folded text not prepared: ${(err as Error).message}`));
}
