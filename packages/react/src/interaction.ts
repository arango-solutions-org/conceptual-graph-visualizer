// Hover and selection, wired to anything that emits Sigma's node events. Kept apart from the
// component so the wiring can be tested with a stand-in renderer, without WebGL.

import type { CanvasGraph } from "./graph.js";

type NodeEvent = { node: string };

export interface NodeEventSource {
  on(event: "enterNode" | "leaveNode" | "clickNode", handler: (e: NodeEvent) => void): unknown;
  on(event: "clickStage", handler: () => void): unknown;
  refresh(): void;
}

export interface InteractionCallbacks {
  /** A node was clicked: its id as the view gave it. */
  onSelect?: (id: string) => void;
  /** The empty stage was clicked. */
  onClearSelection?: () => void;
  onHover?: (id: string | null) => void;
}

export interface PointerPoint {
  x: number;
  y: number;
  preventSigmaDefault(): void;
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
  return { dragging: () => dragged, holding: () => (moved ? dragged : null) };
}

export function bindInteractions(
  renderer: NodeEventSource,
  graph: CanvasGraph,
  callbacks: () => InteractionCallbacks,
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
  renderer.on("clickNode", ({ node }) => {
    callbacks().onSelect?.(node);
  });
  renderer.on("clickStage", () => {
    callbacks().onClearSelection?.();
  });
}
