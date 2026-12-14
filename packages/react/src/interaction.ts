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
