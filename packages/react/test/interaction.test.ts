import assert from "node:assert/strict";
import { test } from "node:test";

import { fitState, focusState, FOCUS_RATIO } from "../src/camera.js";
import { buildGraph } from "../src/graph.js";
import { edgeAt } from "../src/edgeAt.js";
import { loopsOf } from "../src/loops.js";
import { bindBoxSelect, bindContextMenu, bindInteractions, bindNodeDrag, type ContextRequest, type BoxSource, type ContextSource, type Rect, type NodeDragSource, type NodeEventSource } from "../src/interaction.js";
import { conformance, ID, resolve, withHidden } from "./fixtures.js";

/** A stand-in for Sigma that captures the handlers, so events are fired by hand without WebGL. */
function fakeRenderer() {
  const handlers = new Map<string, (e?: { node: string }) => void>();
  let refreshes = 0;
  const renderer = {
    on(event: string, handler: (e?: { node: string }) => void) {
      handlers.set(event, handler);
      return renderer;
    },
    refresh() {
      refreshes++;
    },
  } as NodeEventSource;
  return { renderer, fire: (event: string, node?: string) => handlers.get(event)!(node ? { node } : undefined), refreshes: () => refreshes };
}

function conformanceGraph() {
  const { resolved, session } = resolve(conformance);
  session.close();
  return buildGraph(resolved);
}

test("clicking a node calls onSelect with the view's own id", () => {
  const { renderer, fire } = fakeRenderer();
  const selected: string[] = [];
  bindInteractions(renderer, conformanceGraph(), () => ({ onSelect: (id) => selected.push(id) }));
  fire("clickNode", ID.A2);
  fire("clickNode", ID.H1);
  assert.deepEqual(selected, [ID.A2, ID.H1]);
});

test("clicking the stage clears the selection", () => {
  const { renderer, fire } = fakeRenderer();
  let cleared = 0;
  bindInteractions(renderer, conformanceGraph(), () => ({ onClearSelection: () => cleared++ }));
  fire("clickStage");
  assert.equal(cleared, 1);
});

test("a click within reach of an edge selects it, and any other clears", () => {
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = { on: (event: string, handler: (e?: unknown) => void) => handlers.set(event, handler), refresh: () => {} } as unknown as NodeEventSource;
  const heard: string[] = [];
  let hears = true;
  bindInteractions(
    renderer, conformanceGraph(),
    () => ({ onClearSelection: () => heard.push("clear"), ...(hears ? { onSelectEdge: (id) => heard.push(id) } : {}) }),
    ({ x }) => (x < 10 ? "e1" : null),
  );
  const click = (x: number, original = {}) => handlers.get("clickStage")!({ event: { x, y: 0, original } });
  click(5);
  click(50);
  click(5, { shiftKey: true });
  hears = false;
  click(5);
  assert.deepEqual(heard, ["e1", "clear", "clear"]);
});

test("hover highlights the node, redraws, and reports the id; leaving undoes it", () => {
  const graph = conformanceGraph();
  const { renderer, fire, refreshes } = fakeRenderer();
  const hovered: Array<string | null> = [];
  bindInteractions(renderer, graph, () => ({ onHover: (id) => hovered.push(id) }));
  fire("enterNode", ID.A1);
  assert.equal(graph.getNodeAttribute(ID.A1, "highlighted"), true);
  fire("leaveNode", ID.A1);
  assert.equal(graph.getNodeAttribute(ID.A1, "highlighted"), false);
  assert.deepEqual(hovered, [ID.A1, null]);
  assert.equal(refreshes(), 2);
});

test("dragging a node moves it and keeps the camera from panning", () => {
  const graph = conformanceGraph();
  const handlers = new Map<string, (e?: unknown) => void>();
  let prevented = 0;
  const renderer = {
    on(event: string, handler: (e?: unknown) => void) {
      handlers.set(event, handler);
      return renderer;
    },
    refresh() {},
    getContainer: () => ({ style: { cursor: "" } }),
    viewportToGraph: (point: { x: number; y: number }) => point,
  };
  bindNodeDrag(renderer as NodeDragSource, graph);
  const { x, y } = graph.getNodeAttributes(ID.A1);
  handlers.get("downNode")!({ node: ID.A1 });
  handlers.get("moveBody")!({
    event: {
      x: x + 3,
      y: y - 2,
      preventSigmaDefault: () => {
        prevented += 1;
      },
    },
  });
  assert.equal(graph.getNodeAttribute(ID.A1, "x"), x + 3);
  assert.equal(graph.getNodeAttribute(ID.A1, "y"), y - 2);
  assert.equal(prevented, 1);
  handlers.get("upStage")!();
  handlers.get("moveBody")!({
    event: { x: 0, y: 0, preventSigmaDefault: () => { prevented += 1; } },
  });
  assert.equal(graph.getNodeAttribute(ID.A1, "x"), x + 3);
  assert.equal(prevented, 1);
});

test("letting go of a dragged node reports where, and only after it moved", () => {
  const graph = conformanceGraph();
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = {
    on(event: string, handler: (e?: unknown) => void) {
      handlers.set(event, handler);
      return renderer;
    },
    refresh() {},
    getContainer: () => ({ style: { cursor: "" } }),
    viewportToGraph: (point: { x: number; y: number }) => point,
  };
  const drops: Array<[string, number, number]> = [];
  const drag = bindNodeDrag(renderer as NodeDragSource, graph, () => (id, at) => drops.push([id, at.x, at.y]));
  // A click without a move is not a drop.
  handlers.get("downNode")!({ node: ID.A1 });
  assert.equal(drag.dragging(), ID.A1);
  handlers.get("upNode")!();
  assert.equal(drag.dragging(), null);
  assert.deepEqual(drops, []);
  handlers.get("downNode")!({ node: ID.A2 });
  handlers.get("moveBody")!({ event: { x: 40, y: -7, preventSigmaDefault: () => {} } });
  handlers.get("upStage")!();
  assert.deepEqual(drops, [[ID.A2, 40, -7]]);
});

test("the callbacks in force at the time of the event are the ones called", () => {
  const { renderer, fire } = fakeRenderer();
  const seen: string[] = [];
  let current = { onSelect: (id: string) => seen.push(`first:${id}`) };
  bindInteractions(renderer, conformanceGraph(), () => current);
  fire("clickNode", ID.U1);
  current = { onSelect: (id: string) => seen.push(`second:${id}`) };
  fire("clickNode", ID.U1);
  assert.deepEqual(seen, [`first:${ID.U1}`, `second:${ID.U1}`]);
});

test("fitting shows the whole graph; focusing centres on a node in the graph's bounding box", () => {
  assert.deepEqual(fitState(), { x: 0.5, y: 0.5, ratio: 1, angle: 0 });
  const graph = conformanceGraph();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  graph.forEachNode((_id, a) => {
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
  });
  const { x, y } = graph.getNodeAttributes(ID.A2);
  // Sigma scales both axes by the longer side and centres the shorter one.
  const side = Math.max(maxX - minX, maxY - minY);
  assert.deepEqual(focusState(graph, ID.A2), {
    x: 0.5 + (x - (minX + maxX) / 2) / side,
    y: 0.5 + (y - (minY + maxY) / 2) / side,
    ratio: FOCUS_RATIO,
    angle: 0,
  });
  assert.equal(focusState(graph, "no-such-node"), null);
});

test("a hidden node cannot be focused", () => {
  const { resolved, session } = resolve(withHidden);
  session.close();
  const graph = buildGraph(resolved);
  assert.equal(focusState(graph, "n2"), null);
  assert.notEqual(focusState(graph, "n1"), null);
});

test("a press that barely moves is a click, and a node removed while held ends the drag", () => {
  const graph = conformanceGraph();
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = {
    on(event: string, handler: (e?: unknown) => void) {
      handlers.set(event, handler);
      return renderer;
    },
    refresh() {},
    getContainer: () => ({ style: { cursor: "" } }),
    viewportToGraph: (point: { x: number; y: number }) => point,
  };
  const drops: string[] = [];
  const drag = bindNodeDrag(renderer as NodeDragSource, graph, () => (id) => drops.push(id));
  const move = (x: number, y: number) => handlers.get("moveBody")!({ event: { x, y, preventSigmaDefault: () => {} } });
  const before = graph.getNodeAttribute(ID.A1, "x");
  handlers.get("downNode")!({ node: ID.A1, event: { x: 100, y: 100 } });
  move(101, 102);
  handlers.get("upNode")!();
  assert.equal(graph.getNodeAttribute(ID.A1, "x"), before);
  assert.deepEqual(drops, []);

  handlers.get("downNode")!({ node: ID.A1, event: { x: 100, y: 100 } });
  move(120, 100);
  graph.dropNode(ID.A1);
  move(130, 100);
  assert.equal(drag.dragging(), null);
  handlers.get("upStage")!();
  assert.deepEqual(drops, []);
});

test("only the main button drags, and a hold starts with the first real movement", () => {
  const graph = conformanceGraph();
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = {
    on(event: string, handler: (e?: unknown) => void) {
      handlers.set(event, handler);
      return renderer;
    },
    refresh() {},
    getContainer: () => ({ style: { cursor: "" } }),
    viewportToGraph: (point: { x: number; y: number }) => point,
  };
  const holds: boolean[] = [];
  const drag = bindNodeDrag(renderer as NodeDragSource, graph, () => undefined, (held) => holds.push(held));
  const press = (button: number) => handlers.get("downNode")!({ node: ID.A1, event: { x: 0, y: 0, original: { button } } });
  press(2);
  assert.equal(drag.dragging(), null);
  press(0);
  assert.deepEqual([drag.dragging(), drag.holding()], [ID.A1, null]);
  for (const x of [2, 10, 20]) handlers.get("moveBody")!({ event: { x, y: 0, preventSigmaDefault: () => {} } });
  assert.equal(drag.holding(), ID.A1);
  handlers.get("upNode")!();
  assert.equal(drag.holding(), null);
  assert.deepEqual(holds, [true, false]);
});

test("the edge under a point is the nearest one within reach, dashed or thin", () => {
  const graph = conformanceGraph();
  graph.updateEachNodeAttributes((_, a) => ({ ...a, x: 0, y: 500 }));
  const edge = graph.edges()[0]!;
  const [source, target] = graph.extremities(edge);
  graph.mergeNodeAttributes(source, { x: 0, y: 0 });
  graph.mergeNodeAttributes(target, { x: 100, y: 0 });
  const at = (x: number, y: number, width?: number) => edgeAt(graph, { x, y }, (p) => p, () => width ?? 1);
  assert.equal(at(50, 5), edge);
  assert.equal(at(50, 9), null);
  assert.equal(at(50, 9, 10), edge, "a wide line reaches further");
  assert.equal(at(-20, 0), null, "past its end is not on it");
  graph.setNodeAttribute(target, "hidden", true);
  assert.equal(at(50, 0), null, "an edge of a hidden node is not drawn");
});

test("an edge from a node to itself is under a point on its loop, and not in the middle of the node", () => {
  const graph = conformanceGraph();
  graph.updateEachNodeAttributes((_, a) => ({ ...a, x: 0, y: 5000 }));
  const node = graph.nodes()[0]!;
  const like = graph.getEdgeAttributes(graph.edges()[0]!);
  graph.forEachEdge(node, (edge) => graph.dropEdge(edge));
  graph.mergeNodeAttributes(node, { x: 100, y: 100, size: 20 });
  graph.addDirectedEdgeWithKey("loop", node, node, { ...like, hidden: false, size: 1 });
  const [loop] = loopsOf(graph, (p) => p, (size) => size);
  assert.ok(loop!.y < 100 - 20 && loop!.x === 100 && loop!.node === node, "above the node: its label is below");
  const at = (x: number, y: number) => edgeAt(graph, { x, y }, (p) => p, (size) => size);
  assert.equal(at(loop!.x + loop!.radius, loop!.y), "loop");
  assert.equal(at(100, 100), null);
});

test("a right-click or a long press says what it is on, and where in the window", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const graph = conformanceGraph();
  const handlers = new Map<string, (e?: unknown) => void>();
  let onDom: (e: { preventDefault: () => void }) => void = () => {};
  const renderer = {
    on: (event: string, handler: (e?: unknown) => void) => handlers.set(event, handler),
    graphToViewport: (p: unknown) => p,
    scaleSize: (size: number) => size,
    getContainer: () => ({
      getBoundingClientRect: () => ({ left: 10, top: 20 }),
      addEventListener: (_: string, handler: typeof onDom) => { onDom = handler; },
      removeEventListener: (_: string, handler: typeof onDom) => { if (handler === onDom) onDom = () => {}; },
    }),
  };
  const asked: ContextRequest[] = [];
  let listening = true;
  const menu = bindContextMenu(renderer as unknown as ContextSource, graph, () => (listening ? (request) => asked.push(request) : undefined));
  const fire = (event: string, e?: unknown) => handlers.get(event)!(e);
  const far = { x: 9999, y: 9999 };
  const finger = { original: { touches: [{}] } };

  fire("rightClickNode", { node: ID.A1, event: { x: 1, y: 2 } });
  fire("rightClickStage", { event: far });
  assert.deepEqual(asked.splice(0), [{ x: 11, y: 22, target: "node", id: ID.A1 }, { x: 10009, y: 10019, target: "canvas" }]);

  // Held; then moved, lifted, or pressed with a mouse.
  fire("downNode", { node: ID.A1, event: { x: 1, y: 2, ...finger } });
  t.mock.timers.tick(600);
  assert.equal(asked.splice(0).length, 1);
  let panned = true;
  fire("moveBody", { event: { x: 60, y: 60, preventSigmaDefault: () => { panned = false; } } });
  assert.equal(panned, false, "the finger that asked does not pan");
  assert.equal(menu.asked(), true);
  fire("downStage", { event: { ...far, ...finger } });
  fire("moveBody", { event: { x: 9999, y: 9980, preventSigmaDefault: () => assert.fail("a press that asked for nothing pans") } });
  t.mock.timers.tick(600);
  fire("downStage", { event: { ...far, ...finger } });
  fire("upStage");
  t.mock.timers.tick(600);
  fire("downNode", { node: ID.A1, event: { x: 1, y: 2, original: { button: 0 } } });
  t.mock.timers.tick(600);
  assert.deepEqual(asked, []);

  let prevented = 0;
  const dom = { preventDefault: () => { prevented += 1; } };
  onDom(dom);
  listening = false;
  onDom(dom);
  listening = true;
  menu.stop();
  onDom(dom);
  assert.equal(prevented, 1, "without a listener the browser's own menu opens");
});

test("a key held on a click adds to the selection, and two quick ones do not zoom", () => {
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = { on: (event: string, handler: (e?: unknown) => void) => handlers.set(event, handler), refresh() {} };
  const heard: unknown[] = [];
  bindInteractions(renderer as unknown as NodeEventSource, conformanceGraph(), () => ({
    onSelect: (id, { add }) => heard.push([id, add]),
    onClearSelection: () => heard.push("clear"),
  }));
  let zooms = 2;
  const event = (keys: object) => ({ original: keys, preventSigmaDefault: () => { zooms -= 1; } });
  handlers.get("clickNode")!({ node: ID.A1, event: event({}) });
  handlers.get("clickNode")!({ node: ID.A2, event: event({ metaKey: true }) });
  handlers.get("doubleClickNode")!({ node: ID.A3, event: event({ shiftKey: true }) });
  handlers.get("doubleClickNode")!({ node: ID.A3, event: event({}) });
  handlers.get("clickStage")!({ event: event({ shiftKey: true }) });
  handlers.get("clickStage")!({ event: event({}) });
  handlers.get("doubleClickStage")!({ event: event({ shiftKey: true }) });
  handlers.get("doubleClickStage")!({ event: event({}) });
  assert.deepEqual(heard, [[ID.A1, false], [ID.A2, true], [ID.A3, true], "clear"]);
  assert.equal(zooms, 0, "one on a node and one on the stage, both with a key");
});

test("Shift and a drag on the stage select the nodes in the box; other drags pan", () => {
  const graph = conformanceGraph();
  graph.updateEachNodeAttributes((_, a) => ({ ...a, x: 500, y: 500 }));
  graph.mergeNodeAttributes(ID.A1, { x: 10, y: 10 });
  graph.mergeNodeAttributes(ID.A2, { x: 20, y: 30, hidden: true });
  const handlers = new Map<string, (e?: unknown) => void>();
  const renderer = { on: (event: string, handler: (e?: unknown) => void) => handlers.set(event, handler), graphToViewport: (p: unknown) => p, getMouseCaptor: () => captor };
  const captor = { isMouseDown: true };
  const found: string[][] = [];
  const drawn: Array<Rect | null> = [];
  let panned = 0;
  const box = bindBoxSelect(renderer as unknown as BoxSource, graph, () => (ids) => found.push(ids), (rect) => drawn.push(rect));
  const drag = (original: object, to: number) => {
    panned = 1;
    handlers.get("downStage")!({ event: { x: 50, y: 50, original } });
    handlers.get("moveBody")!({ event: { x: to, y: to, preventSigmaDefault: () => { panned = 0; } } });
    handlers.get("upStage")!();
  };
  drag({ button: 0, shiftKey: true }, 0);
  assert.deepEqual(found, [[ID.A1]], "not the hidden one, nor those outside");
  assert.deepEqual(drawn, [{ left: 0, top: 0, width: 50, height: 50 }, null]);
  assert.deepEqual([panned, box.drew()], [0, true]);
  drag({ button: 0 }, 0);
  assert.deepEqual([panned, box.drew()], [1, false]);
  drag({ button: 0, shiftKey: true }, 51);
  assert.equal(box.drew(), false, "a click that shifts by a pixel draws nothing");
  assert.equal(found.length, 1);

  const start = () => {
    handlers.get("downStage")!({ event: { x: 50, y: 50, original: { button: 0, shiftKey: true } } });
    handlers.get("moveBody")!({ event: { x: 0, y: 0, preventSigmaDefault() {} } });
  };
  // Given up: the rest of the drag neither draws, pans, nor selects.
  start();
  box.cancel();
  assert.equal(drawn.at(-1), null);
  panned = 1;
  handlers.get("moveBody")!({ event: { x: 5, y: 5, preventSigmaDefault: () => { panned = 0; } } });
  handlers.get("upStage")!();
  assert.deepEqual([drawn.at(-1), panned, found.length, box.drew(), box.drawing()], [null, 0, 1, true, false]);
  // The release never came: the next move without a button, or the next press, ends it.
  start();
  handlers.get("moveBody")!({ event: { x: 5, y: 5, original: { buttons: 0 }, preventSigmaDefault() {} } });
  assert.deepEqual([drawn.at(-1), box.drawing(), captor.isMouseDown], [null, false, false]);
  start();
  drag({ button: 0 }, 0);
  assert.deepEqual([drawn.at(-1), panned, found.length], [null, 1, 1]);
});
