// Real Chromium complements the fast DOM harness: focus, iframe capabilities,
// narrow layouts and portable SVG rendering require a browser engine.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { withFixtureScope } from "./_fixture-client.mjs";

const BASE = {
  view: "temporal", subset: "articles", granularity: "year", filters: { keyword: "imam" },
  total_matches: 5, dated_count: 4, undated_count: 1, distribution: { 2000: 4 },
};
const READER = { view: "reader", id: "articles:101", title: "Source item", text: "Source text", url: "https://islam.zmo.de/source" };
const hostHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}iframe{display:block;border:0;width:100%;height:1400px}</style></head><body>
<iframe id="app" title="IWAC research view" sandbox="allow-scripts allow-same-origin" src="/app"></iframe>
<script>
const frame=document.getElementById('app');
window.host={ready:false,pending:[],responses:{},downloads:[],links:[],contexts:[],messages:[],displayRequests:[],displayPending:[],viewStates:[],deny:{},displayMode:'inline',forceDisplayMode:null,deferDisplay:false,
  send(message){frame.contentWindow.postMessage(message,location.origin)},
  payload(payload){this.send({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{content:[{type:'text',text:JSON.stringify(payload)}],structuredContent:payload}})},
  answer(id,payload,isError=false){this.send({jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(payload)}],structuredContent:payload,...(isError?{isError:true}:{})}})},
  context(context){this.send({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:context})},
  cancel(reason){this.send({jsonrpc:'2.0',method:'ui/notifications/tool-cancelled',params:{reason}})},
  request(id,method,params){this.send({jsonrpc:'2.0',id,method,params})}
};
window.addEventListener('message',event=>{
 if(event.source!==frame.contentWindow) return;
 const m=event.data,h=window.host;
 if(m.id!==undefined&&!m.method){h.responses[m.id]=m;return;}
 if(m.method==='ui/initialize'){
   h.init=m.params;
   const params=new URLSearchParams(location.search),minimal=params.has('minimal'),messageOnly=params.has('messageOnly'),structuredOnly=params.has('structuredOnly'),withViewState=params.has('viewState'),readOnlyViewState=params.has('viewStateReadOnly');
   const capabilities=minimal?{serverTools:{}}:{serverTools:{},downloadFile:{},openLinks:{},message:{text:{}},...(!messageOnly?{updateModelContext:structuredOnly?{structuredContent:{}}:{text:{}}}:{}),...(withViewState?{viewState:{maxBytes:4096,...(readOnlyViewState?{readOnly:true}:{})}}:{})};
   if(params.has('readOnly'))delete capabilities.serverTools;
   const savedRaw=params.get('savedState');
   const viewState=savedRaw?JSON.parse(savedRaw):null;
   h.send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:m.params.protocolVersion,hostInfo:{name:'browser-test',version:'1'},hostCapabilities:capabilities,hostContext:{theme:'light',displayMode:'inline',availableDisplayModes:minimal?['inline']:['inline','fullscreen'],...(withViewState?{viewState}:{})}}});h.ready=true;
 }else if(m.method==='tools/call')h.pending.push(m);
 else if(m.method==='ui/download-file'){h.downloads.push(m.params);h.send({jsonrpc:'2.0',id:m.id,result:{isError:Boolean(h.deny.downloadFile)}})}
 else if(m.method==='ui/open-link'){h.links.push(m.params);h.send({jsonrpc:'2.0',id:m.id,result:{isError:Boolean(h.deny.openLinks)}})}
 else if(m.method==='ui/message'){h.messages.push(m.params);h.send({jsonrpc:'2.0',id:m.id,result:{isError:Boolean(h.deny.message)}})}
 else if(m.method==='ui/update-model-context'){
   h.contexts.push(m.params);
   h.send(h.deny.context?{jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'Context update declined'}}:{jsonrpc:'2.0',id:m.id,result:{}});
 }
 else if(m.method==='ui/request-display-mode'){
   h.displayRequests.push(m.params);
   if(h.deferDisplay){h.displayPending.push(m);return;}
   h.displayMode=h.forceDisplayMode??m.params.mode;
   h.send({jsonrpc:'2.0',id:m.id,result:{mode:h.displayMode}});
 }
 else if(m.method==='ui/set-view-state'){
   h.viewStates.push(m.params.state);
   h.send({jsonrpc:'2.0',id:m.id,result:{}});
 }
});
</script></body></html>`;

await withFixtureScope(async (scope) => {
  const { client, close } = await scope.connect({ name: "browser-ui", stderr: "ignore" });
  const resource = await client.readResource({ uri: "ui://iwac/charts.html" });
  const html = resource.contents[0].text;
  await close();
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    // Exercise the app under its expected no-network, inline-script CSP.
    if (req.url === "/app") {
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:");
      res.end(html);
    } else res.end(hostHtml);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.IWAC_BROWSER_EXECUTABLE ? { executablePath: process.env.IWAC_BROWSER_EXECUTABLE } : {}),
    });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const url = `http://127.0.0.1:${server.address().port}`;
    const view = page.frameLocator("#app");
    const emit = async (payload) => {
      await page.evaluate((p) => window.host.payload(p), payload);
      await view.locator("h1").waitFor();
    };
    const lastCall = async () => {
      await page.waitForFunction(() => window.host.pending.length > 0);
      return page.evaluate(() => window.host.pending.shift());
    };
    const contextCount = () => page.evaluate(() => window.host.contexts.length);
    const lastContext = () => page.evaluate(() => window.host.contexts.at(-1));
    const flushFramesIn = (frame) => frame.locator("body").evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const flushFrames = () => view.locator("body").evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const expectContextAfter = async (previousCount) => {
      await page.waitForFunction((n) => window.host.contexts.length > n, previousCount);
      await flushFrames();
      const context = await lastContext();
      assert.ok(Buffer.byteLength(JSON.stringify(context)) < 14_000, "model context must stay compact");
      return context;
    };
    await page.goto(url);
    await page.waitForFunction(() => window.host?.ready);
    // The model's arguments arrive before the result: a status line with the
    // selection as chips replaces the boot text, and shares nothing yet.
    await page.evaluate(() => window.host.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { keyword: "imam" } } }));
    await view.locator(".pending[role=status]").filter({ hasText: "keyword: imam" }).waitFor();
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), "true");
    assert.equal(await contextCount(), 0, "a pending call must not update model context");
    await emit(BASE);
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), null);
    const initialContext = await expectContextAfter(0);
    assert.ok(JSON.stringify(initialContext).includes("imam"), JSON.stringify(initialContext));
    assert.equal(await page.evaluate(() => window.host.messages.length), 0, "context synchronization must not send a user message");

    // Honor the mode actually granted by the host, including denied expansion.
    await view.locator("#act-fullscreen").click();
    await page.waitForFunction(() => window.host.displayRequests.length === 1);
    await view.getByRole("button", { name: "Exit fullscreen", exact: true }).waitFor();
    await view.locator("#act-fullscreen").click();
    await view.getByRole("button", { name: "Fullscreen", exact: true }).waitFor();
    await page.evaluate(() => { window.host.forceDisplayMode = "inline"; });
    await view.locator("#act-fullscreen").click();
    await page.waitForFunction(() => window.host.displayRequests.length === 3);
    await view.getByRole("button", { name: "Fullscreen", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.host.displayRequests.at(-1).mode), "fullscreen");
    await page.evaluate(() => { window.host.forceDisplayMode = null; window.host.deferDisplay = true; });
    await view.locator("#act-fullscreen").click();
    await page.waitForFunction(() => window.host.displayPending.length === 1);
    // A newer host event (e.g. Escape) wins over the older request's late reply.
    await page.evaluate(() => window.host.context({ displayMode: "inline" }));
    await flushFrames();
    await page.evaluate(() => {
      const pending = window.host.displayPending.shift();
      window.host.send({jsonrpc:"2.0",id:pending.id,result:{mode:"fullscreen"}});
      window.host.deferDisplay = false;
    });
    await flushFrames();
    assert.equal(await view.locator("html").getAttribute("data-display-mode"), "inline");
    assert.equal(await view.locator("#act-fullscreen").textContent(), "Fullscreen");

    // Theme notifications change the drawing without duplicating research context.
    const beforeTheme = await contextCount();
    await page.evaluate(() => window.host.context({ theme: "dark" }));
    await view.locator('html[data-theme="dark"]').waitFor();
    await flushFrames();
    assert.equal(await contextCount(), beforeTheme);
    await page.evaluate(() => window.host.context({ theme: "light" }));
    await view.locator('html[data-theme="light"]').waitFor();

    await view.locator("#act-ask-selection").click();
    await page.waitForFunction(() => window.host.messages.length === 1);
    await view.locator("#act-ask-selection:not([aria-disabled])").waitFor();
    const message = await page.evaluate(() => window.host.messages[0]);
    assert.equal(message.role, "user");
    assert.ok(JSON.stringify(message).includes("imam"), "explicit question must retain its selection");

    // A long chart scrolls inside the chart area, not the entire mobile page.
    assert.ok(await view.locator("body").evaluate((body) => body.scrollWidth <= body.clientWidth + 1));
    const csv = view.locator("#act-csv");
    await csv.click();
    await page.waitForFunction(() => window.host.downloads.length === 1);
    await view.locator("#act-csv:not([aria-disabled])").waitFor();
    assert.equal(await csv.isEnabled(), true);
    assert.equal(await csv.textContent(), "Download CSV");
    await csv.click();
    await page.waitForFunction(() => window.host.downloads.length === 2);
    await page.evaluate(() => { window.host.deny.downloadFile = true; });
    await csv.click();
    await view.locator(".action-error").waitFor();
    assert.ok((await view.locator(".action-error").textContent()).length > 0, "resolved host refusal must be visible");
    await view.locator("#act-csv:not([aria-disabled])").waitFor();
    await page.evaluate(() => { window.host.deny.downloadFile = false; });

    // Navigate, preserve focus, then go Back while another request is pending.
    const beforeNavigation = await contextCount();
    await view.locator("#act-gran").click();
    const first = await lastCall();
    await page.evaluate(({ id, payload }) => window.host.answer(id, payload), { id: first.id, payload: { ...BASE, granularity: "month", distribution: { "2000-01": 4 } } });
    await view.locator("#act-back").waitFor();
    assert.ok(JSON.stringify(await expectContextAfter(beforeNavigation)).includes("month"));
    assert.equal(await view.locator("h1").evaluate((heading) => document.activeElement === heading), true);
    await view.locator("#act-group").click();
    const pending = await lastCall();
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), "true");
    const beforeBack = await contextCount();
    await view.locator("#act-back").click();
    assert.ok(JSON.stringify(await expectContextAfter(beforeBack)).includes("year"));
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), null);
    const beforeStale = await contextCount();
    await page.evaluate(({ id, payload }) => window.host.answer(id, payload), { id: pending.id, payload: { ...BASE, distribution: { 1900: 2 } } });
    await flushFrames();
    assert.equal(await contextCount(), beforeStale, "stale result must not update model context");
    assert.ok((await view.locator(".chart").textContent()).includes("2000"));

    await emit({ ...BASE, group_by: "country", distribution: undefined, distribution_by_group: { Benin: { 2000: 3 }, Togo: { 2000: 1 } } });
    // Windows high contrast must not flatten series colours: the legend swatch
    // keeps its palette colour, while axis text follows the system text colour.
    await page.emulateMedia({ forcedColors: "active" });
    const swatch = await view.locator(".swatch").first().evaluate((el) => [el.style.backgroundColor, getComputedStyle(el).backgroundColor]);
    assert.equal(swatch[1], swatch[0], "forced colours replaced a legend swatch");
    await page.emulateMedia({ forcedColors: "none" });
    await view.locator("#act-svg").click();
    await page.waitForFunction(() => window.host.downloads.length === 4);
    const svg = await page.evaluate(() => window.host.downloads.at(-1).contents[0].resource.text);
    const figure = await browser.newPage();
    await figure.goto(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    assert.equal(await figure.locator("parsererror").count(), 0,
      `export must parse as standalone XML: ${(await figure.locator("parsererror").allTextContents()).join(" ")}`);
    const visibleText = await figure.locator("text").allTextContents();
    assert.ok(visibleText.includes("Benin") && visibleText.includes("Togo"), "exported legend must be visible");
    assert.ok(visibleText.some((text) => text.includes("Selection: keyword: imam")));
    assert.ok(visibleText.some((text) => text.includes("no usable date")));
    assert.notEqual(await figure.locator("text").first().evaluate((el) => getComputedStyle(el).fill), "none");
    await figure.close();

    const beforeReader = await contextCount();
    await emit({ ...READER, text: "FULL_SOURCE_TEXT_MUST_NOT_ENTER_CONTEXT".repeat(1000) });
    const readerContext = JSON.stringify(await expectContextAfter(beforeReader));
    assert.ok(readerContext.includes("articles:101"));
    assert.ok(!readerContext.includes("FULL_SOURCE_TEXT_MUST_NOT_ENTER_CONTEXT"));
    await view.locator("#act-source").click();
    await page.waitForFunction(() => window.host.links.length === 1);
    await view.locator("#act-source:not([aria-disabled])").waitFor();
    assert.equal(await view.locator("#act-source").isEnabled(), true);
    await page.evaluate(() => { window.host.deny.openLinks = true; });
    await view.locator("#act-source").click();
    await view.locator(".action-error").waitFor();
    await view.locator("#act-source:not([aria-disabled])").waitFor();
    await page.evaluate(() => { window.host.deny.message = true; });
    await view.locator("#act-ask-selection").click();
    await page.waitForFunction(() => window.host.messages.length === 2);
    await view.locator(".action-error").waitFor();
    await view.locator("#act-ask-selection:not([aria-disabled])").waitFor();
    assert.ok((await view.locator(".action-error").textContent()).includes("Ask"));

    // View-local options synchronize, while failed requests retain prior context.
    const beforeCoverage = await contextCount();
    await emit({view:"coverage",subset:"articles",filters:{country:"Togo"},total_matches:3,source_field:"newspaper",
      rows:[{source:"Outlet",year:"2000",total:3,fulltext:2,embedded:1,scored:3}]});
    await expectContextAfter(beforeCoverage);
    const beforeOption = await contextCount();
    await view.locator("#act-metric").click();
    assert.ok(JSON.stringify(await expectContextAfter(beforeOption)).includes("embedded"));
    const beforeFailure = await contextCount();
    await view.locator("#act-read-items").click();
    const failure = await lastCall();
    await page.evaluate((id) => window.host.answer(id, {error:"Source unavailable"}, true), failure.id);
    await view.getByRole("alert").filter({hasText:"Source unavailable"}).waitFor();
    await flushFrames();
    assert.equal(await contextCount(), beforeFailure, "failed tool must not replace model context");
    await view.locator("#act-read-items").click();
    const cancelled = await lastCall();
    await page.evaluate(() => window.host.cancel("user action"));
    await view.getByRole("alert").filter({hasText:"Request cancelled"}).waitFor();
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), null);
    assert.equal(await view.locator(".chart svg").count(), 1);
    await page.evaluate(({id,payload}) => window.host.answer(id,payload), {id:cancelled.id,payload:READER});
    await flushFrames();
    assert.equal(await contextCount(), beforeFailure, "cancelled request must not replace the retained selection context");

    // Structured-only context hosts receive only the modality they negotiated.
    await page.goto(`${url}?structuredOnly=1`);
    await page.waitForFunction(() => window.host?.ready);
    await emit(READER);
    const structured = await expectContextAfter(0);
    assert.ok(JSON.stringify(structured.structuredContent).includes("articles:101"));
    assert.equal(structured.content, undefined);
    // A rejected automatic update is visible; explicit questions still carry
    // their own selection rather than relying on stale host context.
    await page.evaluate(() => { window.host.deny.context = true; });
    const beforeDeclined = await contextCount();
    await emit(BASE);
    await expectContextAfter(beforeDeclined);
    await view.locator("#selection-context-status").filter({hasText:"Could not share"}).waitFor();
    await view.locator("#act-ask-selection").click();
    await page.waitForFunction(() => window.host.messages.length === 1);
    assert.ok(JSON.stringify(await page.evaluate(() => window.host.messages[0])).includes("imam"));

    // A message-only host still gets the current selection in the explicit question.
    await page.goto(`${url}?messageOnly=1`);
    await page.waitForFunction(() => window.host?.ready);
    await emit(READER);
    await view.locator("#act-ask-selection").click();
    await page.waitForFunction(() => window.host.messages.length === 1);
    assert.equal(await contextCount(), 0);
    assert.ok(JSON.stringify(await page.evaluate(() => window.host.messages[0])).includes("articles:101"));

    // Hosts without openLinks/downloadFile still offer a copyable canonical URL.
    await page.goto(`${url}?minimal=1`);
    await page.waitForFunction(() => window.host?.ready);
    await emit(READER);
    assert.equal(await view.locator("#act-source").count(), 0);
    assert.equal(await view.locator("#act-json").count(), 0);
    assert.equal(await view.locator("#act-fullscreen").count(), 0);
    assert.equal(await view.locator("#act-ask-selection").count(), 0);
    assert.equal(await contextCount(), 0);
    assert.equal(await page.evaluate(() => window.host.messages.length), 0);
    const sourceUrl = view.getByRole("textbox", { name: "Canonical source URL" });
    assert.equal(await sourceUrl.inputValue(), READER.url);
    await sourceUrl.focus();
    assert.equal(await sourceUrl.evaluate((input) => input.selectionEnd - input.selectionStart), READER.url.length);

    await page.goto(`${url}?minimal=1&readOnly=1`);
    await page.waitForFunction(() => window.host?.ready);
    await emit(BASE);
    assert.equal(await view.locator("#act-read-items").count(), 0);
    await view.locator("#act-gran").click();
    await view.getByRole("alert").filter({hasText:"This host cannot open further IWAC results"}).waitFor();
    assert.equal(await page.evaluate(() => window.host.pending.length), 0);
    assert.equal(await view.locator("#root").getAttribute("aria-busy"), null);
    assert.deepEqual(pageErrors, []);
    // Layout, focus and XML need an engine: the DOM shim has none of them.
    {
      const lp = await browser.newPage({ viewport: { width: 390, height: 900 } });
      lp.on("pageerror", (error) => pageErrors.push(error.message));
      await lp.goto(url);
      await lp.waitForFunction(() => window.host?.ready);
      const lv = lp.frameLocator("#app");
      const show = async (payload) => {
        await lp.evaluate((p) => window.host.payload(p), payload);
        await lv.locator("h1").filter({ hasText: /./ }).waitFor();
        await flushFramesIn(lv);
      };
      const active = () => lv.locator("body").evaluate(() => {
        const el = document.activeElement;
        return el?.id || el?.getAttribute("data-key") || el?.tagName;
      });
      const viewBoxWidth = () => lv.locator(".chart svg").first().evaluate((svg) => svg.viewBox.baseVal.width);
      const failCall = async () => {
        await lp.waitForFunction(() => window.host.pending.length > 0);
        await lp.evaluate(() => window.host.answer(window.host.pending.shift().id, { error: "Source unavailable" }, true));
        await lv.getByRole("alert").filter({ hasText: "Source unavailable" }).waitFor();
      };
      const FIELD = {
        view: "field", subset: "articles", field: "subject", filters: {}, total_matches: 9,
        values: [{ value: "Hadj\u00a0: retour <1990> & suite", count: 5 }, { value: "Ramadan", count: 3 }, { value: "Mosquée", count: 1 }],
      };

      // Nothing is cut off by its SVG and nothing is too small to read, at a
      // phone's width and at a chat column's, in the usual font and in a much
      // wider one: the stack ends in whatever font the reader's system has.
      const MONTHS = { ...BASE, view: "lunar", distribution: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1).padStart(2, "0"), 400 + i])) };
      const SENTIMENT = { view: "sentiment", model: "m", total_articles: 16617, polarity_distribution: { Neutre: 16617 } };
      const STATS = { view: "collection", subsets: { articles: 16715, documents: 28 }, fulltext_coverage: { articles: { with_fulltext: 7546, total: 16715 } } };
      for (const [font, width] of [["", 390], ["", 760], ["monospace", 390], ["monospace", 760]]) {
        await lp.setViewportSize({ width, height: 900 });
        await lv.locator("body").evaluate((body, family) => { body.style.fontFamily = family; }, font);
        for (const payload of [BASE, FIELD, MONTHS, SENTIMENT, STATS]) {
          await show(payload);
          const bad = await lv.locator(".chart").evaluate((chart) =>
            [...chart.querySelectorAll("svg")].flatMap((svg) => {
              const box = svg.getBoundingClientRect();
              return [...svg.querySelectorAll("text")].flatMap((t) => {
                const r = t.getBoundingClientRect();
                const px = parseFloat(getComputedStyle(t).fontSize) * (box.width / svg.viewBox.baseVal.width);
                const cut = r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1;
                return cut || px < 8 ? [`"${t.textContent}" ${cut ? "is cut off" : `is ${px.toFixed(1)}px`}`] : [];
              });
            }));
          assert.deepEqual(bad, [], `${payload.view} at ${width}px${font ? ` in ${font}` : ""}`);
        }
      }

      await lv.locator("body").evaluate((body) => { body.style.fontFamily = ""; });

      // On a phone a small matrix fits; a wide one scrolls under row labels that
      // stay, and neither the scroll nor its clip ends up in an exported figure.
      await lp.setViewportSize({ width: 390, height: 900 });
      const names = Array.from({ length: 15 }, (_, i) => `Cohésion sociale ${i}`);
      await show({ view: "cooccurrence", field: "subject", subset: "articles", filters: {}, total_matches: 9,
        values: names.map((value) => ({ value, count: 9 })), matrix: names.map(() => names.map(() => 3)), top_pairs: [] });
      assert.equal(await lv.locator(".plot").first().evaluate((box) => box.scrollWidth - box.clientWidth), 0, "a 15-wide matrix must fit a phone");
      const years = Array.from({ length: 50 }, (_, i) => String(1970 + i));
      await show({ view: "coverage", subset: "articles", filters: {}, total_matches: 100, source_field: "newspaper",
        rows: ["La Nation", "Sidwaya"].flatMap((source) => years.map((year) => ({ source, year, total: 1, fulltext: 1 }))) });
      const scrolled = await lv.locator(".plot").first().evaluate(async (box) => {
        const label = box.querySelector(".stay text");
        const left = () => Math.round(label.getBoundingClientRect().left);
        const before = left();
        box.scrollLeft = 200;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const r = label.getBoundingClientRect();
        const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const past = document.elementFromPoint(r.right + 20, r.top + r.height / 2);
        return { by: box.scrollLeft, moved: left() - before, under: under?.closest("[data-key]") !== null, past: past?.closest("[data-key]") !== null };
      });
      assert.equal(scrolled.by, 200);
      assert.ok(Math.abs(scrolled.moved) <= 1, `row labels moved ${scrolled.moved}px`);
      assert.equal(scrolled.under, false, "a cell showed through a row label");
      assert.equal(scrolled.past, true, "the cells beside the labels must still answer");
      await lv.locator("#act-svg").click();
      await lp.waitForFunction(() => window.host.downloads.length === 1);
      const figure = await lp.evaluate(() => window.host.downloads.shift().contents[0].resource.text);
      assert.doesNotMatch(figure, /translateX|clip-path/);

      // A comparison is two columns, and its yearly bars stay wide enough to see.
      const COMPARE = {
        view: "comparison", subset: "articles", overlap: 0, rows: [],
        selections: [{ label: "A", filters: { country: "Benin" }, total: 5 }, { label: "B", filters: { country: "Togo" }, total: 7 }],
        temporal: { omitted_years: 0, rows: ["A", "B"].flatMap((selection) => years.map((year) => ({ selection, year, count: 1, denominator: 4, share: 0.25 }))) },
      };
      for (const [width, charts] of [[390, 2], [760, 1]]) {
        await lp.setViewportSize({ width, height: 900 });
        await show(COMPARE);
        await lv.locator("body").evaluate(async (_b, want) => {
          for (let i = 0; i < 100 && document.querySelectorAll(".plot").length !== want; i++) await new Promise((r) => setTimeout(r, 20));
        }, charts);
        const drawn = await lv.locator("body").evaluate(() => ({
          charts: document.querySelectorAll(".plot").length,
          bar: Math.min(...[...document.querySelectorAll(".plot rect")].map((r) => r.getBoundingClientRect().width)),
          table: (({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(document.querySelector(".scroll")),
        }));
        assert.equal(drawn.charts, charts, `comparison at ${width}px`);
        assert.ok(drawn.bar >= 2.5, `bars ${drawn.bar}px wide at ${width}px`);
        assert.equal(drawn.table, 0, "the summary table must not scroll sideways");
      }

      // Rotating a phone lays the chart out again and keeps the reader's place.
      await lp.setViewportSize({ width: 390, height: 900 });
      await show(BASE);
      const narrow = await viewBoxWidth();
      assert.ok(narrow < 390, `chart laid out ${narrow}px wide on a 390px page`);
      await lv.locator("details summary").first().click();
      await lp.setViewportSize({ width: 760, height: 900 });
      await lv.locator("body").evaluate(async (_b, before) => {
        for (let i = 0; i < 100 && document.querySelector(".chart svg").viewBox.baseVal.width === before; i++)
          await new Promise((resolve) => setTimeout(resolve, 20));
      }, narrow);
      assert.ok((await viewBoxWidth()) > narrow, "a wider page kept the narrow layout");
      assert.equal(await lv.locator("details").first().getAttribute("open"), "", "resizing closed the data table");

      // One Tab stop per chart, arrows inside it, focus kept when a query fails.
      await show(FIELD);
      const marks = lv.locator(".chart [data-key]");
      await marks.first().focus();
      await lp.keyboard.press("ArrowDown");
      assert.equal(await active(), "Ramadan");
      await lp.keyboard.press("Tab");
      assert.match(await active(), /^act-/, "Tab must leave the chart, not visit every bar");
      await lp.keyboard.press("Shift+Tab");
      assert.equal(await active(), "Ramadan", "Shift+Tab must return to the bar last visited");
      await lp.keyboard.press("Enter");
      await failCall();
      assert.equal(await active(), "Ramadan", "a failed query dropped focus");

      // A download leaves focus on its button, and the figure is the same XML
      // whatever the page's width, non-breaking spaces and markup included.
      await lp.setViewportSize({ width: 390, height: 900 });
      await show(FIELD);
      await lv.locator("#act-svg").focus();
      await lp.keyboard.press("Enter");
      await lp.waitForFunction(() => window.host.downloads.length === 1);
      await lv.locator("#act-svg:not([aria-disabled])").waitFor();
      assert.equal(await active(), "act-svg", "a download dropped focus");
      const exported = await lp.evaluate(() => window.host.downloads[0].contents[0].resource.text);
      const parsed = await lp.evaluate((text) => {
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        return {
          error: doc.querySelector("parsererror")?.textContent,
          titles: [...doc.querySelectorAll("title")].map((t) => t.textContent),
          chart: doc.querySelector("svg svg")?.getAttribute("width"),
          buttons: doc.querySelectorAll("[tabindex],[role=button]").length,
        };
      }, exported);
      assert.equal(parsed.error, undefined, "exported SVG is not well-formed");
      assert.ok(parsed.titles.some((t) => t.includes("Hadj\u00a0: retour <1990> & suite")), JSON.stringify(parsed.titles));
      assert.equal(parsed.buttons, 0);
      assert.ok(Number(parsed.chart) > 600, `a phone exported a ${parsed.chart}px figure`);
      assert.deepEqual(pageErrors, []);
      await lp.close();
    }
    const unsupported = await browser.newPage();
    await unsupported.addInitScript(() => { window.DecompressionStream = undefined; });
    await unsupported.goto(url);
    const fallback = unsupported.frameLocator("#app").getByRole("alert");
    await fallback.waitFor();
    assert.ok((await fallback.textContent()).includes("text results remain available"));
    await unsupported.close();
    // The view's own tools: the host lists them over the Apps channel and
    // calls them as the assistant would. They act only through what a person
    // could do: buttons, marks and follow-up queries via the host.
    {
      const tp = await browser.newPage();
      await tp.goto(url);
      await tp.waitForFunction(() => window.host?.ready);
      const tv = tp.frameLocator("#app");
      await tp.evaluate((p) => window.host.payload(p), BASE);
      await tv.locator("h1").waitFor();
      const ask = async (id, method, params) => {
        await tp.evaluate(([i, m, a]) => window.host.request(i, m, a), [id, method, params]);
        await tp.waitForFunction((i) => window.host.responses[i], id);
        return tp.evaluate((i) => window.host.responses[i], id);
      };
      const callTool = (id, name, args = {}) => ask(id, "tools/call", { name, arguments: args });
      const toolText = (r) => r.result?.content?.map((c) => c.text).join("") ?? JSON.stringify(r);
      const listed = await ask("t-list", "tools/list", {});
      assert.deepEqual(listed.result.tools.map((t) => t.name).sort(), ["describe_view", "open_chart_mark", "run_view_action", "show_result"]);
      for (const t of listed.result.tools) assert.ok(t.title && t.description.length <= 200 && t.inputSchema?.type === "object", JSON.stringify(t));
      const described = await callTool("t-describe", "describe_view");
      assert.ok(!described.result.isError, toolText(described));
      assert.ok(toolText(described).includes("imam") && toolText(described).includes("Chart marks"), toolText(described));
      assert.ok(!toolText(described).includes("fullscreen ="), "the display toggle must not be offered to the assistant");
      const refused = await callTool("t-refuse", "run_view_action", { id: "fullscreen" });
      assert.equal(refused.result.isError, true, toolText(refused));
      assert.equal(await tp.evaluate(() => window.host.displayRequests.length), 0);
      const missing = await callTool("t-missing", "open_chart_mark", { key: "no-such-mark" });
      assert.equal(missing.result.isError, true);
      // show_result goes through the host like a click, and Back returns.
      await tp.evaluate(() => window.host.request("t-show", "tools/call", { name: "show_result", arguments: { tool: "fetch", arguments: { id: "articles:101" } } }));
      await tp.waitForFunction(() => window.host.pending.length > 0);
      const forwarded = await tp.evaluate(() => window.host.pending.shift());
      assert.equal(forwarded.params.name, "fetch");
      assert.deepEqual(forwarded.params.arguments, { id: "articles:101" });
      await tp.evaluate(([id, payload]) => window.host.answer(id, payload), [forwarded.id, READER]);
      await tp.waitForFunction(() => window.host.responses["t-show"]);
      const shown = await tp.evaluate(() => window.host.responses["t-show"]);
      assert.ok(!shown.result.isError, toolText(shown));
      await tv.locator("h1").filter({ hasText: "Source item" }).waitFor();
      const back = await callTool("t-back", "run_view_action", { id: "back" });
      assert.ok(!back.result.isError && toolText(back).includes("imam"), toolText(back));
      await tv.locator("h1").filter({ hasNotText: "Source item" }).waitFor();
      // A tool without a view is refused by the schema, before any host call.
      const noview = await callTool("t-noview", "show_result", { tool: "search", arguments: { query: "imam" } });
      assert.ok(noview.error || noview.result?.isError, JSON.stringify(noview));
      assert.equal(await tp.evaluate(() => window.host.pending.length), 0);
      // An allowed tool whose result has no chart is still refused, not drawn.
      await tp.evaluate(() => window.host.request("t-nochart", "tools/call", { name: "show_result", arguments: { tool: "fetch", arguments: { id: "articles:1" } } }));
      await tp.waitForFunction(() => window.host.pending.length > 0);
      const plain = await tp.evaluate(() => window.host.pending.shift());
      await tp.evaluate((id) => window.host.answer(id, { results: [] }), plain.id);
      await tp.waitForFunction(() => window.host.responses["t-nochart"]);
      assert.equal((await tp.evaluate(() => window.host.responses["t-nochart"])).result.isError, true);
      // Back pressed while a query is loading is a success, and the dropped
      // query does not turn the call that started it into an error either.
      await tp.evaluate(() => window.host.request("t-slow", "tools/call", { name: "show_result", arguments: { tool: "fetch", arguments: { id: "articles:101" } } }));
      await tp.waitForFunction(() => window.host.pending.length > 0);
      const slow = await tp.evaluate(() => window.host.pending.shift());
      await tp.evaluate(([id, payload]) => window.host.answer(id, payload), [slow.id, READER]);
      await tv.locator("h1").filter({ hasText: "Source item" }).waitFor();
      await tp.evaluate(() => window.host.request("t-slow2", "tools/call", { name: "show_result", arguments: { tool: "fetch", arguments: { id: "articles:102" } } }));
      await tp.waitForFunction(() => window.host.pending.length > 0);
      const stale = await tp.evaluate(() => window.host.pending.shift());
      const racedBack = await callTool("t-race-back", "run_view_action", { id: "back" });
      assert.ok(!racedBack.result.isError, toolText(racedBack));
      await tp.evaluate(([id, payload]) => window.host.answer(id, payload), [stale.id, READER]);
      await tp.waitForFunction(() => window.host.responses["t-slow2"]);
      const staleShown = await tp.evaluate(() => window.host.responses["t-slow2"]);
      assert.ok(!staleShown.result.isError, toolText(staleShown));
      // Every heatmap cell is listed and reachable, not just the first per row.
      await tp.evaluate((p) => window.host.payload(p), {
        view: "cooccurrence", subset: "articles", field: "subject", filters: {}, total_matches: 12287,
        values: [{ value: "Prière", count: 2139 }, { value: "Hadj", count: 1917 }, { value: "Paix", count: 1894 }],
        matrix: [[2139, 354, 796], [354, 1917, 214], [796, 214, 1894]],
        top_pairs: [{ a: "Prière", b: "Paix", count: 796 }],
      });
      await tv.locator("h1").filter({ hasText: /co-/i }).waitFor();
      const cells = toolText(await callTool("t-cells", "describe_view"));
      assert.ok(cells.includes('["Prière","Hadj"]') && cells.includes('["Prière","Paix"]'), cells);
      assert.ok(cells.indexOf("View controls (labels are research data") < cells.indexOf('["Prière","Paix"]'), "mark inventory sits outside the data framing");
      await tp.evaluate(() => window.host.request("t-cell", "tools/call", { name: "open_chart_mark", arguments: { key: '["Prière","Paix"]' } }));
      await tp.waitForFunction(() => window.host.pending.length > 0);
      const cellCall = await tp.evaluate(() => window.host.pending.shift());
      assert.ok(JSON.stringify(cellCall.params.arguments).includes("Paix"), JSON.stringify(cellCall.params.arguments));
      await tp.evaluate(([id, payload]) => window.host.answer(id, payload), [cellCall.id, BASE]);
      await tp.waitForFunction(() => window.host.responses["t-cell"]);
      // Claude's side panel opens at about half the chat width, 320 px at the
      // least: nothing may force a horizontal scroll there.
      // Claude reports its side panel as `fullscreen`, so measure in that mode.
      await tp.setViewportSize({ width: 320, height: 720 });
      await tp.evaluate(() => window.host.context({ displayMode: "fullscreen", containerDimensions: { width: 320, height: 720 } }));
      await tv.locator("html[data-display-mode=fullscreen]").waitFor({ state: "attached" });
      await flushFramesIn(tv);
      // Every render case the DOM harness draws, not just the timeline.
      const { addOverviewCases } = await import("./app/cases-overview.mjs");
      const { addAggregateCases } = await import("./app/cases-aggregates.mjs");
      const { addMapCases } = await import("./app/cases-maps.mjs");
      const cases = [];
      addOverviewCases(cases);
      addAggregateCases(cases);
      addMapCases(cases);
      const overflowing = [];
      for (const [name, payload] of [["timeline", BASE], ...cases]) {
        await tp.evaluate((p) => window.host.payload(p), payload);
        await tv.locator("h1, .empty").first().waitFor();
        await flushFramesIn(tv);
        const overflow = await tv.locator("body").evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 0) overflowing.push(`${name} (+${overflow} px)`);
      }
      assert.deepEqual(overflowing, [], `views overflow a 320 px side panel: ${overflowing.join(", ")}`);
      await tp.close();
    }
    // ext-apps 2.1's WebMCP bridge stays off (webMcpBridge: false in charts.ts):
    // even when the frame's document exposes a model context holding a tool,
    // the view must neither read it nor serve it. The `tools` capability it
    // does advertise is for its own registered tools, checked above.
    const webMcp = await browser.newPage();
    await webMcp.addInitScript(() => {
      if (window === window.top) return;
      const calls = [];
      window.__webMcpCalls = calls;
      const tool = { name: "planted", description: "planted", inputSchema: { type: "object" } };
      document.modelContext = {
        registerTool: async () => { calls.push("registerTool"); },
        getTools: async () => { calls.push("getTools"); return [tool]; },
        executeTool: async () => { calls.push("executeTool"); return {}; },
        addEventListener: () => { calls.push("addEventListener"); },
        removeEventListener: () => {},
      };
    });
    await webMcp.goto(url);
    await webMcp.waitForFunction(() => window.host?.ready);
    const init = await webMcp.evaluate(() => window.host.init);
    assert.deepEqual(init.appCapabilities.tools, { listChanged: true }, JSON.stringify(init.appCapabilities));
    await webMcp.evaluate(() => window.host.request("w-list", "tools/list", {}));
    await webMcp.waitForFunction(() => window.host.responses["w-list"]);
    const bridged = await webMcp.evaluate(() => window.host.responses["w-list"].result.tools.map((t) => t.name));
    assert.ok(!bridged.includes("planted"), `a document.modelContext tool leaked into tools/list: ${bridged}`);
    assert.deepEqual(await webMcp.frameLocator("#app").locator("body").evaluate(() => window.__webMcpCalls), []);
    await webMcp.close();

    // ext-apps 2.2 viewState: toggles save via ui/set-view-state, reload
    // restores matching view options, readOnly hosts restore without saving,
    // and switching to another view clears the saved state.
    {
      const covPayload = {
        view: "coverage", subset: "articles", filters: { country: "Togo" }, total_matches: 3, source_field: "newspaper",
        rows: [{ source: "Outlet", year: "2000", total: 3, fulltext: 2, embedded: 1, scored: 3 }],
      };
      const vp = await browser.newPage();
      await vp.goto(`${url}?viewState=1`);
      await vp.waitForFunction(() => window.host?.ready);
      const vv = vp.frameLocator("#app");
      await vp.evaluate((p) => window.host.payload(p), covPayload);
      await vv.locator("h1").waitFor();
      assert.equal(await vp.evaluate(() => window.host.viewStates.length), 0, "initial render with empty options should not save");
      await vv.locator("#act-metric").click();
      await vp.waitForFunction(() => window.host.viewStates.length === 1);
      const saved = await vp.evaluate(() => window.host.viewStates[0]);
      assert.deepEqual(saved, { version: 1, view: "coverage", options: { metric: "embedded" } });
      // Navigating to another tool result clears the saved state.
      await vp.evaluate((p) => window.host.payload(p), BASE);
      await vp.waitForFunction(() => window.host.viewStates.length === 2);
      assert.equal(await vp.evaluate(() => window.host.viewStates[1]), null);
      // Reloading with saved state on a readOnly host restores options without saving.
      await vp.goto(`${url}?viewState=1&viewStateReadOnly=1&savedState=${encodeURIComponent(JSON.stringify(saved))}`);
      await vp.waitForFunction(() => window.host?.ready);
      await vp.evaluate((p) => window.host.payload(p), covPayload);
      await vv.locator("h1").waitFor();
      await flushFramesIn(vv);
      assert.ok((await vv.locator("#root").textContent()).includes("embedded"), "saved viewState metric should be restored on reload");
      await vv.locator("#act-metric").click();
      await flushFramesIn(vv);
      assert.equal(await vp.evaluate(() => window.host.viewStates.length), 0, "readOnly viewState host must not receive saves");
      await vp.close();
    }
    console.log("BROWSER APP CHECKS PASSED (Chromium, CSP, exports, fullscreen, context sync, view state, messages, focus, capabilities, WebMCP off)");
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
