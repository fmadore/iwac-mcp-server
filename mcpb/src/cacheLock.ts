import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { requestSignal } from "./request.js";

/** Identifies this process among any earlier one that had the same pid: in a
 * container the server is often pid 1 on every start. */
const BOOT_ID = randomUUID();

interface LockOwner {
  pid?: number;
  host?: string;
  boot?: string;
  started_at?: string;
}

async function readOwner(lock: string): Promise<LockOwner | undefined> {
  try {
    return JSON.parse(await fs.readFile(path.join(lock, "owner.json"), "utf8")) as LockOwner;
  } catch {
    return undefined;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether a lock's owner is certainly gone: it was taken on THIS host (a pid
 * means nothing across containers sharing a volume), and its process no
 * longer exists, or carries our pid but an earlier boot. Anything less certain
 * (no owner file yet, an older lock without host or boot, a pid now reused by
 * another process) counts as alive, so a live download is never stolen.
 */
export function ownerIsGone(owner: LockOwner | undefined): boolean {
  if (!owner || typeof owner.pid !== "number" || !owner.host || !owner.boot) return false;
  if (owner.host !== os.hostname()) return false;
  if (owner.pid === process.pid) return owner.boot !== BOOT_ID;
  return !processExists(owner.pid);
}

const sameOwner = (a: LockOwner | undefined, b: LockOwner): boolean =>
  a?.pid === b.pid && a?.boot === b.boot && a?.started_at === b.started_at;

/**
 * Move a dead owner's lock aside. The rename is atomic, so of several
 * processes reclaiming at once only one moves it; and if the directory moved
 * turns out to be a fresh lock taken in between, it is put back.
 */
export async function reclaim(lock: string, stale: LockOwner): Promise<void> {
  const tomb = `${lock}.stale-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    await fs.rename(lock, tomb);
  } catch {
    return; // someone else moved it first, or it was released
  }
  if (!sameOwner(await readOwner(tomb), stale)) {
    await fs.rename(tomb, lock).catch(() => {});
    return;
  }
  console.error(`[iwac] reclaimed a cache lock left by stopped process ${stale.pid}: ${lock}`);
  await fs.rm(tomb, { recursive: true, force: true });
}

/** How often a lock's holder shows it is alive, and how long a lock may show
 * nothing before a waiter gives up on it. An object so tests can shorten them. */
export const lockTiming = { heartbeatMs: 5_000, silentMs: 30_000 };

const lastBeat = async (lock: string): Promise<number | undefined> =>
  fs.stat(lock).then((s) => s.mtimeMs, () => undefined);

/**
 * Cross-process exclusion. Never steal a lock based only on elapsed time:
 * a large download may still be alive. A lock whose owner process is gone
 * from this host (a hard kill, a crash) is reclaimed.
 *
 * A holder touches the lock directory every few seconds, and a waiter waits
 * for as long as it sees that happen: another client's first download can take
 * minutes, and failing beside it would tell the user to delete a lock in use.
 * A lock that shows no sign of life for 30 s (its host is gone, or an older
 * version holds it) fails and names the directory. `maxWaitMs` bounds the wait
 * for a caller that has something else to serve. Readers use committed files.
 */
export async function withCacheLock<T>(
  directory: string,
  fn: () => Promise<T>,
  options: { maxWaitMs?: number } = {},
): Promise<T> {
  const lock = path.join(directory, ".iwac-write-lock");
  const started = Date.now();
  // Compared with itself only, never with this host's clock, which need not
  // agree with that of a shared volume.
  let beat: number | undefined;
  let beatSeen = started;
  while (true) {
    requestSignal()?.throwIfAborted();
    try {
      await fs.mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = await readOwner(lock);
      if (owner && ownerIsGone(owner)) {
        await reclaim(lock, owner);
        continue;
      }
      const latest = await lastBeat(lock);
      if (latest !== beat) {
        beat = latest;
        beatSeen = Date.now();
      }
      if (Date.now() - beatSeen > lockTiming.silentMs)
        throw new Error(
          `Cache writer lock is busy: ${lock}. Retry; if its owner has stopped, remove this lock directory.`,
        );
      if (options.maxWaitMs !== undefined && Date.now() - started > options.maxWaitMs)
        throw new Error(`Another process is still updating the cache in ${directory}.`);
      await delay(100, undefined, { signal: requestSignal() });
    }
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    void fs.utimes(lock, now, now).catch(() => {});
  }, lockTiming.heartbeatMs);
  heartbeat.unref();
  try {
    const owner: LockOwner = {
      pid: process.pid,
      host: os.hostname(),
      boot: BOOT_ID,
      started_at: new Date().toISOString(),
    };
    await fs.writeFile(path.join(lock, "owner.json"), JSON.stringify(owner));
    return await fn();
  } finally {
    clearInterval(heartbeat);
    await fs.rm(lock, { recursive: true, force: true });
  }
}
