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

/** Enough of Sigma to drag a node without also panning the camera. */
export interface NodeDragSource {
  on(event: "downNode", handler: (e: { node: string }) => void): unknown;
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
}

/**
 * Drag a node by its id. Moving the pointer keeps the camera still. `onDrop` hears where a
 * node that actually moved was let go.
 */
export function bindNodeDrag(
  renderer: NodeDragSource,
  graph: CanvasGraph,
  onDrop: () => ((id: string, at: { x: number; y: number }) => void) | undefined = () => undefined,
): NodeDrag {
  let dragged: string | null = null;
  let moved = false;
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
  renderer.on("downNode", ({ node }) => {
    if (!graph.hasNode(node)) return;
    dragged = node;
    moved = false;
    cursor("grabbing");
  });
  renderer.on("moveBody", ({ event }) => {
    if (!dragged) return;
    // Stop the camera pan that a drag on the stage would otherwise start.
    event.preventSigmaDefault();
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
    if (moved && graph.hasNode(id)) {
      onDrop()?.(id, { x: graph.getNodeAttribute(id, "x"), y: graph.getNodeAttribute(id, "y") });
    }
  };
  renderer.on("upNode", stop);
  renderer.on("upStage", stop);
  return { dragging: () => dragged };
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
