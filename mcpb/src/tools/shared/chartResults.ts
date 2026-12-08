import type { ChartOnlyData, ChartModelPayload, ChartPayload, ViewName } from "../../viewContract.js";
import { structuredResult, viewResult } from "./results.js";

/** Check known chart fields at construction without changing the wire schema. */
export function chartResult<K extends ViewName, P extends { view: K } & Record<string, unknown>>(
  payload: P & { view: K } & NoInfer<ChartPayload<K>>,
  options?: { preserveNulls?: boolean },
) {
  return structuredResult(payload, options);
}

/** Model summaries cannot accidentally include the chart-only fields. */
export function chartViewResult<K extends keyof ChartOnlyData, P extends { view: K } & Record<string, unknown>>(
  payload: P & { view: K } & NoInfer<ChartModelPayload<K>>,
  viewData: NoInfer<ChartOnlyData[K]>,
) {
  return viewResult(payload, viewData);
}
