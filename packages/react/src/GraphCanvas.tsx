// The canvas: draws a resolved graph with sigma.js over graphology. It sets up the renderer,
// fits the camera once the container has a size, and handles hover, click to select, dragging
// a node, and the fitAll/focusNode view API.
//
// It paints what @cgv/core resolved and nothing else: colour, border, shape, size, opacity,
// line style, label, visibility and position all come from the columns.

import type { ThemeMode } from "@cgv/core";
import { MultiDirectedGraph } from "graphology";
import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties } from "react";
import Sigma from "sigma";
import { drawDiscNodeLabel } from "sigma/rendering";

import { fitState, focusState } from "./camera.js";
import { EdgeStyledArrowProgram } from "./edgeProgram.js";
import { buildGraph, paintGraph, syncGraph, type CanvasGraph, type EdgeAttributes, type NodeAttributes, type ResolvedGraph } from "./graph.js";
import { CHROME } from "./chrome.js";
import { drawNodeHover } from "./hover.js";
import { bindInteractions, bindNodeDrag, type InteractionCallbacks, type NodeDrag } from "./interaction.js";
import type { PositionFrame, PositionStream } from "./positions.js";
import { NodeShapeProgram } from "./shapeProgram.js";

export interface GraphCanvasProps extends InteractionCallbacks {
  /** From `useConceptualGraph`. Null draws nothing yet. */
  graph: ResolvedGraph | null;
  /** The selected node's id; drawn highlighted. */
  selected?: string | null;
  /** Shown instead of the canvas when the view has no nodes. */
  emptyMessage?: string;
  className?: string;
  style?: CSSProperties;
  /**
   * For a graph that grows and shrinks in place, such as one from `useGraphArena`: a new
   * answer with other nodes or edges updates the drawing instead of starting a new one, so
   * the camera stays where it is.
   */
  incremental?: boolean;
  /** Positions to follow between answers, such as a layout running in steps. */
  positions?: PositionStream | null;
  /**
   * A node was dragged and let go here. If this returns a promise, the node stays where it was
   * dropped until that settles, whatever positions arrive meanwhile.
   */
  onNodeDrop?: (id: string, at: { x: number; y: number }) => void | Promise<void>;
}

export interface GraphCanvasHandle {
  /** Show the whole graph. */
  fitAll: () => void;
  /** Animate the camera to centre on a node; ignores an id the view does not hold or does not show. */
  focusNode: (id: string) => void;
  /** Where every node is drawn, by id. For checks that a repaint moved nothing. */
  positions: () => Map<string, { x: number; y: number }>;
  /** Where a node is on screen, in pixels from the canvas's top left; null if it is not drawn. */
  nodeViewport: (id: string) => { x: number; y: number } | null;
}

/** Stop waiting for a sized container after 30 tries 100 ms apart. */
const MAX_SIZE_RETRIES = 30;

type Renderer = Sigma<NodeAttributes, EdgeAttributes>;

/** Moves every node a frame knows, except those in `held`. */
function follow(graph: CanvasGraph, frame: PositionFrame, held: ReadonlyMap<string, unknown>): void {
  const row = new Map<string, number>();
  frame.ids.forEach((id, i) => row.set(id, i));
  graph.updateEachNodeAttributes(
    (id, attributes) => {
      const i = row.get(id);
      if (i === undefined || held.has(id)) return attributes;
      attributes.x = frame.x[i]!;
      attributes.y = frame.y[i]!;
      return attributes;
    },
    { attributes: ["x", "y"] },
  );
}

/** Runs `drop` with sigma looking at an empty graph, so it reads the real one once afterwards. */
function dropUnseen(renderer: Renderer, graph: CanvasGraph, drop: () => void): void {
  const blank: CanvasGraph = new MultiDirectedGraph();
  renderer.setGraph(blank);
  blank.clear(); // Has sigma forget the nodes it knew.
  drop();
  renderer.setGraph(graph);
}

function applyTheme(renderer: Renderer, theme: ThemeMode): void {
  renderer.setSetting("labelColor", { color: CHROME[theme].label });
  renderer.setSetting("edgeLabelColor", { color: CHROME[theme].edgeLabel });
  renderer.setSetting("defaultDrawNodeHover", drawNodeHover(theme));
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    graph: resolved,
    selected = null,
    emptyMessage = "Nothing to draw.",
    className,
    style,
    incremental = false,
    positions = null,
    onSelect,
    onClearSelection,
    onHover,
    onNodeDrop,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sigmaRef = useRef<Renderer | null>(null);
  const graphRef = useRef<CanvasGraph | null>(null);
  const paintedRef = useRef<ResolvedGraph | null>(null);
  const dragRef = useRef<NodeDrag | null>(null);
  /** Nodes let go but not yet settled by the host: where each was dropped. */
  const droppedRef = useRef(new Map<string, { x: number; y: number }>());
  const hoveredRef = useRef<string | null>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  /** The nodes under the pointer or just dropped, and where they are to stay. */
  const heldNodes = (graph: CanvasGraph): Map<string, { x: number; y: number }> => {
    const held = new Map(droppedRef.current);
    const dragging = dragRef.current?.holding() ?? null;
    if (dragging !== null && graph.hasNode(dragging)) {
      const { x, y } = graph.getNodeAttributes(dragging);
      held.set(dragging, { x, y });
    }
    return held;
  };
  const callbacksRef = useRef<InteractionCallbacks>({});
  callbacksRef.current = { onSelect, onClearSelection, onHover };
  const dropRef = useRef(onNodeDrop);
  dropRef.current = onNodeDrop;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;

  // One renderer per opened graph. `order` is the session, which changes exactly when the view
  // or the ontology does; a new spec or theme keeps it and only repaints (below). An
  // incremental canvas keeps one renderer for as long as it has nodes to draw.
  const nodeCount = resolved?.order.nodeOrder.length ?? 0;
  const topology = incremental ? "incremental" : (resolved?.order ?? null);
  const rebuild = incremental ? nodeCount > 0 : nodeCount;

  useEffect(() => {
    const container = containerRef.current;
    const current = resolvedRef.current;
    if (!container || !current || nodeCount === 0) return;
    const graph = buildGraph(current);
    // The layout may have moved on since this answer was made.
    const newest = positionsRef.current?.latest();
    if (newest) follow(graph, newest, new Map());
    graphRef.current = graph;
    paintedRef.current = current;
    const renderer: Renderer = new Sigma<NodeAttributes, EdgeAttributes>(graph, container, {
      // A canvas can be hidden while its graph changes. Sigma would otherwise throw.
      allowInvalidContainer: true,
      renderEdgeLabels: true,
      labelFont: "Inter, system-ui, sans-serif",
      labelSize: 13,
      edgeLabelSize: 10,
      defaultNodeType: "shape",
      nodeProgramClasses: { shape: NodeShapeProgram },
      defaultEdgeType: "arrow",
      edgeProgramClasses: { arrow: EdgeStyledArrowProgram },
      stagePadding: 40,
      zIndex: true,
      // The shapes reach a little past a circle of the node's size; keep the label clear of them.
      defaultDrawNodeLabel: (context, data, settings) =>
        drawDiscNodeLabel(context, { ...data, size: data.size * 1.3 }, settings),
      nodeReducer: (node, data) => (node === selectedRef.current ? { ...data, highlighted: true, zIndex: 1 } : data),
    });
    applyTheme(renderer, current.columns.theme);
    sigmaRef.current = renderer;
    let killed = false;
    bindInteractions(renderer, graph, () => callbacksRef.current);
    /** Puts nodes that were held through a layout frame where that frame has them. */
    const catchUp = () => {
      const frame = positionsRef.current?.latest();
      if (killed || !frame) return;
      follow(graph, frame, heldNodes(graph));
      renderer.refresh();
    };
    renderer.on("enterNode", ({ node }) => {
      hoveredRef.current = node;
    });
    renderer.on("leaveNode", () => {
      hoveredRef.current = null;
    });
    dragRef.current = bindNodeDrag(renderer, graph, () => (id, at) => {
      const answer = dropRef.current?.(id, at);
      if (!answer) return;
      droppedRef.current.set(id, at);
      const release = () => {
        // Dropped again since: the later drop holds it.
        if (droppedRef.current.get(id) !== at) return;
        droppedRef.current.delete(id);
        catchUp();
      };
      answer.then(release, release);
    }, (held) => {
      // Sigma scales to the nodes. With one of them under the pointer, near the edge, each move
      // would change the scale and with it where the pointer is.
      renderer.setCustomBBox(held ? renderer.getBBox() : null);
      if (!held) catchUp();
    });

    // Fit once the container has a size: a canvas mounted in a hidden tab has none yet.
    let retries = 0;
    const fit = () => {
      if (killed) return;
      renderer.resize();
      const { width, height } = renderer.getDimensions();
      if (width === 0 || height === 0) {
        if (++retries < MAX_SIZE_RETRIES) setTimeout(fit, 100);
        return;
      }
      renderer.getCamera().setState(fitState());
      renderer.refresh();
    };
    requestAnimationFrame(() => requestAnimationFrame(fit));

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (killed || container.offsetWidth === 0 || container.offsetHeight === 0) return;
            renderer.resize();
            renderer.refresh();
          })
        : null;
    resizeObserver?.observe(container);

    return () => {
      killed = true;
      resizeObserver?.disconnect();
      renderer.kill();
      sigmaRef.current = null;
      graphRef.current = null;
      paintedRef.current = null;
      dragRef.current = null;
      droppedRef.current.clear();
      if (hoveredRef.current !== null) callbacksRef.current.onHover?.(null);
      hoveredRef.current = null;
    };
  }, [topology, rebuild]);

  // A new answer for the same graph: repaint in place. Nothing is rebuilt and nothing is laid out.
  useEffect(() => {
    const renderer = sigmaRef.current;
    const graph = graphRef.current;
    if (!renderer || !graph || !resolved || paintedRef.current === resolved) return;
    const sameGraph = paintedRef.current?.order === resolved.order;
    if (!sameGraph && !incremental) return; // the effect above is about to rebuild
    const themeChanged = paintedRef.current?.columns.theme !== resolved.columns.theme;
    const held = heldNodes(graph);
    let unseen = false;
    if (sameGraph) paintGraph(graph, resolved);
    else {
      syncGraph(graph, resolved, (drop) => {
        unseen = true;
        dropUnseen(renderer, graph, drop);
      });
    }
    paintedRef.current = resolved;
    // Layout frames may have arrived since this answer was made.
    const frame = positionsRef.current?.latest();
    if (frame) follow(graph, frame, held);
    held.forEach((at, id) => {
      if (graph.hasNode(id)) graph.mergeNodeAttributes(id, at);
    });
    // Sigma forgets a hovered node that goes, without saying so.
    const hovered = hoveredRef.current;
    if (hovered !== null && (unseen || !graph.hasNode(hovered))) {
      hoveredRef.current = null;
      if (graph.hasNode(hovered)) graph.setNodeAttribute(hovered, "highlighted", false);
      callbacksRef.current.onHover?.(null);
    }
    if (themeChanged) applyTheme(renderer, resolved.columns.theme);
    renderer.refresh();
  }, [resolved, incremental]);

  // Follow positions between answers. A node being dragged stays under the pointer.
  useEffect(() => {
    if (!positions) return;
    return positions.subscribe((frame) => {
      const renderer = sigmaRef.current;
      const graph = graphRef.current;
      if (!renderer || !graph) return;
      follow(graph, frame, heldNodes(graph));
      renderer.refresh();
    });
  }, [positions]);

  useEffect(() => {
    sigmaRef.current?.refresh();
  }, [selected]);

  useImperativeHandle(ref, () => ({
    fitAll: () => {
      const s = sigmaRef.current;
      if (!s) return;
      s.resize();
      s.getCamera().setState(fitState());
      s.refresh();
    },
    focusNode: (id: string) => {
      const s = sigmaRef.current;
      const g = graphRef.current;
      if (!s || !g) return;
      const target = focusState(g, id);
      if (target) s.getCamera().animate(target, { duration: 300 });
    },
    positions: () => {
      const at = new Map<string, { x: number; y: number }>();
      graphRef.current?.forEachNode((id, a) => at.set(id, { x: a.x, y: a.y }));
      return at;
    },
    nodeViewport: (id: string) => {
      const s = sigmaRef.current;
      const g = graphRef.current;
      if (!s || !g || !g.hasNode(id) || g.getNodeAttribute(id, "hidden")) return null;
      return s.graphToViewport({ x: g.getNodeAttribute(id, "x"), y: g.getNodeAttribute(id, "y") });
    },
  }), []);

  if (resolved && nodeCount === 0) {
    return (
      // Its own key: sigma empties the element it drew in, after React has reused it.
      <div key="empty" className={className} style={style} role="status">
        {emptyMessage}
      </div>
    );
  }
  return <div key="canvas" ref={containerRef} className={className} style={{ width: "100%", height: "100%", ...style }} />;
});
