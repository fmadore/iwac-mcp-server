// Chart marks as controls: which element is a mark, how it is keyed, and how
// the keyboard moves between marks.
//
// Every mark used to be its own Tab stop, so a map of 2,000 points put 2,000
// presses between a reader and the buttons under it. Each chart is now ONE Tab
// stop (a roving tabindex): arrow keys move inside it, Home and End jump, Enter
// or Space opens.

const SELECTOR = "[data-key]";

export const marksIn = (root: ParentNode): SVGElement[] => [...root.querySelectorAll<SVGElement>(SELECTOR)];

/** The mark an event landed on or inside. */
export const markAt = (target: EventTarget | null): SVGElement | null =>
  (target as Element | null)?.closest?.<SVGElement>(SELECTOR) ?? null;

/**
 * A mark's key for the view tools. Every cell of a heatmap row (and every band
 * of a stacked bar) shares its `data-key`, so a mark that also carries
 * `data-key2` is keyed by the pair, as JSON; keyed by `data-key` alone, only
 * the first cell of each row could be listed or opened.
 */
export function markKey(el: Element): string | null {
  const key = el.getAttribute("data-key");
  if (!key) return null;
  const key2 = el.getAttribute("data-key2");
  return key2 === null ? key : JSON.stringify([key, key2]);
}

/** Make `el` the chart's Tab stop. */
export function rove(el: SVGElement): void {
  for (const mark of marksIn(el.closest("svg") ?? el)) mark.setAttribute("tabindex", mark === el ? "0" : "-1");
}

/** Name every mark and leave one Tab stop per chart. */
export function prepareMarks(root: ParentNode): void {
  for (const svg of root.querySelectorAll("svg")) {
    const marks = marksIn(svg);
    marks.forEach((el, i) => {
      el.setAttribute("tabindex", i ? "-1" : "0");
      el.setAttribute("role", "button");
      el.setAttribute(
        "aria-label",
        el.querySelector("title")?.textContent ?? el.getAttribute("data-key") ?? "Inspect sources",
      );
    });
    if (marks.length > 1) svg.setAttribute("aria-description", "Arrow keys move between marks, Enter opens one.");
  }
}

/** The mark an arrow, Home or End key leads to, if any. */
export function neighbour(el: SVGElement, key: string): SVGElement | undefined {
  let marks = marksIn(el.closest("svg") ?? el);
  if (key === "Home") return marks[0];
  if (key === "End") return marks.at(-1);
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0;
  if (!step) return undefined;
  // In a matrix, up and down stay in the column; everywhere else marks follow
  // the order they were drawn in, which is rank or time.
  const column = el.getAttribute("data-key2");
  if (column !== null && (key === "ArrowUp" || key === "ArrowDown"))
    marks = marks.filter((m) => m.getAttribute("data-key2") === column);
  return marks[marks.indexOf(el) + step];
}
