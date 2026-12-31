import assert from "node:assert/strict";
import { test } from "node:test";

import { iconNames, resolveVisualState, type DisplaySpec } from "@cgv/core";

import { DARK_INK, inkOn, LIGHT_INK, paintColor, plainColor } from "../src/color.js";
import { buildGraph, paintGraph, syncGraph, type CanvasGraph } from "../src/graph.js";
import { SHAPES } from "../src/shapes.js";
import { ICONS, ICON_NAMES } from "../src/icons.js";
import { conformance, ID, resolve, withHidden } from "./fixtures.js";
import { hoverRows, hoverTag } from "../src/hover.js";

const positions = (graph: CanvasGraph) => graph.mapNodes((id, a) => [id, a.x, a.y]);

test("the graph holds the view's own ids in canonical order, and no edge to a missing node", () => {
  const { resolved, session } = resolve(conformance);
  const graph = buildGraph(resolved);
  const ids = graph.nodes();
  assert.deepEqual(ids, [...conformance.view.nodes.map((n) => n.id)].sort());
  assert.equal(graph.size, conformance.view.edges.length - session.droppedEdges);
  assert.equal(session.droppedEdges, 1);
  for (const edge of graph.edges()) assert.ok(ids.includes(graph.source(edge)) && ids.includes(graph.target(edge)));
  session.close();
});

test("every node and edge is drawn exactly as the core resolved it", () => {
  for (const fixture of [conformance, withHidden]) {
    const { resolved, session } = resolve(fixture);
    const graph = buildGraph(resolved);
    const state = resolveVisualState(fixture.spec, fixture.view, fixture.ontology);
    assert.equal(graph.order, Object.keys(state.nodes).length);
    for (const [id, want] of Object.entries(state.nodes)) {
      const got = graph.getNodeAttributes(id);
      assert.deepEqual(
        { label: got.label, x: got.x, y: got.y, size: got.size, shape: SHAPES[got.shape], hidden: got.hidden, resolvedClass: got.resolvedClass, status: got.status },
        { label: want.label || null, x: want.x, y: want.y, size: want.size, shape: want.shape, hidden: want.hidden, resolvedClass: want.resolvedClass, status: want.status },
        id,
      );
      assert.equal(got.color, paintColor(want.color, want.opacity), id);
      assert.equal(got.borderColor, paintColor(want.borderColor, want.opacity), id);
      assert.equal(ICON_NAMES[got.icon], want.icon, id);
      assert.equal(got.lightIcon, inkOn(want.color) === LIGHT_INK, id);
      assert.equal(got.type, "shape");
    }
    assert.equal(graph.size, Object.keys(state.edges).length);
    for (const [id, want] of Object.entries(state.edges)) {
      const got = graph.getEdgeAttributes(id);
      assert.deepEqual(
        { source: graph.source(id), target: graph.target(id), label: got.label, size: got.size, hidden: got.hidden, lineStyle: got.lineStyle },
        { source: want.source, target: want.target, label: want.label || null, size: want.width, hidden: want.hidden, lineStyle: want.lineStyle },
        id,
      );
      assert.equal(got.color, paintColor(want.color, want.opacity), id);
    }
    session.close();
  }
});

test("there is a drawing for every icon name of the core, and no other", () => {
  assert.deepEqual([...ICON_NAMES].sort(), iconNames().sort());
  // A browser draws a path up to its first mistake, without a word.
  for (const [name, drawing] of Object.entries(ICONS)) assert.equal(readable(drawing), drawing.length, `${name}: ${drawing}`);
});

/** How far a browser can read a path that starts from a place of its own. */
function readable(path: string): number {
  const number = String.raw`[\s,]*-?(?:\d*\.\d+|\d+)`;
  const sets: Record<string, string> = { m: number.repeat(2), l: number.repeat(2), t: number.repeat(2), h: number, v: number, c: number.repeat(6), s: number.repeat(4), q: number.repeat(4), a: `${number.repeat(3)}${String.raw`[\s,]*[01]`.repeat(2)}${number.repeat(2)}` };
  const step = Object.entries(sets).map(([letter, set]) => `[${letter}${letter.toUpperCase()}](?:${set})+`).join("|");
  return new RegExp(`^(?=M)(?:\\s*(?:${step}|[zZ]))+`).exec(path)?.[0].length ?? 0;
}

test("a node a rule hid is hidden, and so is an edge that touches it", () => {
  const { resolved, session } = resolve(withHidden);
  const graph = buildGraph(resolved);
  assert.equal(graph.getNodeAttribute("n2", "hidden"), true);
  assert.equal(graph.getNodeAttribute("n1", "hidden"), false);
  assert.equal(graph.getEdgeAttribute("e2", "hidden"), true);
  assert.equal(graph.getEdgeAttribute("e1", "hidden"), false);
  session.close();
});

test("paint never relayouts: a new style or theme keeps every key and every position", () => {
  const { resolved, session } = resolve(conformance);
  const graph = buildGraph(resolved);
  const before = { nodes: graph.nodes(), edges: graph.edges(), at: positions(graph), colors: graph.mapNodes((_id, a) => a.color) };

  const restyled: DisplaySpec = structuredClone(conformance.spec);
  restyled.styles!.classes!.CustomerAccount = { color: "#112233", shape: "hexagon", size: 20 };
  restyled.styles!.rules = [];
  for (const [spec, theme] of [[restyled, undefined], [restyled, "light"], [conformance.spec, "light"]] as const) {
    paintGraph(graph, { ...resolved, columns: session.resolveColumns(spec, { theme }) });
    assert.deepEqual(graph.nodes(), before.nodes);
    assert.deepEqual(graph.edges(), before.edges);
    assert.deepEqual(positions(graph), before.at);
  }
  // ...and the repaint did happen.
  paintGraph(graph, { ...resolved, columns: session.resolveColumns(restyled) });
  assert.notDeepEqual(graph.mapNodes((_id, a) => a.color), before.colors);
  assert.equal(SHAPES[graph.getNodeAttribute(ID.A3, "shape")], "hexagon");
  assert.equal(graph.getNodeAttribute(ID.A3, "size"), 20);
  session.close();
});

test("a node moves only when the spec's own layout changes", () => {
  const { resolved, session } = resolve(conformance);
  const graph = buildGraph(resolved);
  const before = positions(graph);
  const relaid: DisplaySpec = { ...conformance.spec, layout: { ...conformance.spec.layout, algorithm: "circular" } };
  paintGraph(graph, { ...resolved, columns: session.resolveColumns(relaid) });
  assert.notDeepEqual(positions(graph), before);
  paintGraph(graph, { ...resolved, columns: session.resolveColumns(conformance.spec) });
  assert.deepEqual(positions(graph), before);
  session.close();
});

test("a repaint keeps the hover highlight", () => {
  const { resolved, session } = resolve(conformance);
  const graph = buildGraph(resolved);
  graph.setNodeAttribute(ID.A1, "highlighted", true);
  paintGraph(graph, { ...resolved, columns: session.resolveColumns(conformance.spec, { theme: "light" }) });
  assert.equal(graph.getNodeAttribute(ID.A1, "highlighted"), true);
  assert.equal(graph.getNodeAttribute(ID.A2, "highlighted"), undefined);
  session.close();
});

test("columns resolved for another view are refused", () => {
  const a = resolve(conformance);
  const b = resolve(withHidden);
  const graph = buildGraph(a.resolved);
  assert.throws(() => paintGraph(graph, b.resolved), /different view/);
  assert.throws(() => buildGraph({ ...a.resolved, columns: b.resolved.columns }), /do not belong/);
  a.session.close();
  b.session.close();
});

test("a duplicate node id is an error, not a silent merge", () => {
  const view = { ...conformance.view, nodes: [...conformance.view.nodes, conformance.view.nodes[0]!] };
  const { resolved, session } = resolve({ ...conformance, view });
  assert.throws(() => buildGraph(resolved), /duplicate node id/);
  session.close();
});

test("a part-transparent colour is premultiplied for sigma, and others pass through", () => {
  assert.equal(paintColor("#4e79a7", 1), "#4e79a7");
  assert.equal(paintColor("#ff8000", 0.5), "rgba(128,64,0,0.5)");
  assert.equal(paintColor("#f80", 0.5), "rgba(128,68,0,0.5)");
  assert.equal(paintColor("#ffffff", 0), "rgba(0,0,0,0)");
  assert.equal(paintColor("rebeccapurple", 0.5), "rebeccapurple");
  for (const dark of ["#000080", "#008", "navy", "rgb(0, 0, 80)"]) assert.equal(inkOn(dark), LIGHT_INK, dark);
  for (const light of ["#ffd700", "gold", "rgb(255, 215, 0)"]) assert.equal(inkOn(light), DARK_INK, light);
  // Black has more contrast with this one, but white has enough.
  assert.equal(inkOn("#00979d"), LIGHT_INK);
  for (const unread of ["transparent", "hsl(50 90% 60%)", "rgb(255 215 0)"]) assert.equal(inkOn(unread), "currentColor", unread);
});

test("a node of a colour that sigma cannot read has a white icon, as it is drawn black", () => {
  const { resolved, session } = resolve(conformance);
  const at = resolved.columns.nodes.color[0]!;
  const icon = (color: string) => {
    const strings = resolved.columns.strings.map((own, i) => (i === at ? color : own));
    const graph = buildGraph({ ...resolved, columns: { ...resolved.columns, strings } });
    return graph.getNodeAttribute(graph.nodes()[0]!, "lightIcon");
  };
  assert.equal(icon("hsl(50 90% 60%)"), icon("#000000"));
  assert.notEqual(icon("#ffd700"), icon("#000000"));
  session.close();
});

test("syncing to a smaller or larger graph matches building it afresh, without a new graph", () => {
  const whole = conformance;
  const kept = new Set([ID.A1, ID.A2, ID.U1]);
  const part = {
    ...whole,
    view: {
      ...whole.view,
      nodes: whole.view.nodes.filter((node) => kept.has(node.id)),
      edges: whole.view.edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target)),
    },
  };
  const all = resolve(whole);
  const some = resolve(part);
  const drawn = (graph: CanvasGraph) => ({
    nodes: graph.mapNodes((id, a) => [id, a]),
    edges: graph.mapEdges((id, a, source, target) => [id, source, target, a]),
  });
  const sorted = (picture: ReturnType<typeof drawn>) => ({
    nodes: [...picture.nodes].sort(([a], [b]) => String(a).localeCompare(String(b))),
    edges: [...picture.edges].sort(([a], [b]) => String(a).localeCompare(String(b))),
  });

  const graph = buildGraph(all.resolved);
  syncGraph(graph, some.resolved);
  assert.deepEqual(sorted(drawn(graph)), sorted(drawn(buildGraph(some.resolved))));
  syncGraph(graph, all.resolved);
  assert.deepEqual(sorted(drawn(graph)), sorted(drawn(buildGraph(all.resolved))));
  all.session.close();
  some.session.close();
});

test("a graph that grew in place is repainted by id, not by the order its nodes arrived", () => {
  const all = resolve(conformance);
  const first = conformance.view.nodes.find((n) => n.id === all.resolved.view.nodes[all.resolved.order.nodeOrder[0]!]!.id)!;
  const fewer = { ...conformance, view: { ...conformance.view, nodes: conformance.view.nodes.filter((n) => n !== first) } };
  const some = resolve(fewer);
  const graph = buildGraph(some.resolved);
  syncGraph(graph, all.resolved);
  assert.notEqual(graph.nodes()[0], first.id, "the first node in the columns arrived last");
  paintGraph(graph, all.resolved);
  const fresh = buildGraph(all.resolved);
  for (const id of fresh.nodes()) assert.deepEqual(graph.getNodeAttributes(id), fresh.getNodeAttributes(id), id);
  for (const id of fresh.edges()) assert.deepEqual(graph.getEdgeAttributes(id), fresh.getEdgeAttributes(id), id);
  all.session.close();
  some.session.close();
});

test("many drops go through the caller, a few do not", () => {
  const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: "" }));
  const of = (count: number) => resolve({ ...conformance, view: { nodes: nodes.slice(0, count), edges: [] } });
  const sets = [of(30), of(25), of(1)];
  const graph = buildGraph(sets[0]!.resolved);
  let batches = 0;
  const batch = (drop: () => void) => {
    batches++;
    drop();
  };
  syncGraph(graph, sets[1]!.resolved, batch);
  assert.deepEqual([graph.order, batches], [25, 0]);
  syncGraph(graph, sets[2]!.resolved, batch);
  assert.deepEqual([graph.order, batches], [1, 1]);
  for (const { session } of sets) session.close();
});

test("edges that change ends are dropped in one batch and come back", () => {
  const nodes = [{ id: "a", label: "" }, { id: "b", label: "" }];
  const of = (source: string, target: string) =>
    resolve({ ...conformance, view: { nodes, edges: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, source, target })) } });
  const [there, back] = [of("a", "b"), of("b", "a")];
  const graph = buildGraph(there.resolved);
  let batches = 0;
  syncGraph(graph, back.resolved, (drop) => {
    batches++;
    drop();
  });
  assert.deepEqual([batches, graph.size, graph.source("e7")], [1, 30, "b"]);
  there.session.close();
  back.session.close();
});

test("an edge has a head at its target, or where its relationship says", () => {
  const { resolved, session } = resolve(conformance);
  const graph = buildGraph(resolved);
  const arrows = () => [...new Set(graph.mapEdges((_id, edge) => edge.arrow))];
  assert.deepEqual(arrows(), ["target"]);
  const both: DisplaySpec = { ...conformance.spec, styles: { ...conformance.spec.styles, relationships: { transfersTo: { arrow: "both" } } } };
  paintGraph(graph, { ...resolved, columns: session.resolveColumns(both) });
  assert.ok(arrows().includes("both"));
  session.close();
});

test("the rows under a hovered node's label have names, and there are not too many", () => {
  const names = (property: string) => (property === "riskScore" ? "Risk score" : property);
  assert.deepEqual(hoverRows(undefined, names), []);
  assert.deepEqual(hoverRows([{ property: "riskScore", value: 0.9 }, { property: "active", value: true }, { property: "list", value: [1, 2] }], names), [["Risk score", "0.9"], ["active", "Yes"], ["list", "[1,2]"]]);
  const many = hoverRows(Array.from({ length: 11 }, (_, i) => ({ property: `p${i}`, value: "x".repeat(60), state: "partial" as const })), names);
  assert.equal(many.length, 8);
  assert.deepEqual(many[7], ["4 more", ""]);
  assert.match(many[0]![1], /^x{31}… \(incomplete\)$/, "cut, and still marked");
});

test("the tag of a hovered node stays on the canvas, and off the node", () => {
  const context = { canvas: { clientWidth: 800, clientHeight: 600 }, measureText: (text: string) => ({ width: text.length * 7 }) } as unknown as CanvasRenderingContext2D;
  const settings = { labelWeight: "500", labelSize: 13, labelFont: "x" };
  const box = (x: number, y: number, length: number) =>
    hoverTag(context, { x, y, size: 10, label: "Node", hoverInfo: [{ property: "n".repeat(length), value: "v".repeat(length) }] }, settings, (each) => each)!.box;
  assert.equal(box(100, 300, 5).x, 117, "on the right");
  assert.equal(box(780, 300, 5).x + box(780, 300, 5).width, 763, "on the left");
  // 476 wide, with room on neither side.
  assert.deepEqual(box(400, 300, 32), { x: 324, y: 317, width: 476, height: 50 });
  assert.equal(box(400, 580, 32).y, 580 - 17 - 50, "above, at the foot of the canvas");
  (context.canvas as { clientWidth: number }).clientWidth = 300;
  assert.deepEqual([box(150, 300, 32).x, box(150, 300, 32).width], [0, 300], "no wider than the canvas");
  assert.equal(hoverTag(context, { x: 0, y: 0, size: 1, label: null }, settings, (each) => each), null);
  // Text that has no room is cut, not squeezed, and a long name leaves room for its value.
  const narrow = (name: string, value: string) =>
    hoverTag(context, { x: 150, y: 300, size: 10, label: "L".repeat(400), hoverInfo: [{ property: name, value }] }, settings, (each) => each)!;
  assert.equal(narrow("a", "b").label, `${"L".repeat(39)}…`);
  assert.deepEqual(narrow("n".repeat(32), "v".repeat(32)).rows, [[`${"n".repeat(18)}…`, `${"v".repeat(18)}…`]]);
  assert.deepEqual(narrow("n".repeat(32), "vvvv").rows, [["n".repeat(32), "vvvv"]], "a short value leaves its room to the name");
});

test("a 2D canvas gets a colour back as it was before it was premultiplied", () => {
  assert.equal(plainColor("#90a1b9"), "#90a1b9");
  assert.equal(plainColor(paintColor("#90a1b9", 0.5)), "rgba(144,162,186,0.5)");
  assert.equal(plainColor(paintColor("#90a1b9", 0)), "rgba(0,0,0,0)");
});
