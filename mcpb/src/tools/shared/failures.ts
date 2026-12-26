import { INTERNAL_ERROR, INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/server";
import {
  datasetsStillLoading,
  preparationsStillRunning,
  REQUEST_DEADLINE_MS,
  requestDeadlineExpired,
  withRequest,
} from "../../request.js";
import type { ErrorCode } from "./results.js";

/** Why a request got no answer, in words for the model. */
export interface RequestFailure {
  body: { error: string; still_loading?: string[] };
  code: ErrorCode;
}

/** True for the errors a call's own deadline produces: the aborted signal's
 * reason (also what an aborted fetch throws), a DuckDB statement interrupted
 * by withConnection, and a wait in the query queue cut short. */
function isAbortLike(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | undefined;
  return (
    e?.name === "TimeoutError" ||
    e?.name === "AbortError" ||
    /\binterrupt|cancelled while queued/i.test(String(e?.message ?? ""))
  );
}

/**
 * What a call that ran out of time tells the model, or undefined to let the
 * outcome through unchanged. The one place this mapping lives.
 *
 * Without it a first call that started a subset download (~185 MB for
 * articles) and outlived the 120 s deadline surfaced as the SDK's rendering of
 * the bare abort ("The operation was aborted due to timeout"), and the
 * fan-out tools (search, get_collection_stats) as "Hugging Face could not be
 * reached", though the download was healthy and still running. A client
 * cancellation is not a deadline: it propagates as itself.
 */
export function deadlineFailure(clientSignal: AbortSignal | undefined, deadlineMs: number, err?: unknown): RequestFailure | undefined {
  if (clientSignal?.aborted || !requestDeadlineExpired()) return undefined;
  const loading = datasetsStillLoading();
  if (loading.length > 0) {
    const which = loading.length === 1 ? `${loading[0]} subset` : `${loading.join(", ")} subsets`;
    return {
      body: {
        error:
          `The IWAC ${which} is still being downloaded in the background (a one-time download on first use, ` +
          "which goes on after this call). Retry in a minute.",
        still_loading: loading,
      },
      code: "unavailable",
    };
  }
  // The query encoder's one-time download (or another preparation) was still
  // running: say so, whichever of the call's waits the deadline cut first.
  const preparing = preparationsStillRunning();
  if (preparing.length > 0)
    return { body: { error: preparing.join(" "), still_loading: ["query encoder"] }, code: "unavailable" };
  // A returned tool error, or one with its own message, already says what happened.
  if (err === undefined || !isAbortLike(err)) return undefined;
  return {
    body: {
      error:
        `The query exceeded the ${Math.round(deadlineMs / 1000)} s time limit; narrow the selection ` +
        "(a shorter date range, a country or subset, a more specific keyword) and retry.",
    },
    code: "invalid_argument",
  };
}

/** A query that outgrew DuckDB's memory limit. DuckDB's own text advises
 * settings ("SET threads=X") that no caller can change, so it goes to the log. */
export function memoryFailure(err: unknown): RequestFailure | undefined {
  if (!(err instanceof Error) || !err.message.startsWith("Out of Memory Error")) return undefined;
  console.error(`[iwac] warning: ${err.message.split("\n", 1)[0]}`);
  return {
    body: { error: "The query needs more memory than this server allows; narrow it (fewer words, a country, a shorter date range) and retry." },
    code: "invalid_argument",
  };
}

/** withRequest for resources/read, which has no tool wrapper: a read that runs
 * out of time or memory throws the sentence a tool call would answer with. */
export function withResourceRead<T>(signal: AbortSignal, read: () => Promise<T>, deadlineMs = REQUEST_DEADLINE_MS): Promise<T> {
  return withRequest(
    signal,
    async () => {
      try {
        return await read();
      } catch (err) {
        const failure = deadlineFailure(signal, deadlineMs, err) ?? memoryFailure(err);
        if (failure) throw new ProtocolError(failure.code === "invalid_argument" ? INVALID_PARAMS : INTERNAL_ERROR, failure.body.error);
        throw err;
      }
    },
    { deadlineMs },
  );
}
