import { narrowSelection } from "../../selection.js";
import type { ViewResult } from "../shell.js";

interface Outlet {
  newspaper?: string | null;
  country?: string | null;
}

/** One title is one mark: two countries can each have a paper of that name. */
export const outletKey = (r: Outlet): string => JSON.stringify([r.newspaper, r.country]);

/** Open one newspaper's or periodical's coverage over time, in its own country. */
export function openOutlet(rows: Outlet[], country: string | null | undefined, subset: string): ViewResult["onMark"] {
  const byKey = new Map(rows.map((r) => [outletKey(r), r]));
  return (key, _key2, ctx) => {
    const row = byKey.get(key);
    if (!row?.newspaper) return;
    let selection = narrowSelection({ country: country ?? undefined }, "newspaper", row.newspaper);
    for (const c of row.country?.split("|").filter(Boolean) ?? []) selection = narrowSelection(selection, "country", c);
    void ctx.run("get_temporal_distribution", { subset, ...selection });
  };
}
