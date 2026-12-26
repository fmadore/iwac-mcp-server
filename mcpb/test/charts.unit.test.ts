// Unit tests for the MCP App chart kernel, the place map, the co-mention
// network and the PCA projection. Split from the former test/unit.test.ts
// (November 2026); `npm run test:unit` runs it (tsx --test).
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  bubbleMap,
  columns,
  donut,
  forceGraph,
  gantt,
  gauge,
  heatmapMatrix,
  horizontalBar,
  pairedBars,
  scatter,
  squarify,
  ticks,
  treemap,
} from "../src/app/svg.js";
import { BASEMAP, BASEMAP_BOUNDS } from "../src/app/basemap.js";
import { project2d } from "../src/pca.js";
import { csv, csvCell } from "../src/app/shell.js";
import { fit, fmtInt, fmtShare, setChartWidth, textWidth, THOUSANDS_SEP } from "../src/app/theme.js";
import { axisTicks, timeAxis } from "../src/app/timeAxis.js";
import { lunarView } from "../src/app/views/lunar.js";
import { placesView } from "../src/app/views/places.js";
import { attentionView, comparisonView, recordsView } from "../src/app/views/research.js";
import { semanticMapView } from "../src/app/views/semanticMap.js";
import { sentimentView } from "../src/app/views/sentiment.js";
import type { ViewResult } from "../src/app/shell.js";
import { carryFilters, temporalView } from "../src/app/views/temporal.js";
import { topicsView } from "../src/app/views/topics.js";
import { renderView, VIEWS } from "../src/app/views/index.js";
import { VIEW } from "../src/tools/appUi.js";
import { at } from "./_must.js";

// -----------------------------------------------------------------------------
// MCP App chart kernel (src/app/*) — pure string/geometry helpers, so they test
// in Node with no DOM. test/app.test.mjs covers the DOM-and-transport half by
// booting the real bundle.
// -----------------------------------------------------------------------------

describe("chart kernel", () => {
  it("ticks round the axis up to a 1/2/5 step", () => {
    assert.deepEqual(ticks(97), { max: 100, values: [0, 25, 50, 75, 100] });
    assert.deepEqual(ticks(3), { max: 3, values: [0, 1, 2, 3] });
    // A degenerate peak must still produce a drawable axis rather than NaNs.
    assert.deepEqual(ticks(0), { max: 1, values: [0, 1] });
    assert.equal(ticks(12287).max >= 12287, true);
  });

  it("squarify covers the rect exactly and keeps input order", () => {
    const rect = { x: 0, y: 0, w: 400, h: 200 };
    const values = [50, 30, 12, 5, 3];
    const boxes = squarify(values, rect);
    assert.equal(boxes.length, values.length);
    const area = boxes.reduce((a, b) => a + b.w * b.h, 0);
    assert.ok(Math.abs(area - rect.w * rect.h) < 1, `area ${area} != ${rect.w * rect.h}`);
    // Bigger value => bigger cell, and every cell stays inside the rect.
    assert.ok(at(boxes, 0).w * at(boxes, 0).h > at(boxes, 4).w * at(boxes, 4).h);
    for (const b of boxes) {
      assert.ok(b.x >= -0.01 && b.y >= -0.01, "cell starts outside the rect");
      assert.ok(b.x + b.w <= rect.w + 0.01 && b.y + b.h <= rect.h + 0.01, "cell overflows the rect");
    }
  });

  it("squarify degrades safely on empty or zero input", () => {
    assert.deepEqual(squarify([], { x: 0, y: 0, w: 10, h: 10 }), []);
    const zero = squarify([0, 0], { x: 0, y: 0, w: 10, h: 10 });
    assert.equal(zero.length, 2);
    assert.ok(zero.every((b) => b.w === 0 && b.h === 0));
  });

  it("charts escape data into markup", () => {
    // A newspaper title with an ampersand or quote must not break out of the
    // attribute it lands in; nothing here is ever set as HTML by the host.
    const svg = horizontalBar({
      items: [{ label: '"Le <b>Soir</b>" & co', value: 3 }],
      ariaLabel: "test",
      clickable: true,
    });
    assert.ok(!svg.includes("<b>"), "unescaped markup leaked into the chart");
    assert.ok(svg.includes("&#38;"), "ampersand was not escaped");
    // The whole attribute, escaped, so a quote in the data cannot close it early.
    // (The check this replaces ran on text already split past `data-key=`, so
    // it could never fail.)
    assert.ok(svg.includes('data-key="&#34;Le &#60;b&#62;Soir&#60;/b&#62;&#34; &#38; co"'), "data-key was not escaped");
  });

  // The views' listeners select `.hit[data-key]`, so a clickable mark without the
  // class is dead, and charts.ts still makes it keyboard-focusable as a button.
  // Four primitives used to emit data-key alone.
  it("every clickable primitive marks its keys with class hit, once", () => {
    const drawn: Record<string, string> = {
      columns: columns({ categories: ["a", "b"], series: [{ label: "s", values: [1, 2] }], clickable: true }),
      horizontalBar: horizontalBar({ items: [{ label: "a", value: 1 }], clickable: true }),
      gantt: gantt({ rows: [{ label: "a", start: 1990, end: 2000 }], clickable: true }),
      treemap: treemap({ items: [{ label: "a", value: 1 }], clickable: true }),
      heatmapMatrix: heatmapMatrix({ rows: ["a"], cols: ["b"], values: [[1]], clickable: true }),
      bubbleMap: bubbleMap({
        countries: BASEMAP,
        bounds: BASEMAP_BOUNDS,
        points: [{ label: "Ouagadougou", lat: 12.37, lng: -1.53, value: 3 }],
        choropleth: { Benin: 2 },
        clickable: true,
      }),
      forceGraph: forceGraph({ nodes: [{ label: "a", weight: 1 }, { label: "b", weight: 2 }], edges: [], clickable: true }),
      scatter: scatter({ points: [{ x: 0, y: 0, label: "a" }, { x: 1, y: 1, label: "b" }], clickable: true }),
    };
    for (const [name, svg] of Object.entries(drawn)) {
      const keys = svg.match(/data-key="/g)?.length ?? 0;
      const hits = svg.match(/class="(?:[\w-]+ )?hit" data-key="/g)?.length ?? 0;
      assert.ok(keys > 0, `${name} drew no clickable mark`);
      assert.equal(hits, keys, `${name}: ${keys - hits} clickable marks lack class="hit"`);
      assert.ok(!/<\w+[^>]*\sclass="[^"]*"[^>]*\sclass="/.test(svg), `${name} emitted two class attributes on one mark`);
    }
  });

  it("scatter draws points outside the named groups in grey, not the largest group's colour", () => {
    const svg = scatter({
      points: [{ x: 0, y: 0, label: "a", group: "big" }, { x: 1, y: 1, label: "b" }],
      groups: ["big"],
    });
    const fills = [...svg.matchAll(/<circle[^>]*fill="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(fills.length, 2);
    assert.equal(fills[1], "var(--muted)");
  });

  it("donut renders one arc per non-zero slice and totals the centre", () => {
    const svg = donut({ slices: [{ label: "positive", value: 3 }, { label: "neutral", value: 0 }, { label: "negative", value: 1 }] });
    assert.equal((svg.match(/<path/g) ?? []).length, 2);
    assert.ok(svg.includes(">4<"), "centre value should default to the total");
    assert.ok(svg.includes("75%"), "slice tooltip should carry the share");
  });

  it("donut draws a ring for a single 100% slice", () => {
    for (const slices of [[{ label: "Neutre", value: 7 }], [{ label: "Neutre", value: 99999 }, { label: "Positif", value: 1 }]]) {
      const d = /<path d="([^"]+)"/.exec(donut({ slices }))?.[1] ?? "";
      const arcs = [...d.matchAll(/M ([\d.]+) ([\d.]+) A [\d.]+ [\d.]+ 0 [01] 1 ([\d.]+) ([\d.]+)/g)];
      for (const [, x0, y0, x1, y1] of arcs) assert.ok(x0 !== x1 || y0 !== y1, `zero-length arc: ${d}`);
      assert.match(d, /a 89 89 0 1 0 178 0/, "the full ring is not two half circles");
    }
  });

  it("count axes step by whole numbers and never repeat a label", () => {
    assert.deepEqual(ticks(1, 4, true).values, [0, 1]);
    assert.deepEqual(ticks(9, 4, true).values, [0, 5, 10]);
    const labels = (svg: string) => [...svg.matchAll(/class="tick" text-anchor="end">([^<]+)</g)].map((m) => m[1]);
    assert.deepEqual(labels(columns({ categories: ["2000"], series: [{ label: "n", values: [1] }] })), ["0", "1"]);
    const rounded = labels(columns({ categories: ["2000"], series: [{ label: "n", values: [1] }], format: (v) => v.toFixed(0) }));
    assert.equal(new Set(rounded).size, rounded.length, `repeated tick labels: ${rounded}`);
  });

  it("ranked bars share one hue and keep the whole row as the target", () => {
    const svg = horizontalBar({ items: [{ label: "a", value: 3 }, { label: "b", value: 2 }, { label: "c", value: 1 }], clickable: true });
    const fills = new Set([...svg.matchAll(/ fill="(#[0-9a-f]{6})"/g)].map((m) => m[1]));
    assert.equal(fills.size, 1);
    assert.equal((svg.match(/<g class="hit" data-key="[abc]"><title>[^<]+<\/title><rect x="0"/g) ?? []).length, 3);
  });

  // No layout engine here, so widths are the kernel's own estimate, which errs wide.
  it("keeps every horizontal label inside its chart, at any page width", () => {
    const long = "mistral-small-2603 ↔ deepseek-v4-flash-0731";
    for (const width of [292, 360, 732, 1200]) {
      setChartWidth(width);
      const drawn = {
        horizontalBar: horizontalBar({ items: [{ label: long, value: 9070 }, { label: "b", value: 1 }], format: (v) => `${fmtInt(v)} (74.9%)` }),
        pairedBars: pairedBars({ categories: [long], series: [{ label: "A", values: [100] }, { label: "B", values: [0] }], format: fmtShare }),
        gauge: gauge({ value: 0.45, label: "45% full text", caption: "7 546 / 16 715", width: 200 }),
        columns: columns({ categories: ["2000", "2001"], series: [{ label: "n", values: [3, 9] }], reference: { value: 6, label: "even split" } }),
      };
      for (const [name, svg] of Object.entries(drawn)) {
        const [, w = 0, h = 0] = (/viewBox="0 0 (\d+) (\d+)"/.exec(svg) ?? []).map(Number);
        for (const m of svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"([^>]*)>([^<]*)/g)) {
          const x = Number(m[1]);
          const len = textWidth(m[4] ?? "");
          const left = m[3]?.includes('"end"') ? x - len : m[3]?.includes('"middle"') ? x - len / 2 : x;
          assert.ok(left >= 0 && left + len <= w + 1, `${name} at ${width}: "${m[4]}" spans ${left}..${left + len} of ${w}`);
          assert.ok(Number(m[2]) >= 9 && Number(m[2]) <= h, `${name}: "${m[4]}" is cut at the top or bottom`);
        }
      }
    }
    setChartWidth(0);
  });

  it("is laid out for the page's width instead of shrinking to it", () => {
    const width = () => Number(/viewBox="0 0 (\d+)/.exec(columns({ categories: ["2000"], series: [{ label: "n", values: [1] }] }))?.[1]);
    setChartWidth(362);
    assert.equal(width(), 362);
    setChartWidth(0);
    assert.equal(width(), 900, "an unknown width is the export's width");
  });

  it("fits labels by width, not by character count", () => {
    assert.equal(fit("Lilli", 40), "Lilli");
    assert.ok(textWidth(fit("Ouagadougou et Bobo-Dioulasso", 80)) <= 80);
    assert.ok(fit("Ouagadougou et Bobo-Dioulasso", 80).endsWith("…"));
  });

  it("heatmap labels have room and inert cells carry no key", () => {
    const svg = heatmapMatrix({
      rows: ["a"], cols: ["b", "Pluralisme religieux"], values: [[1, 2]], clickable: (_r, c) => c === "b",
    });
    assert.equal((svg.match(/data-key=/g) ?? []).length, 1);
    const w = Number(/viewBox="0 0 (\d+)/.exec(svg)?.[1]);
    const x = Number([...svg.matchAll(/<text x="([\d.]+)"[^>]*rotate/g)].at(-1)?.[1]);
    assert.ok(x + textWidth("Pluralisme religieux") * Math.SQRT1_2 <= w, "the last slanted label leaves the chart");
  });

  it("donut and treemap return nothing rather than an empty frame", () => {
    assert.equal(donut({ slices: [] }), "");
    assert.equal(treemap({ items: [] }), "");
    assert.equal(columns({ categories: [], series: [] }), "");
    assert.equal(gantt({ rows: [] }), "");
    assert.equal(heatmapMatrix({ rows: [], cols: [], values: [] }), "");
  });

  it("gantt places a single-year run inside the plot", () => {
    const svg = gantt({ rows: [{ label: "Islam Info", start: 2000, end: 2000, weight: 695 }] });
    assert.ok(svg.includes("Islam Info"));
    assert.ok(svg.includes("695 issues"));
    assert.ok(!svg.includes("NaN"), "degenerate span produced NaN geometry");
  });

  it("heatmap leaves non-finite cells empty instead of drawing rgb(NaN)", () => {
    const svg = heatmapMatrix({ rows: ["a", "b"], cols: ["a", "b"], values: [[Number.NaN, 2], [2, Number.NaN]] });
    assert.equal((svg.match(/<rect/g) ?? []).length, 2);
    assert.ok(!svg.includes("NaN"));
  });

  it("csv quotes delimiters and defuses formula injection", () => {
    assert.equal(csv([["year", "count"], [1999, 3]]), "year,count\r\n1999,3");
    assert.equal(csvCell('Le "Soir", Cotonou'), '"Le ""Soir"", Cotonou"');
    assert.equal(csvCell("=1+1"), "'=1+1");
    assert.equal(csvCell("-1+1"), "'-1+1");
    assert.equal(csvCell(-0.1234), "-0.1234", "a negative number must stay a number");
    assert.equal(csvCell(null), "");
  });

  it("fmtInt groups thousands without depending on the iframe locale", () => {
    assert.equal(fmtInt(12287), `12${THOUSANDS_SEP}287`);
    assert.equal(THOUSANDS_SEP, " ", "the separator should be a narrow no-break space");
    assert.equal(fmtInt(7), "7");
    assert.equal(fmtInt(-1200), `-1${THOUSANDS_SEP}200`);
  });

  it("share charts keep their decimals and % sign on the axis and in tooltips", () => {
    assert.equal(fmtShare(0.4), "0.4%");
    assert.equal(fmtShare(0.25), "0.25%");
    assert.equal(fmtShare(12.34), "12.3%");
    assert.equal(fmtShare(50), "50%");
    const markup = columns({ categories: ["2001", "2002"], series: [{ label: "A", values: [1.6, 0.8] }], format: fmtShare, ariaLabel: "x" });
    assert.ok(markup.includes("1.6%"), "peak share lost its decimal");
    assert.ok(!/>1<\/text>/.test(markup), "axis rounded a share to an integer");
    const normalised = temporalView({
      view: "temporal", normalize_by: "scope", group_by: "country",
      distribution_by_group: { Benin: { "2001": 1 } }, denominators: { Benin: { "2001": 64 } },
    });
    assert.ok(normalised.body.includes("1.6%"), "normalised temporal tooltip lost its decimals");
  });

  it("a chart with clickable marks is a group, a static chart an img", () => {
    const clickable = horizontalBar({ items: [{ label: "A", value: 1 }], clickable: true, ariaLabel: "x" });
    const static_ = horizontalBar({ items: [{ label: "A", value: 1 }], ariaLabel: "x" });
    assert.match(clickable, /<svg[^>]* role="group"/);
    assert.match(static_, /<svg[^>]* role="img"/);
  });

  it("the temporal view carries filters forward and discloses undated items", () => {
    const result = temporalView({
      view: "temporal",
      subset: "articles",
      granularity: "year",
      filters: { country: "Togo", keyword: null },
      total_matches: 10,
      dated_count: 8,
      undated_count: 2,
      distribution: { 1999: 3, 2000: 5 },
    });
    assert.match(result.title, /Articles per year/);
    assert.ok(result.body.includes("<svg"));
    assert.ok(result.notes?.some((n) => typeof n === "string" && n.includes("no usable date")));
    // Null filters must not travel back to the server as explicit nulls.
    assert.deepEqual(carryFilters({ filters: { country: "Togo", keyword: null, subject: "" } }), { country: "Togo" });
  });

  it("the server's view tags and the app's view registry agree", () => {
    // The two halves ship in different bundles and cannot import each other at
    // runtime, so a tool stamping a tag no view renders — or a view nothing
    // ever reaches — would only show up as a blank panel in Claude.
    for (const [tag, view] of Object.entries(VIEWS)) {
      assert.equal(typeof view, "function", `view ${tag} is not a function`);
    }
    assert.deepEqual(Object.keys(VIEWS).sort(), Object.values(VIEW).sort());
  });
});

// -----------------------------------------------------------------------------
// The place map's geometry. A projection bug is invisible in a rendered chart
// unless you already know where these cities are, so it is asserted instead.
// -----------------------------------------------------------------------------

describe("place map", () => {
  /** Ray casting in lon/lat space — the basemap rings are plain [lng, lat]. */
  function inRing(lng: number, lat: number, ring: [number, number][]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = at(ring, i);
      const [xj, yj] = at(ring, j);
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const countryAt = (lng: number, lat: number): string | undefined =>
    BASEMAP.find((c) => c.rings.some((r) => inRing(lng, lat, r)))?.name;

  it("the simplified outline still puts real cities in the right country", () => {
    // Coordinates as the IWAC index geocodes them.
    const cities: [string, number, number, string][] = [
      ["Ouagadougou", -1.53388, 12.36566, "Burkina Faso"],
      ["Abidjan", -4.0083, 5.3364, "Côte d'Ivoire"],
      ["Cotonou", 2.4183, 6.3654, "Benin"],
      ["Niamey", 2.1098, 13.5116, "Niger"],
      ["Lagos", 3.3792, 6.5244, "Nigeria"],
      ["Bamako", -8.0029, 12.6392, "Mali"],
    ];
    for (const [name, lng, lat, expected] of cities) {
      assert.equal(countryAt(lng, lat), expected, `${name} fell in the wrong country`);
    }
  });

  it("the basemap covers the six IWAC countries and stays small", () => {
    const iwac = BASEMAP.filter((c) => c.iwac).map((c) => c.name).sort();
    assert.deepEqual(iwac, ["Benin", "Burkina Faso", "Côte d'Ivoire", "Niger", "Nigeria", "Togo"]);
    // It is inlined into every .mcpb; the simplification is what makes a map
    // possible under the app CSP at all.
    const points = BASEMAP.reduce((a, c) => a + c.rings.reduce((x, r) => x + r.length, 0), 0);
    assert.ok(points < 1200, `basemap has ${points} points; re-run scripts/make-basemap.mjs with a coarser tolerance`);
  });

  it("bubbles are area-proportional and clipped to the frame", () => {
    const svg = bubbleMap({
      countries: BASEMAP,
      bounds: BASEMAP_BOUNDS,
      points: [
        { label: "Ouagadougou", lat: 12.37, lng: -1.53, value: 1624 },
        { label: "Lomé", lat: 6.13, lng: 1.22, value: 406 },
        // Mecca is one of the most-named places in the corpus and is nowhere
        // near this frame; it must be dropped, not drawn at the edge.
        { label: "La Mecque", lat: 21.42, lng: 39.83, value: 1649 },
      ],
    });
    assert.equal((svg.match(/<circle/g) ?? []).length, 2, "an out-of-frame point was drawn");
    assert.ok(!svg.includes("La Mecque"));
    // 4x the count => 2x the radius, because area carries the value.
    const radii = [...svg.matchAll(/r="([\d.]+)"/g)].map((m) => Number(m[1]));
    const big = at(radii, 0);
    const small = at(radii, 1);
    assert.ok(Math.abs(big * big / (small * small) - 4) < 0.05, `radii ${radii} are not area-proportional`);
  });
});

describe("co-mention network", () => {
  const NODES = Array.from({ length: 12 }, (_, i) => ({ label: `n${i}`, weight: 100 - i * 5 }));
  // Two tight clusters, plus one bridge between them.
  const EDGES = [
    ...[0, 1, 2].flatMap((i) => [0, 1, 2].filter((j) => j > i).map((j) => ({ source: i, target: j, weight: 50 }))),
    ...[6, 7, 8].flatMap((i) => [6, 7, 8].filter((j) => j > i).map((j) => ({ source: i, target: j, weight: 50 }))),
    { source: 2, target: 6, weight: 5 },
  ];

  it("is deterministic — the same data always draws the same picture", () => {
    // A graph that reshuffles on every re-render cannot be read as evidence.
    const a = forceGraph({ nodes: NODES, edges: EDGES });
    const b = forceGraph({ nodes: NODES, edges: EDGES });
    assert.equal(a, b);
  });

  it("places tightly-linked nodes closer than unlinked ones", () => {
    const svg = forceGraph({ nodes: NODES, edges: EDGES });
    const centre = (i: number) => {
      const circles = [...svg.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)"/g)];
      const circle = at(circles, i);
      return { x: Number(circle[1]), y: Number(circle[2]) };
    };
    const d = (i: number, j: number) => Math.hypot(centre(i).x - centre(j).x, centre(i).y - centre(j).y);
    // Within-cluster distance must beat the across-cluster distance, or the
    // layout is telling the reader nothing.
    assert.ok(d(0, 1) < d(0, 7), `cluster mates ${d(0, 1).toFixed(0)} apart, rivals ${d(0, 7).toFixed(0)}`);
    assert.ok(d(6, 7) < d(6, 1));
    assert.ok(!svg.includes("NaN"));
  });

  it("survives degenerate inputs", () => {
    assert.equal(forceGraph({ nodes: [], edges: [] }), "");
    // One node, no edges: no division by zero, no NaN geometry.
    const solo = forceGraph({ nodes: [{ label: "only", weight: 1 }], edges: [] });
    assert.ok(solo.includes("<circle"));
    assert.ok(!solo.includes("NaN"));
    // Zero weights everywhere must not produce infinite radii.
    const flat = forceGraph({ nodes: [{ label: "a", weight: 0 }, { label: "b", weight: 0 }], edges: [{ source: 0, target: 1, weight: 0 }] });
    assert.ok(!flat.includes("NaN") && !flat.includes("Infinity"));
  });
});

describe("PCA projection", () => {
  it("recovers a planted 2-D structure from high-dimensional noise", () => {
    // Points on a known plane inside 40 dimensions, plus small noise on the
    // rest. PC1/PC2 must recover the plane and explain nearly all the variance.
    const D = 40;
    const vectors = [];
    for (let i = 0; i < 60; i++) {
      const a = Math.cos((i / 60) * Math.PI * 2) * 10;
      const b = Math.sin((i / 60) * Math.PI * 2) * 4;
      const v = new Array(D).fill(0).map((_, j) => (j % 7) * 1e-4 * ((i % 5) - 2));
      v[3] = a;
      v[17] = b;
      vectors.push(v);
    }
    const { points, explained } = project2d(vectors);
    assert.equal(points.length, 60);
    assert.ok(explained[0] + explained[1] > 0.99, `explained ${explained} should be ~1 for a planar cloud`);
    // The wider axis must come first.
    assert.ok(explained[0] > explained[1]);
    // The ring's shape survives: the spread along PC1 is ~10/4 that along PC2.
    const spread = (k: 0 | 1) => Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k]));
    assert.ok(Math.abs(spread(0) / spread(1) - 2.5) < 0.3, `aspect ${spread(0) / spread(1)}`);
  });

  it("is deterministic and sign-stable", () => {
    const vectors = Array.from({ length: 30 }, (_, i) =>
      Array.from({ length: 12 }, (_, j) => Math.sin(i * 0.7 + j) + (j === 2 ? i : 0)),
    );
    const a = project2d(vectors);
    const b = project2d(vectors);
    assert.deepEqual(a.points, b.points, "two runs on identical data must agree, including sign");
  });

  it("degrades safely", () => {
    assert.deepEqual(project2d([]).points, []);
    assert.deepEqual(project2d([[1, 2, 3]]).points, [[0, 0]]);
    // Identical vectors: zero variance, no NaN, no divide-by-zero.
    const same = project2d([
      [1, 1, 1],
      [1, 1, 1],
      [1, 1, 1],
    ]);
    assert.equal(same.points.length, 3);
    assert.ok(same.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
    assert.deepEqual(same.explained, [0, 0]);
  });
});

describe("topics view", () => {
  // #84: references carry a French and an English LDA model that both number
  // topics from 0. Each topic is its own mark, and a click drills into its
  // own model, not into both topics that share the id.
  it("keys and drills into a topic by (id, model)", () => {
    const view = topicsView({
      view: "topics",
      subset: "references",
      filters: {},
      topics: [
        { topic_id: 0, topic_model: "lda-sha256:fr", label: "houphouët_boigny - wahhabite", count: 51, avg_prob: 0.6 },
        { topic_id: 0, topic_model: "lda-sha256:en", label: "islamic_youth_association - young_woman", count: 9, avg_prob: 0.5 },
      ],
    });
    const keys = [...view.body.matchAll(/data-key="([^"]+)"/g)].map((m) => String(m[1]).replace(/&#34;|&quot;/g, '"'));
    assert.deepEqual(keys, ["0@lda-sha256:fr", "0@lda-sha256:en"], "two topics sharing an id need two keys");
    const runs: Record<string, unknown>[] = [];
    const ctx = { run: (_tool: string, args: Record<string, unknown>) => void runs.push(args) };
    for (const key of keys) view.onMark?.(key, undefined, ctx as never);
    assert.deepEqual(
      runs.map((r) => (r.exact as Record<string, string[]>) ?? {}).sort((a, b) => String(a.topic_model).localeCompare(String(b.topic_model))),
      [
        { topic_id: ["0"], topic_model: ["lda-sha256:en"] },
        { topic_id: ["0"], topic_model: ["lda-sha256:fr"] },
      ],
    );
  });
});

describe("describe_view mark keys", async () => {
  const { listedMarkKey, resolveMarkKey, MAX_MARK_KEY } = await import("../src/app/appTools.js");
  const long = (tail: string) => `${"x".repeat(MAX_MARK_KEY + 20)}${tail}`;

  it("lists short keys whole and cuts long ones", () => {
    assert.equal(listedMarkKey("Benin"), "Benin");
    const listed = listedMarkKey(long("a"));
    assert.equal(listed.length, MAX_MARK_KEY);
    assert.ok(listed.endsWith("…"));
  });

  it("opens a cut key's mark, and only when one mark matches", () => {
    const keys = ["Benin", long("a")];
    assert.equal(resolveMarkKey(keys, "Benin"), "Benin");
    assert.equal(resolveMarkKey(keys, listedMarkKey(long("a"))), long("a"));
    assert.equal(resolveMarkKey(keys, "Togo"), undefined);
    assert.equal(resolveMarkKey([long("a"), long("b")], listedMarkKey(long("a"))), undefined);
  });
});

describe("time axes", () => {
  it("fills the years and months nothing was found in", () => {
    assert.deepEqual(timeAxis(["1975", "1978"]).buckets, ["1975", "1976", "1977", "1978"]);
    assert.deepEqual(timeAxis(["1999-11", "2000-02"]).buckets, ["1999-11", "1999-12", "2000-01", "2000-02"]);
  });

  it("keeps undated and interval buckets off the axis", () => {
    const axis = timeAxis(["(undated)", "2001", "2003", "2001/2004"]);
    assert.deepEqual(axis.buckets, ["2001", "2002", "2003"]);
    assert.deepEqual(axis.other, ["(undated)", "2001/2004"]);
  });

  it("does not draw a thousand empty years for one bad date, and says so", () => {
    const axis = timeAxis(["0997", "1990"]);
    assert.deepEqual(axis.buckets, ["0997", "1990"]);
    assert.match(axis.note ?? "", /empty years are skipped/);
    assert.deepEqual(timeAxis([]), { buckets: [], other: [] });
  });

  it("labels round years and Januaries", () => {
    const years = Array.from({ length: 66 }, (_, i) => String(1961 + i));
    assert.deepEqual(axisTicks(years, 14).filter(Boolean).slice(0, 3), ["1965", "1970", "1975"]);
    const months = timeAxis(["1995-03", "2004-07"]).buckets;
    assert.deepEqual(axisTicks(months, 14).filter(Boolean).slice(0, 2), ["1996", "1997"]);
    assert.deepEqual(axisTicks(["1998", "1999"], 14), ["1998", "1999"]);
  });

  it("the temporal view spaces years evenly but exports only what the server sent", async () => {
    const view = temporalView({ view: "temporal", subset: "articles", distribution: { 1975: 1, 1978: 2 } });
    assert.deepEqual([...view.body.matchAll(/text-anchor="middle">(\d{4})</g)].map((m) => m[1]), ["1975", "1976", "1977", "1978"]);
    assert.equal(await downloadCsv(view), "year,count\r\n1975,1\r\n1978,2");
  });
});

/** The text a view's CSV button hands to the host. */
async function downloadCsv(view: ViewResult): Promise<string> {
  let out = "";
  const ctx = {
    download: (_name: string, _type: string, text: string) => {
      out = text;
    },
  };
  await view.actions?.find((a) => a.id === "csv")?.run(ctx as never);
  return out;
}

const noteText = (view: ViewResult): string => (view.notes ?? []).filter((n) => typeof n === "string").join("\n");

describe("view design rules", () => {
  it("grouping by newspaper folds the tail into one disclosed band", () => {
    const distribution_by_group = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Journal ${i}`, { 2000: 100 - i }]));
    const view = temporalView({ view: "temporal", group_by: "newspaper", distribution_by_group });
    assert.equal((view.body.match(/class="swatch"/g) ?? []).length, 13);
    // 28 groups of 88 down to 61.
    assert.ok(view.body.includes(`Other (28): ${fmtInt(2086)}`), "the folded band does not hold the tail's total");
    assert.match(noteText(view), /12 largest groups.*all 40/s);
    assert.ok(view.body.includes("Journal 39"), "the data table lost a folded group");
  });

  it("shares of several groups get a panel each, on one scale", () => {
    const view = temporalView({
      view: "temporal", group_by: "country", normalize_by: "scope",
      distribution_by_group: { A: { 2000: 1 }, B: { 2000: 2 }, C: { 2000: 8 } },
      denominators: { A: { 2000: 10 }, B: { 2000: 10 }, C: { 2000: 10 } },
    });
    assert.equal((view.body.match(/<svg/g) ?? []).length, 3);
    assert.equal((view.body.match(/>80%</g) ?? []).length, 3, "panels are on different scales");
  });

  it("lunar panels highlight their own peaks", () => {
    const flat = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1).padStart(2, "0"), 10]));
    const view = lunarView({
      view: "lunar", group_by: "country", total_matches: 300,
      distribution_by_group: { Benin: { ...flat, "09": 90 }, Togo: { ...flat, "02": 70 } },
    });
    const panels = view.body.split('<div class="panel">').slice(1);
    const labels = panels.map((p) => [...p.matchAll(/class="barlbl"[^>]*>([^<]+)</g)].map((m) => m[1]));
    assert.ok(labels[0]?.includes("90") && !labels[0].includes("70"), `${labels[0]}`);
    assert.ok(labels[1]?.includes("70") && !labels[1].includes("90"), `${labels[1]}`);
  });

  it("the places CSV says why a place is off the map", async () => {
    const csvText = await downloadCsv(placesView({
      view: "places",
      places: [
        { place: "Lomé", count: 3, lat: 6.13, lng: 1.22 },
        { place: "Togo", count: 5, lat: 8, lng: 1 },
        { place: "La Mecque", count: 2, lat: 21.42, lng: 39.83 },
      ],
      ungeocoded: [{ place: "Riviera Golf", count: 1 }],
    }));
    assert.match(csvText, /Lomé,3,6\.13,1\.22,yes/);
    assert.match(csvText, /Togo,5,8,1,no \(country level\)/);
    assert.match(csvText, /La Mecque,.*,no \(off frame\)/);
    assert.match(csvText, /Riviera Golf,1,,,no \(not geocoded\)/);
  });

  it("a comparison names its two selections and its fields", () => {
    const view = comparisonView({
      view: "comparison", subset: "articles", filters: {}, total_matches: 3, overlap: 0,
      selections: [{ label: "A", filters: { country: "Benin" }, total: 2 }, { label: "B", filters: { keyword: "hadj" }, total: 1 }],
      rows: [{ selection: "A", field: "lda_topic_id", value: "14: coopération", count: 1, share: 0.5 }],
      temporal: {
        normalize_by: "corpus", omitted_years: 0, note: "",
        rows: [
          { selection: "A", year: "(undated)", count: 4, denominator: 5, share: 0.8 },
          { selection: "A", year: "2000", count: 2, denominator: 10, share: 0.2 },
        ],
      },
    });
    assert.ok(view.body.includes("A — country: Benin") && view.body.includes("B — keyword: hadj"), "no legend for A and B");
    assert.ok(!view.body.includes("lda_topic_id —") && view.body.includes("Topics — share"), "a column id is a heading");
    assert.ok(!/text-anchor="middle">\(undated\)</.test(view.body), "(undated) is drawn as a year");
    assert.match(noteText(view), /\(undated\) \(4 selected items\)/);
  });

  it("a comparison adds up cells that share a name", () => {
    const cell = (topic_model: string, count: number) =>
      ({ selection: "A", field: "lda_topic_id", value: "3: islam - femme", topic_id: "3", topic_model, count, share: count / 10 });
    const view = comparisonView({
      view: "comparison", subset: "references", filters: {}, total_matches: 10, overlap: 0,
      selections: [{ label: "A", filters: {}, total: 10 }, { label: "B", filters: {}, total: 0 }],
      rows: [cell("fr", 4), cell("en", 2)],
    });
    assert.match(view.body, /A[^<]*60(\.0)?%/, "the second model's topic was dropped");
  });

  it("a concordance quotes its contexts, with an ellipsis only where the text goes on", async () => {
    const view = recordsView({
      view: "records", mode: "concordance", subset: "articles", filters: { keyword: "imam" }, total_matches: 2,
      rows: [
        // The server drops empty strings, so a text opening on its match has no `left`.
        { id: "articles:1", contexts: [{ term: "imam", match: "Imam", right: ` ${"a".repeat(199)}` }] },
        { id: "articles:2", contexts: [{ term: "imam", match: "imam", left: `${"b".repeat(199)} `, right: " parle." }] },
        { id: "articles:3", contexts: [] },
      ],
    });
    const quotes = [...view.body.matchAll(/<blockquote[^>]*>([^<]*)</g)].map((m) => m[1]);
    const expected = [`Imam ${"a".repeat(199)}...`, `...${"b".repeat(199)} imam parle.`];
    assert.deepEqual(quotes, expected);
    assert.match(view.body, /No literal match in available body text/);
    const exported = await downloadCsv(view);
    for (const quote of expected) assert.ok(exported.includes(quote), "the CSV lost its excerpts column");
  });

  it("attention draws the most-mentioned places and says how many it left out", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ origin: "Benin", destination: `Lieu ${i}`, count: 60 - i, denominator: 100 }));
    const view = attentionView({ view: "attention", subset: "articles", filters: {}, total_matches: 100, rows, omitted_cells: 2329 }, {});
    assert.equal((view.body.match(/data-key2=/g) ?? []).length, 24);
    assert.match(noteText(view), /24 most-mentioned of 60 places/);
    assert.ok(noteText(view).includes(`${fmtInt(2329)} smaller pairs`));
    assert.ok(view.body.includes("<td>Lieu 59</td>"), "the data table must keep every pair");
  });

  it("explains the subjectivity rank in one readable sentence", () => {
    const view = sentimentView({
      view: "sentiment", model: "m", total_articles: 1, polarity_distribution: { Neutre: 1 },
      subjectivity: { distribution: { Mixte: 1 }, mean_rank: 3, median_rank: 3, rank_scale: "1 = Très objectif … 5 = Très subjectif; derived here, not stored" },
    });
    assert.ok(noteText(view).includes("averaged (1 = Très objectif … 5 = Très subjectif): mean rank 3, median 3."));
  });

  // The note is where an answer says which tag a subject was read as, how much
  // text a keyword could reach and what to try when nothing matched. The map and
  // the sentiment charts never showed it, and most charts of nothing dropped it.
  it("every view shows the tool's note once, even with nothing to draw", () => {
    const note = "Close stored subject values: Ramadan | Ramadan market.";
    for (const name of Object.values(VIEW)) {
      const view = renderView(
        { view: name, note, subset: "articles", filters: {}, rows: [], selections: [], total_matches: 0, id: "articles:1", title: "t", text: "t", url: "" },
        {},
      );
      assert.ok(view, `${name} drew nothing`);
      assert.equal((view.notes ?? []).filter((n) => n === note).length, 1, `${name} does not show the note once`);
      assert.ok(!view.body.includes("Close stored"), `${name} repeats the note in its body`);
    }
    const drawn = placesView({ view: "places", note, places: [{ place: "Lomé", count: 3, lat: 6.13, lng: 1.22 }] });
    assert.equal(drawn.notes?.[0], note, "what was selected comes before how to read the map");
  });

  it("a lunar share names the items it is a share of", () => {
    const share = (normalize_by: string) =>
      lunarView({ view: "lunar", normalize_by, distribution: { "09": 2 }, denominators: { all: { "09": 10 } } });
    const readable = share("searchable");
    assert.ok(readable.body.includes("Share of items with full text (%)"));
    assert.match(noteText(readable), /of all items with full text in scope/);
    assert.ok(!/collection items/.test(readable.body + noteText(readable)));
    const all = share("scope");
    assert.ok(all.body.includes("Share of collection items (%)"));
    assert.match(noteText(all), /of all collection items in scope/);
  });

  it("the semantic map names its polarity model and explains its grey points", () => {
    const view = semanticMapView({
      view: "semanticMap", subset: "articles", filters: {}, color_by: "polarity", polarity_model: "claude-haiku-5-5",
      points: [{ id: "1", group: "Neutre", x: 0, y: 0 }, { id: "2", group: "Positif", x: 1, y: 1 }, { id: "3", group: "", x: 1, y: 0 }],
    });
    assert.equal(view.chips?.coloured_by, "Polarity (claude-haiku-5-5)");
    assert.match(view.body, /background:var\(--muted\)"><\/span>\(no value\)/);
    const full = semanticMapView({
      view: "semanticMap", color_by: "country", points: [{ id: "1", group: "Benin", x: 0, y: 0 }, { id: "2", group: "Togo", x: 1, y: 1 }],
    });
    assert.equal(full.chips?.coloured_by, "Countries");
    assert.ok(!full.body.includes("no value") && full.body.includes("Togo</li>"));
  });
});

describe("sentiment view", () => {
  const consensus = {
    view: "sentiment", model: "consensus", total_articles: 16715,
    polarity_distribution: { Neutre: 6000, Positif: 4463 },
    centrality_distribution: { Central: 10995 },
    coverage: { matched_articles: 16715, polarity: 10463, polarity_no_majority: 1835, polarity_under_two_votes: 4417 },
    subjectivity_median_rank: { scored: 12078, mean: 2.2, median: 2 },
    disputed: { polarite: 1835, centralite: 1303, subjectivite: 4247, any: 6126 },
  };

  // The live corpus: 4,417 articles too few models read were called split too,
  // next to a line counting 1,835 splits.
  it("keeps a split panel apart from articles too few models read", () => {
    const view = sentimentView(consensus);
    const notes = noteText(view);
    assert.ok(notes.includes(`${fmtInt(1835)} matching articles reached NO majority on polarity`), notes);
    assert.ok(notes.includes(`${fmtInt(4417)} matching articles had fewer than two votes`), notes);
    assert.ok(!notes.includes(fmtInt(6252)), "the two reasons are added up as one");
    assert.ok(notes.includes(`known for ${fmtInt(12078)} matching articles`), notes);
    assert.ok(!/where a majority label could not form/.test(notes), "every article with a median is said to lack a majority");
    // Nobody scored a consensus, and its reader has already asked for the panel.
    assert.ok(view.body.includes(">decided<") && !view.body.includes(">scored<"));
    assert.ok(!notes.includes("Ask for all of them"));
  });

  it("says which of three nothings it found", () => {
    const body = (extra: object) => sentimentView({ view: "sentiment", model: "m", ...extra }).body;
    assert.match(body({ total_articles: 0, polarity_distribution: {} }), /No article matches this selection/);
    assert.match(body({ total_articles: 0, by_model: { a: {}, b: {} } }), /No article matches this selection/);
    assert.match(body({ total_articles: 4, polarity_distribution: {}, centrality_distribution: {} }), /m scored none of the matching articles/);
    assert.match(body({ total_articles: 4 }), /carries no AI sentiment columns/);
    const recent = sentimentView({
      view: "sentiment", model: "consensus", total_articles: 4, polarity_distribution: {}, centrality_distribution: {},
      coverage: { polarity: 0, polarity_no_majority: 0, polarity_under_two_votes: 4 },
    });
    assert.match(recent.body, /no majority on any matching article/);
    assert.match(noteText(recent), /^4 matching articles had fewer than two votes/);
  });

  it("claims independence from public text only without a keyword", () => {
    const notes = (filters: Record<string, unknown>, total_articles = 3) =>
      noteText(sentimentView({ view: "sentiment", model: "m", total_articles, filters, polarity_distribution: { Neutre: 3 } }));
    assert.match(notes({ country: "Togo", keyword: null }), /are not affected by the OCR coverage limit\./);
    assert.match(notes({}, 5), /the reconciliation above is the only coverage gap/);
    const searched = notes({ keyword: "ramadan" });
    assert.match(searched, /depend on the OCR coverage limit/);
    assert.ok(!searched.includes("not affected"));
  });

  it("does not say the panel left subjectivity without a value", () => {
    const view = sentimentView({
      view: "sentiment", model: "all", total_articles: 9, models: ["a", "b"],
      by_model: { a: { polarity_distribution: { Neutre: 9 } }, b: { polarity_distribution: { Neutre: 9 } } },
      consensus: { polarity_distribution: { Neutre: 8 }, coverage: { polarity: 8 }, disputed: { polarite: 1, subjectivite: 5 } },
    });
    assert.match(noteText(view), /The panel split on polarite 1 · subjectivite 5\. .*the subjectivity median still resolves/);
  });
});
