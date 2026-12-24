// Marks as one Tab stop per chart, what a redraw must keep, and the rendering
// rules that need the whole app rather than one primitive. Called in order by
// test/app.test.mjs; layout, focus and real key presses are Chromium's
// (test/app.browser.test.mjs).

export async function markAndRedrawChecks({ fail, dom, rootEl, elements, outbound, deliver, take, flush, renderPayload, BASE, press, answer }) {
  const keydown = async (el, key) => {
    const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
    event.key = key;
    el?.dispatchEvent(event);
    await flush();
  };
  const stops = () => [...rootEl.querySelectorAll('[data-key][tabindex="0"]')].map((m) => m.getAttribute("data-key2") ?? m.getAttribute("data-key"));

  // One Tab stop per chart, moved by the arrows; a matrix moves by row and column.
  {
    await renderPayload({ view: "newspapers", total_articles: 6, newspapers: ["A", "B", "C"].map((newspaper, i) => ({ newspaper, article_count: 3 - i })) });
    if (stops().length !== 1) fail(`a ranked chart has ${stops().length} Tab stops instead of 1`);
    await keydown(rootEl.querySelector('[tabindex="0"][data-key]'), "ArrowDown");
    if (!stops()[0]?.includes('"B"')) fail(`ArrowDown moved to ${stops()[0]}`);
    await keydown(rootEl.querySelector('[tabindex="0"][data-key]'), "End");
    if (!stops()[0]?.includes('"C"') || stops().length !== 1) fail("End did not reach the last mark");

    await renderPayload({
      view: "cooccurrence", subset: "articles", field: "subject", filters: {}, total_matches: 9,
      values: ["A", "B", "C"].map((value) => ({ value })), matrix: [[9, 2, 3], [2, 9, 4], [3, 4, 9]],
    });
    await keydown(rootEl.querySelector('[data-key="A"][data-key2="C"]'), "ArrowDown");
    const at = rootEl.querySelector('[data-key][tabindex="0"]');
    if (at?.getAttribute("data-key") !== "B" || at.getAttribute("data-key2") !== "C") fail("ArrowDown left its heatmap column");
  }

  // The label of a bar is part of its target, not only the coloured rect.
  {
    await renderPayload({ view: "field", subset: "articles", field: "subject", filters: {}, total_matches: 3, values: [{ value: "Hadj", count: 2 }] });
    outbound.length = 0;
    [...rootEl.querySelectorAll("svg text")].find((t) => t.textContent === "Hadj")?.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await flush();
    const call = take((m) => m.method === "tools/call");
    if (call?.params.arguments.exact?.subject?.[0] !== "Hadj") fail("clicking a bar's label opened nothing");
    if (call) await answer(call, BASE);
  }

  // Undated and unnamed coverage cells open nothing, so they are not buttons.
  {
    await renderPayload({
      view: "coverage", subset: "articles", filters: {}, source_field: "newspaper", total_matches: 6,
      rows: [
        { source: "Le Pays", year: "2003", total: 3 },
        { source: "Le Pays", year: "(undated)", total: 1 },
        { source: "(missing)", year: "2003", total: 2 },
      ],
    });
    if (rootEl.querySelectorAll("svg [data-key]").length !== 1) fail("inert coverage cells are announced as buttons");
    const labels = [...rootEl.querySelectorAll("svg text")].map((t) => t.textContent);
    if (labels.indexOf("(undated)") < labels.indexOf("2003")) fail("(undated) is drawn before the years");
  }

  // A redraw of the same payload keeps the open data table.
  await renderPayload(BASE);
  rootEl.querySelector("details")?.setAttribute("open", "");
  deliver({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "light" } });
  await flush();
  if (!rootEl.querySelector("details")?.hasAttribute("open")) fail("a theme change closed the data table");
  await renderPayload({ ...BASE, distribution: { 2004: 1 } });
  if (rootEl.querySelector("details")?.hasAttribute("open")) fail("a new result inherited the previous one's open table");

  // The denominator on screen is not offered again.
  {
    const share = { ...BASE, distribution: { 2003: 5 }, denominators: { all: { 2003: 10 } } };
    await renderPayload({ ...share, normalize_by: "scope" });
    if (!elements.get("act-searchable") || elements.get("act-scope")) fail("scope shares offer the wrong denominators");
    await renderPayload({ ...share, normalize_by: "searchable" });
    if (elements.get("act-searchable")) fail("the active denominator is still offered");
    const call = await press("act-scope");
    if (call && call.params.arguments.normalize_by !== "scope") fail("the collection share asked for another denominator");
    if (call) await answer(call, BASE);
  }

  // Reader: the title's language, its own capitals, and no URL that is not there.
  {
    await renderPayload({ view: "reader", id: "articles:1", title: "le hadj de 1990", text: "Texte" });
    const h1 = rootEl.querySelector("h1");
    if (h1?.getAttribute("lang") !== "fr" || h1.textContent !== "le hadj de 1990") fail("reader title lost its language or its case");
    if (rootEl.innerHTML.includes("undefined") || rootEl.querySelector(".source-url")) fail("reader shows a URL the item does not have");
  }

  // The export writes no HTML-only entity and leaves the button attributes out.
  {
    await renderPayload({ view: "field", subset: "articles", field: "subject", filters: {}, total_matches: 3, values: [{ value: "Hadj\u00a0: retour", count: 2 }] });
    const call = await press("act-svg", "ui/download-file");
    if (call) {
      const svg = call.params.contents[0]?.resource?.text ?? "";
      if (!svg.includes("retour") || svg.includes('role="button"') || svg.includes("tabindex")) fail("SVG export kept interactive attributes");
      deliver({ jsonrpc: "2.0", id: call.id, result: {} });
      await flush();
    }
  }
}
