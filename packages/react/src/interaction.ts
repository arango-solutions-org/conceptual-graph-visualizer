// Hover and selection, wired to anything that emits Sigma's node events. Kept apart from the
// component so the wiring can be tested with a stand-in renderer, without WebGL.

import { edgeAt } from "./edgeAt.js";
import type { CanvasGraph } from "./graph.js";

type ClickEvent = { event?: { x: number; y: number; original?: object; preventSigmaDefault?(): void } };
type NodeEvent = { node: string } & ClickEvent;

export interface NodeEventSource {
  on(event: "enterNode" | "leaveNode" | "clickNode" | "doubleClickNode", handler: (e: NodeEvent) => void): unknown;
  on(event: "clickStage" | "doubleClickStage", handler: (e?: ClickEvent) => void): unknown;
  refresh(): void;
}

export interface InteractionCallbacks {
  /**
   * A node was clicked: its id as the view gave it. `add` is true with Shift, or Ctrl
   * (Cmd on a Mac, where a Ctrl-click asks for the menu), held: add it to the selection, or take it out if it is there.
   */
  onSelect?: (id: string, how: { add: boolean }) => void;
  /** The empty stage was clicked, without a key that adds to the selection. */
  onClearSelection?: () => void;
  /** An edge was clicked, or the stage within reach of one: its id. Without this, that clears. */
  onSelectEdge?: (id: string) => void;
  onHover?: (id: string | null) => void;
}

/** Shift, Ctrl or Cmd: keep what is selected. */
function adds({ event }: ClickEvent): boolean {
  const { shiftKey, ctrlKey, metaKey } = (event?.original ?? {}) as { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
  return Boolean(shiftKey || ctrlKey || metaKey);
}

export interface PointerPoint {
  x: number;
  y: number;
  preventSigmaDefault(): void;
  original?: object;
}

/** Where a node was pressed, and with what. */
export interface PressPoint {
  x: number;
  y: number;
  original?: object;
}

/** Enough of Sigma to drag a node without also panning the camera. */
export interface NodeDragSource {
  on(event: "downNode", handler: (e: { node: string; event?: PressPoint }) => void): unknown;
  on(event: "enterNode", handler: (e: { node: string }) => void): unknown;
  on(event: "leaveNode", handler: () => void): unknown;
  on(event: "moveBody", handler: (e: { event: PointerPoint }) => void): unknown;
  on(event: "upNode" | "upStage", handler: () => void): unknown;
  viewportToGraph(point: { x: number; y: number }): { x: number; y: number };
  getContainer(): { style: { cursor: string } };
  refresh(): void;
}

/** What `bindNodeDrag` reports about a drag. */
export interface NodeDrag {
  /** The node being dragged, or null. A position from elsewhere should leave it alone. */
  dragging: () => string | null;
  /** The same, once the pointer has moved far enough to be a drag. */
  holding: () => string | null;
  /** Lets go of a node that has not moved yet, as when the press turns out to ask for a menu. */
  cancel: () => void;
  /** The latest press on a node moved it. */
  moved: () => boolean;
}

/** The pointer has to go this many pixels before a press on a node is a drag and not a click. */
const DRAG_DISTANCE = 4;

/**
 * Drag a node by its id. Moving the pointer keeps the camera still. `onDrop` hears where a
 * node that actually moved was let go. `onHold` hears true when a drag starts to move a node and
 * false when it is over.
 */
export function bindNodeDrag(
  renderer: NodeDragSource,
  graph: CanvasGraph,
  onDrop: () => ((id: string, at: { x: number; y: number }) => void) | undefined = () => undefined,
  onHold: (held: boolean) => void = () => {},
): NodeDrag {
  let dragged: string | null = null;
  let moved = false;
  let pressed: { x: number; y: number } | null = null;
  const container = renderer.getContainer();
  const cursor = (value: string) => {
    container.style.cursor = value;
  };
  renderer.on("enterNode", () => {
    if (!dragged) cursor("pointer");
  });
  renderer.on("leaveNode", () => {
    if (!dragged) cursor("");
  });
  renderer.on("downNode", ({ node, event }) => {
    if (!graph.hasNode(node)) return;
    // Sigma reports a press of any button here, but only the release of the main one.
    const button = (event?.original as { button?: number } | undefined)?.button;
    if (button !== undefined && button !== 0) return;
    pressed = event ? { x: event.x, y: event.y } : null;
    dragged = node;
    moved = false;
    cursor("grabbing");
  });
  renderer.on("moveBody", ({ event }) => {
    if (!dragged) return;
    // An update can remove the node while it is held.
    if (!graph.hasNode(dragged)) {
      dragged = null;
      cursor("");
      if (moved) onHold(false);
      return;
    }
    // Stop the camera pan that a drag on the stage would otherwise start.
    event.preventSigmaDefault();
    if (!moved && pressed && Math.hypot(event.x - pressed.x, event.y - pressed.y) < DRAG_DISTANCE) return;
    if (!moved) onHold(true);
    const at = renderer.viewportToGraph(event);
    graph.setNodeAttribute(dragged, "x", at.x);
    graph.setNodeAttribute(dragged, "y", at.y);
    moved = true;
    renderer.refresh();
  });
  const stop = () => {
    if (!dragged) return;
    const id = dragged;
    dragged = null;
    cursor("");
    if (!moved) return;
    if (graph.hasNode(id)) {
      onDrop()?.(id, { x: graph.getNodeAttribute(id, "x"), y: graph.getNodeAttribute(id, "y") });
    }
    onHold(false);
  };
  renderer.on("upNode", stop);
  renderer.on("upStage", stop);
  const cancel = () => {
    if (!dragged || moved) return;
    dragged = null;
    cursor("");
  };
  return { dragging: () => dragged, holding: () => (moved ? dragged : null), cancel, moved: () => moved };
}

/** A menu was asked for: what on, and where, in pixels from the window's top left. */
export type ContextRequest = { x: number; y: number } & ({ target: "node" | "edge"; id: string } | { target: "canvas" });

/** Enough of Sigma to tell what a right-click or a long press is on. */
export interface ContextSource {
  on(event: "rightClickNode" | "downNode", handler: (e: { node: string; event: PressPoint }) => void): unknown;
  on(event: "rightClickStage" | "downStage", handler: (e: { event: PressPoint }) => void): unknown;
  on(event: "moveBody", handler: (e: { event: PointerPoint }) => void): unknown;
  on(event: "upNode" | "upStage", handler: () => void): unknown;
  graphToViewport(at: { x: number; y: number }): { x: number; y: number };
  scaleSize(size: number): number;
  getContainer(): Pick<HTMLElement, "getBoundingClientRect" | "addEventListener" | "removeEventListener">;
}

/** How long a finger rests before it asks for a menu. */
const LONG_PRESS_MS = 500;

/**
 * Reports a right-click, or a long press with one finger, on a node, an edge, or neither. While
 * `callback` gives nothing, the browser's own menu opens as usual. Until the next press, the same
 * button or finger then neither pans nor counts as a click: `asked` says so.
 */
export function bindContextMenu(
  renderer: ContextSource,
  graph: CanvasGraph,
  callback: () => ((request: ContextRequest) => void) | undefined,
): { asked: () => boolean; stop: () => void } {
  const container = renderer.getContainer();
  const onDom = (event: Event) => {
    if (callback()) event.preventDefault();
  };
  container.addEventListener("contextmenu", onDom);
  let asked = false;
  const ask = ({ x, y }: PressPoint, node: string | null) => {
    const tell = callback();
    if (!tell) return;
    asked = true;
    const box = container.getBoundingClientRect();
    const at = { x: box.left + x, y: box.top + y };
    if (node !== null) return tell({ ...at, target: "node", id: node });
    const edge = edgeAt(graph, { x, y }, (p) => renderer.graphToViewport(p), (size) => renderer.scaleSize(size));
    tell(edge === null ? { ...at, target: "canvas" } : { ...at, target: "edge", id: edge });
  };
  renderer.on("rightClickNode", ({ node, event }) => ask(event, node));
  renderer.on("rightClickStage", ({ event }) => ask(event, null));

  let press: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  const stop = () => {
    if (press) clearTimeout(press.timer);
    press = null;
  };
  const down = (event: PressPoint, node: string | null) => {
    stop();
    asked = false;
    const touches = (event.original as { touches?: { length: number } } | undefined)?.touches;
    if (touches?.length !== 1) return;
    const { x, y } = event;
    const timer = setTimeout(() => {
      press = null;
      // An update can remove the node while it is held.
      if (node === null || graph.hasNode(node)) ask({ x, y }, node);
    }, LONG_PRESS_MS);
    press = { x, y, timer };
  };
  renderer.on("downNode", ({ node, event }) => down(event, node));
  renderer.on("downStage", ({ event }) => down(event, null));
  renderer.on("moveBody", ({ event }) => {
    if (asked) event.preventSigmaDefault();
    if (press && Math.hypot(event.x - press.x, event.y - press.y) >= DRAG_DISTANCE) stop();
  });
  renderer.on("upNode", stop);
  renderer.on("upStage", stop);
  return {
    asked: () => asked,
    stop: () => {
      stop();
      container.removeEventListener("contextmenu", onDom);
    },
  };
}

/** Enough of Sigma to draw a box on the stage. */
export interface BoxSource {
  on(event: "downStage", handler: (e: { event: PressPoint }) => void): unknown;
  on(event: "downNode", handler: () => void): unknown;
  on(event: "moveBody", handler: (e: { event: PointerPoint }) => void): unknown;
  on(event: "upNode" | "upStage", handler: () => void): unknown;
  graphToViewport(at: { x: number; y: number }): { x: number; y: number };
  getMouseCaptor(): { isMouseDown: boolean };
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Shift and a drag on the stage draw a box. `callback` hears the nodes whose middle is in it, and
 * `draw` the box in pixels as it grows, then null. While `callback` gives nothing, the drag pans.
 * `drawing` is true from the press to the release. `drew` says whether the latest press drew a box,
 * so that its release is not a click. `cancel` gives up the box; the rest of that drag does nothing.
 */
export function bindBoxSelect(
  renderer: BoxSource,
  graph: CanvasGraph,
  callback: () => ((ids: string[]) => void) | undefined,
  draw: (box: Rect | null) => void,
): { drawing: () => boolean; drew: () => boolean; cancel: () => void } {
  let from: { x: number; y: number } | null = null;
  let box: Rect | null = null;
  let drew = false;
  let cancelled = false;
  const clear = () => {
    if (box) draw(null);
    box = null;
  };
  /** Also ends a box whose release never came, as when a dialog opened during the drag. */
  const reset = () => {
    clear();
    from = null;
    drew = false;
    cancelled = false;
  };
  renderer.on("downNode", reset);
  renderer.on("downStage", ({ event }) => {
    reset();
    const { button, shiftKey } = (event.original ?? {}) as { button?: number; shiftKey?: boolean };
    from = button === 0 && shiftKey && callback() ? { x: event.x, y: event.y } : null;
  });
  renderer.on("moveBody", ({ event }) => {
    if (!from) return;
    event.preventSigmaDefault();
    if ((event.original as { buttons?: number } | undefined)?.buttons === 0) {
      // Sigma missed the release too, and would pan by the whole box on the next move.
      renderer.getMouseCaptor().isMouseDown = false;
      return reset();
    }
    if (cancelled) return;
    if (!box && Math.hypot(event.x - from.x, event.y - from.y) < DRAG_DISTANCE) return;
    box = {
      left: Math.min(from.x, event.x), top: Math.min(from.y, event.y),
      width: Math.abs(event.x - from.x), height: Math.abs(event.y - from.y),
    };
    drew = true;
    draw(box);
  });
  const finish = () => {
    const drawn = box;
    clear();
    from = null;
    if (!drawn) return;
    const inside: string[] = [];
    graph.forEachNode((id, { x, y, hidden }) => {
      const at = renderer.graphToViewport({ x, y });
      const [right, down] = [at.x - drawn.left, at.y - drawn.top];
      if (!hidden && right >= 0 && right <= drawn.width && down >= 0 && down <= drawn.height) inside.push(id);
    });
    if (inside.length > 0) callback()?.(inside);
  };
  renderer.on("upNode", finish);
  renderer.on("upStage", finish);
  const cancel = () => {
    if (!from) return;
    clear();
    cancelled = true;
    drew = true;
  };
  return { drawing: () => from !== null, drew: () => drew, cancel };
}

export function bindInteractions(
  renderer: NodeEventSource,
  graph: CanvasGraph,
  callbacks: () => InteractionCallbacks,
  edgeNear: (point: { x: number; y: number }) => string | null = () => null,
): void {
  renderer.on("enterNode", ({ node }) => {
    if (graph.hasNode(node)) graph.setNodeAttribute(node, "highlighted", true);
    renderer.refresh();
    callbacks().onHover?.(node);
  });
  renderer.on("leaveNode", ({ node }) => {
    if (graph.hasNode(node)) graph.setNodeAttribute(node, "highlighted", false);
    renderer.refresh();
    callbacks().onHover?.(null);
  });
  renderer.on("clickNode", (e) => {
    callbacks().onSelect?.(e.node, { add: adds(e) });
  });
  // Sigma takes two quick clicks for a double click and zooms, even on two different nodes. While
  // adding to a selection they are two clicks.
  renderer.on("doubleClickNode", (e) => {
    if (!adds(e)) return;
    e.event?.preventSigmaDefault?.();
    callbacks().onSelect?.(e.node, { add: true });
  });
  renderer.on("doubleClickStage", (e) => {
    if (adds(e ?? {})) e?.event?.preventSigmaDefault?.();
  });
  renderer.on("clickStage", (e) => {
    if (adds(e ?? {})) return;
    const { onSelectEdge, onClearSelection } = callbacks();
    const edge = onSelectEdge && e?.event ? edgeNear(e.event) : null;
    if (edge !== null) onSelectEdge?.(edge);
    else onClearSelection?.();
  });
}
