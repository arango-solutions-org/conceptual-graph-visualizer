import assert from "node:assert/strict";
import { test } from "node:test";

import { MultiDirectedGraph } from "graphology";

import { CHROME } from "../src/chrome.js";
import { fadeColor, paintColor } from "../src/color.js";
import { focusOn } from "../src/focus.js";
import { buildGraph } from "../src/graph.js";
import { createLabelLayer, placeLabels, shorten, type Box, type Segment } from "../src/labels.js";
import { glide } from "../src/positions.js";
import { approach, atLeast, extentOf } from "../src/viewBox.js";
import { conformance, ID, resolve, withHidden } from "./fixtures.js";

const graphOf = (from: Parameters<typeof resolve>[0]) => {
  const { resolved, session } = resolve(from);
  session.close();
  return buildGraph(resolved);
};

test("where labels collide the more important one is drawn, then the one of the larger node", () => {
  const at = (key: string, x: number, priority: number, size: number) => ({ key, priority, size, box: { x, y: 0, width: 50, height: 15 } });
  const taken: Box[] = [];
  const placed = placeLabels([at("small", 0, 0, 4), at("large", 20, 0, 9), at("focus", 60, 2, 4), at("clear", 200, 0, 1)], taken);
  // "focus" goes first and rules out "large"; "small" is clear of it.
  assert.deepEqual(placed.map((l) => l.key), ["focus", "small", "clear"]);
  assert.equal(taken.length, 3);
  assert.deepEqual(placeLabels([at("late", 210, 1, 5)], taken), [], "boxes already taken count");
});

test("a node keeps labels off, except its own, a much larger node's, and that of the node in focus", () => {
  const box = { x: 0, y: 0, width: 50, height: 15 };
  const drawn = (key: string, size: number, priority = 0) =>
    placeLabels([{ key, size, priority, box }], [{ x: 40, y: 0, width: 10, height: 10, node: { id: "n", size: 5 } }]).length === 1;
  assert.equal(drawn("other", 5), false);
  assert.equal(drawn("n", 5), true);
  assert.equal(drawn("large", 12), true);
  assert.equal(drawn("other", 5, 2), true);
});

test("equal labels are placed in the order of their keys, whatever order they come in", () => {
  const at = (key: string) => ({ key, priority: 0, size: 5, box: { x: 0, y: 0, width: 10, height: 10 } });
  assert.deepEqual(placeLabels([at("b"), at("a")], []).map((l) => l.key), ["a"]);
  assert.deepEqual(placeLabels([at("a"), at("b")], []).map((l) => l.key), ["a"]);
});

test("a label finds what is in its way however large, far off or long the boxes are", () => {
  const free = (box: Box, other: Box) => placeLabels([{ key: "a", priority: 0, size: 5, box }], [other]).length === 1;
  const label = { x: -70, y: -10, width: 50, height: 15 };
  assert.equal(free(label, { x: -30, y: 0, width: 200, height: 10 }), false, "across the corner of the canvas");
  assert.equal(free(label, { x: -20, y: 0, width: 200, height: 10 }), true, "side by side");
  assert.equal(free(label, { x: -1e6, y: -1e6, width: 2e6, height: 2e6 }), false, "a box over everything");
  assert.equal(free({ x: -1e6, y: 0, width: 2e6, height: 15 }, label), false, "a label over everything");
  const beyond = { x: 1e18, y: 0, width: 50, height: 15 };
  assert.equal(free(beyond, label), true, "further off than cells can be counted");
  const wide = { ...beyond, width: 1e6 };
  assert.equal(free(wide, wide), false, "both that far off");
});

test("a label without room goes to the next of its other places that has some", () => {
  const at = (x: number): Box => ({ x, y: 0, width: 50, height: 15 });
  const inTheWay = at(0);
  const label = (priority: number, ...others: Box[]) => ({ key: "a", priority, size: 5, box: at(10), others });
  const placed = (candidate: ReturnType<typeof label>, taken: Box[]) => placeLabels([candidate], taken).map((l) => l.box.x);
  assert.deepEqual(placed(label(0, at(100)), []), [10], "the first place, if it is clear");
  const taken = [inTheWay];
  assert.deepEqual(placed(label(0, at(-20), at(100), at(200)), taken), [100]);
  assert.deepEqual(taken, [inTheWay, at(100)], "the place it got is taken");
  assert.deepEqual(placed(label(0, at(-20)), [inTheWay]), [], "none has room");
  assert.deepEqual(placed(label(2, at(100)), [inTheWay]), [100], "the node in focus too");
  assert.deepEqual(placed(label(2, at(-20)), [inTheWay]), [10], "which is labelled even without room");
});

test("a label rather goes where no other line crosses it, and covers no small node", () => {
  const at = (y: number): Box => ({ x: 0, y, width: 50, height: 15 });
  const label = { key: "a", priority: 0, size: 10, box: at(0), others: [at(100), at(200)] };
  const placed = (taken: Box[], lines: Segment[]) => placeLabels([label], taken, lines).map((l) => l.box.y);
  assert.deepEqual(placed([], [[-10, 5, 60, 5, "b"]]), [100]);
  assert.deepEqual(placed([], [[-10, 5, 60, 5, "a"]]), [0], "its own line does not count");
  assert.deepEqual(placed([], [[-40, 5, -15, 5, "b"], [20, 30, 20, 85, "c"]]), [0], "nor one that ends before it");
  assert.deepEqual(placed([], [[20, -10, 20, 300, "b"]]), [0], "with a line across each, the first");
  assert.deepEqual(placed([], [[-40, 5, -5, 5, "b"]]), [100], "it keeps some way off a line");
  const small = { ...at(0), node: { id: "n", size: 3 } };
  assert.deepEqual(placed([small], [[-10, 105, 60, 105, "b"]]), [200]);
  const alone = { ...label, others: [], size: 400 };
  assert.equal(placeLabels([alone], [small]).length, 1, "one of a long line covers a small node if it has no other place");
  assert.equal(placeLabels([{ ...alone, offNodes: true }], [small]).length, 0, "unless it is to cover none");
});

/** Where the labels of these nodes are drawn, by their text, on a canvas of 600 by 400. */
function nodeLabels(nodes: Record<string, [x: number, y: number]>, hovered: string | null = null, tag: Box | null = null): Record<string, [x: number, y: number]> {
  const drawn: Record<string, [number, number]> = {};
  const context = {
    measureText: (text: string) => ({ width: text.length * 7 }), strokeText() {},
    fillText: (text: string, x: number, y: number) => (drawn[text] = [x, y]),
  } as unknown as CanvasRenderingContext2D;
  const graph = new MultiDirectedGraph();
  const sigma = {
    getGraph: () => graph, getDimensions: () => ({ width: 600, height: 400 }), getCamera: () => ({ ratio: 1 }),
    graphToViewport: ({ x, y }: { x: number; y: number }) => ({ x, y }), scaleSize: (size: number) => size, getCanvases: () => ({}),
  };
  const layer = createLabelLayer(() => sigma as never, () => ({
    chrome: CHROME.light, focus: hovered, hovered: hovered !== null, priority: (id) => (id === hovered ? 2 : 0), tag: () => tag,
  }));
  for (const [key, [x, y]] of Object.entries(nodes)) graph.addNode(key, { x, y, size: 10 });
  for (const [key, [x, y]] of Object.entries(nodes)) layer.collect(context, { key, label: key, x, y, size: 10 });
  layer.draw();
  return drawn;
}

test("a node's label is below it, or on another side if something is in the way there", () => {
  const below = nodeLabels({ "Ten chars.": [300, 200] });
  assert.deepEqual(below, { "Ten chars.": [265, 223.5] });
  // The label of the first is in the way below the second, which has room above.
  const row = nodeLabels({ "Ten chars1": [200, 200], "Ten chars2": [260, 200], "Ten chars3": [320, 200] });
  assert.deepEqual(row, { "Ten chars1": [165, 223.5], "Ten chars2": [225, 176.5], "Ten chars3": [285, 223.5] });
  const edge = nodeLabels({ "Ten chars1": [20, 200], "Ten chars2": [80, 200] });
  assert.equal(edge["Ten chars1"], undefined, "it would be cut off on the left, below and above");
});

test("the label of the node under the pointer is left to its tag, which can be on either side", () => {
  assert.equal(nodeLabels({ "Ten chars1": [200, 200], "Ten chars2": [260, 200] }, "Ten chars1")["Ten chars1"], undefined);
});

test("labels keep clear of the tag of the node under the pointer", () => {
  const nodes: Record<string, [number, number]> = { "Ten chars1": [200, 200], "Ten chars2": [180, 250] };
  assert.deepEqual(nodeLabels(nodes, "Ten chars1")["Ten chars2"], [145, 273.5]);
  assert.deepEqual(nodeLabels(nodes, "Ten chars1", { x: 200, y: 187, width: 200, height: 100 })["Ten chars2"], [94, 250]);
});

/** Draws a frame with an edge for each of `labels`, all with room; gives what was drawn. */
function edgeLabelFrames() {
  const drawn: string[] = [];
  const lose: Array<() => void> = [];
  const context = (name: string): CanvasRenderingContext2D => {
    const canvas = { ownerDocument: { createElement: () => ({ getContext: () => context("stamp"), addEventListener: (_: "contextlost", lost: () => void) => lose.push(lost) }) } };
    return {
      canvas, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
      getTransform: () => ({ a: 2 }),
      measureText: (text: string) => ({ width: text.length * 7 }),
      fillRect: () => {},
      strokeText: (text: string) => drawn.push(`${name} outlines ${text}`),
      fillText: () => {},
      drawImage: () => drawn.push(`${name} copies`),
    } as unknown as CanvasRenderingContext2D;
  };
  const edges = context("canvas");
  let graph = new MultiDirectedGraph();
  const sigma = {
    getGraph: () => graph, getDimensions: () => ({ width: 600, height: 100_000 }), getCamera: () => ({ ratio: 0.3 }),
    graphToViewport: ({ x, y }: { x: number; y: number }) => ({ x, y }), scaleSize: (size: number) => size,
    getCanvases: () => ({ edgeLabels: { getContext: () => edges } }),
    getEdgeDisplayData: () => ({ size: 1, arrow: "target" }),
  };
  const layer = createLabelLayer(() => sigma as never, () => ({ chrome: CHROME.light, focus: null, hovered: false, priority: () => 0, tag: () => null }));
  const frame = (labels: readonly string[]): string[] => {
    graph = new MultiDirectedGraph();
    labels.forEach((label, i) => {
      graph.addNode(`s${i}`, { x: 100, y: 100 * (i + 1), size: 5 });
      graph.addNode(`t${i}`, { x: 500, y: 100 * (i + 1), size: 5 });
      graph.addEdge(`s${i}`, `t${i}`, { label });
    });
    drawn.length = 0;
    layer.draw();
    return [...drawn].sort();
  };
  return Object.assign(frame, { loseCanvases: () => lose.splice(0).forEach((lost) => lost()) });
}

test("a label that many edges share is outlined once, and one that is there once is drawn as text", () => {
  const frame = edgeLabelFrames();
  const labels = ["Held at", "Held at", "Held at", "Owned by"];
  const copies = ["canvas copies", "canvas copies", "canvas copies", "canvas outlines Owned by"];
  assert.deepEqual(frame(labels), [...copies, "stamp outlines Held at"]);
  assert.deepEqual(frame(labels), copies, "the next frame uses the same picture");
  frame.loseCanvases();
  assert.deepEqual(frame(labels), [...copies, "stamp outlines Held at"], "a picture the browser emptied is made again");
});

test("pictures of labels are not made again on every frame, however many labels there are", () => {
  const frame = edgeLabelFrames();
  const made = (drawn: string[]) => drawn.filter((each) => each.startsWith("stamp")).length;
  const pairs = (name: string) => Array.from({ length: 300 }, (_, i) => [`${name} ${i}`, `${name} ${i}`]).flat();
  const first = frame(pairs("one"));
  assert.equal(made(first), 100);
  assert.equal(first.length - made(first), 600, "every label is drawn, as a picture or as text");
  assert.equal(made(frame(pairs("one"))), 0);
  // Other labels get their turn once those are gone.
  frame(pairs("two"));
  assert.equal(made(frame(pairs("two"))), 100);
  assert.equal(made(frame(pairs("two"))), 0);
});

test("a long label is cut short", () => {
  assert.equal(shorten("Account 1000"), "Account 1000");
  assert.equal(shorten("x".repeat(60)).length, 32);
});

test("the view box leaves out hidden nodes, and is null when nothing is shown", () => {
  const graph = graphOf(withHidden);
  graph.forEachNode((id, a) => graph.mergeNodeAttributes(id, a.hidden ? { x: 9999, y: 9999 } : { x: 1, y: 2 }));
  assert.deepEqual(extentOf(graph), { x: [1, 1], y: [2, 2] });
  graph.forEachNode((id) => graph.setNodeAttribute(id, "hidden", true));
  assert.equal(extentOf(graph), null);
});

test("the view box grows around its centre, never shrinks, and arrives", () => {
  assert.deepEqual(atLeast({ x: [0, 10], y: [0, 100] }, 50, 50), { x: [-20, 30], y: [0, 100] });
  const to = { x: [0, 100] as [number, number], y: [0, 100] as [number, number] };
  let box = { x: [0, 10] as [number, number], y: [0, 10] as [number, number] };
  assert.deepEqual(approach(box, to, 0.5), { x: [0, 55], y: [0, 55] });
  let steps = 0;
  while (box !== to && steps < 100) {
    box = approach(box, to, 0.14);
    steps++;
  }
  assert.ok(steps > 5 && steps < 60, `${steps} steps`);
});

test("the focus is a node with its neighbours, and nothing for a node that is gone", () => {
  const graph = graphOf(conformance);
  const [edge] = graph.edges();
  const [source, target] = graph.extremities(edge!);
  assert.deepEqual([...focusOn(graph, source)!.near].sort(), [source, target].sort());
  assert.deepEqual([...focusOn(graph, ID.U1)!.near], [ID.U1]);
  assert.equal(focusOn(graph, "gone"), null);
  assert.equal(focusOn(graph, null), null);
});

test("fading keeps a colour premultiplied", () => {
  assert.equal(fadeColor("#ff0000", 0.5), paintColor("#ff0000", 0.5));
  assert.equal(fadeColor(paintColor("#ff0000", 0.5), 0.5), "rgba(64,0,0,0.25)");
  assert.equal(fadeColor("tomato", 0.5), "tomato");
});

test("nodes glide from where they are to their new places, and new ones start there", () => {
  const to = { ids: ["b", "a", "new"], x: [10, 20, 5], y: [0, 40, 5] };
  const way = glide({ ids: ["a", "b", "gone"], x: [0, 0, 9], y: [0, 0, 9] }, to)!;
  assert.deepEqual(way(0), { ids: to.ids, x: [0, 0, 5], y: [0, 0, 5] });
  const half = way(0.5);
  assert.ok(half.x[1]! > 10 && half.x[1]! < 20 && half.x[2] === 5);
  assert.equal(way(1), to);
  assert.equal(glide(to, to), null);
  assert.equal(glide(null, to), null);
});

/** Where the labels of these edges are drawn, with the boxes that hide what is under them. */
function edgeLabels(nodes: Record<string, [x: number, y: number]>, edges: ReadonlyArray<[source: string, target: string, label: string]>, size = 1) {
  const [texts, hidden]: [Record<string, { x: number; y: number }>, Box[]] = [{}, []];
  let at = { x: 0, y: 0 };
  const context = {
    save() {}, restore() {}, rotate() {}, scale() {}, strokeText() {}, drawImage() {},
    translate: (x: number, y: number) => (at = { x, y }),
    beginPath() {}, arc() {}, stroke() {}, fill() {}, moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {},
    getTransform: () => ({ a: 1 }),
    measureText: (text: string) => ({ width: text.length * 7 }),
    fillRect: (x: number, y: number, width: number, height: number) => hidden.push({ x: at.x + x, y: at.y + y, width, height }),
    fillText: (text: string) => (texts[text] = at),
  } as unknown as CanvasRenderingContext2D;
  const graph = new MultiDirectedGraph();
  for (const [key, [x, y]] of Object.entries(nodes)) graph.addNode(key, { x, y, size: 10 });
  for (const [source, target, label] of edges) graph.addDirectedEdge(source, target, { label, size: 1 });
  const sigma = {
    getGraph: () => graph, getDimensions: () => ({ width: 600, height: 400 }), getCamera: () => ({ ratio: 1 }),
    graphToViewport: ({ x, y }: { x: number; y: number }) => ({ x, y }), scaleSize: (size: number) => size,
    getCanvases: () => ({ edgeLabels: { getContext: () => context } }),
    getEdgeDisplayData: () => ({ color: "#000000", size, lineStyle: "solid", arrow: "target" }),
  };
  createLabelLayer(() => sigma as never, () => ({ chrome: CHROME.light, focus: null, hovered: false, priority: () => 0, tag: () => null })).draw();
  return { texts, hidden };
}

test("a label lies on a line that is long enough to be seen on both sides of it, and beside a shorter one", () => {
  const long = edgeLabels({ a: [100, 200], b: [400, 200] }, [["a", "b", "Held at"]]);
  assert.equal(long.texts["Held at"]!.y, 200);
  assert.equal(long.hidden.length, 1);
  const short = edgeLabels({ a: [100, 200], b: [180, 200] }, [["a", "b", "Held at"]]);
  assert.ok(Math.abs(short.texts["Held at"]!.y - 200) > 8, "off the line");
  assert.deepEqual(short.hidden, [], "and hides nothing");
  const thick = edgeLabels({ a: [100, 200], b: [230, 200] }, [["a", "b", "Held at"]], 8);
  assert.ok(Math.abs(thick.texts["Held at"]!.y - 200) > 8, "nor on a line with no room beside its head");
  assert.equal(edgeLabels({ a: [100, 200], b: [230, 200] }, [["a", "b", "Held at"]]).texts["Held at"]!.y, 200);
  const upright = edgeLabels({ a: [100, 100], b: [100, 180] }, [["a", "b", "Held at"]]);
  assert.equal(upright.texts["Held at"]!.x, 100, "a level label covers little of an upright line");
});

test("every loop of a node has its label past the largest of them", () => {
  const { texts } = edgeLabels({ a: [300, 200] }, [["a", "a", "First"], ["a", "a", "Second"], ["a", "a", "Third"]]);
  assert.deepEqual(Object.keys(texts).sort(), ["First", "Second", "Third"]);
  const ys = Object.values(texts).map(({ y }) => y);
  assert.equal(new Set(ys).size, 3);
  assert.ok(Math.max(...ys) < 200 - 20);
});
