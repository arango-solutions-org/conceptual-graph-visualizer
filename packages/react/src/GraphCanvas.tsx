// The canvas: draws a resolved graph with sigma.js over graphology. It sets up the renderer,
// fits the camera once the container has a size, and handles hover, click to select, dragging
// a node, and the fitAll/focusNode view API.
//
// It paints what @cgv/core resolved: colour, border, shape, size, opacity, line style, label,
// visibility and position all come from the columns. What it adds is the state of the view:
// what the pointer is on, what is selected, what is pinned, and which labels have room.

import type { OntologyModel, RefusalInfo, ThemeMode } from "@cgv/core";
import { MultiDirectedGraph } from "graphology";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, type CSSProperties } from "react";
import Sigma from "sigma";

import { fitState, focusState } from "./camera.js";
import { EdgeStyledArrowProgram } from "./edgeProgram.js";
import { buildGraph, paintGraph, syncGraph, type CanvasGraph, type EdgeAttributes, type NodeAttributes, type ResolvedGraph } from "./graph.js";
import { CHROME } from "./chrome.js";
import { fadeColor } from "./color.js";
import { FADED_EDGE, FADED_NODE, focusOn, type Focus } from "./focus.js";
import { edgeAt } from "./edgeAt.js";
import { GraphEmpty } from "./GraphEmpty.js";
import { drawNodeHover, hoverTag } from "./hover.js";
import { bindBoxSelect, bindContextMenu, bindInteractions, bindNodeDrag, type ContextRequest, type InteractionCallbacks, type NodeDrag } from "./interaction.js";
import { createLabelLayer } from "./labels.js";
import type { PositionFrame, PositionStream } from "./positions.js";
import { NodeShapeProgram } from "./shapeProgram.js";
import { approach, atLeast, extentOf, reducedMotion, type ViewBox } from "./viewBox.js";

export interface GraphCanvasProps extends InteractionCallbacks {
  /** From `useConceptualGraph`. Null draws nothing yet. */
  graph: ResolvedGraph | null;
  /** Gives the properties that are shown on hover their labels; without it their IRIs are shown. */
  ontology?: OntologyModel | null;
  /** The selected node's id, or the ids of several; drawn with a ring. */
  selected?: string | ReadonlySet<string> | null;
  /**
   * Shift and a drag on the empty canvas drew a box around these nodes: add them to the
   * selection. Escape gives up the box. Without this, such a drag pans.
   */
  onSelectBox?: (ids: string[]) => void;
  /** The selected edge's id, or the ids of several; drawn thicker and in the selection's colour. */
  selectedEdge?: string | ReadonlySet<string> | null;
  /** Nodes held in place, such as `useGraphArena`'s `pinned`; drawn with a dot in the middle. */
  pinned?: ReadonlySet<string>;
  /**
   * What a node's size is measured in. `"screen"`, the default, is pixels, whatever the size of
   * the graph. `"graph"` is the units of the layout, so a large graph is drawn with small nodes
   * and nodes that a layout kept apart stay apart on screen.
   */
  nodeScale?: "screen" | "graph";
  /**
   * Shown instead of the canvas when the view has no nodes. If its `meta` says that it was refused
   * or is incomplete, that is shown instead, unless this is "".
   */
  emptyMessage?: string;
  /** `useGraphArena`'s `refused`: a refusal that `meta` does not carry, for a canvas with no nodes. */
  refused?: RefusalInfo | null;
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
  /**
   * A right-click, or a long press on a touch screen, on a node, an edge, or neither: open a
   * `GraphContextMenu` there. Without this, the browser's own menu opens.
   */
  onContextMenu?: (request: ContextRequest) => void;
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

/** At most this many pixels to a layout unit, so a graph of three nodes is not blown up to fill the canvas. */
const LARGEST_SCALE = 2;
/** How much of the way the view box goes toward the graph on each frame. */
const EASE = 0.14;
/** The room around the graph, in pixels, for the labels and loops at its rim. In a small canvas it is less: without any left for the graph, sigma would draw it upside down. */
const paddingFor = (width: number, height: number): number => Math.min(56, Math.min(width, height) / 4);
/** The selected edge is at least this many pixels wide, however far out the zoom. */
const SELECTED_EDGE = 3;
/** How far its width may be off, as a part of it, before it is worked out again. */
const SCALE_SLACK = 0.1;
const NO_PINS: ReadonlySet<string> = new Set();

/** With more nodes selected than this, their labels wait for room like any other: placing each takes
 *  time, and few would fit. */
const NAMED_SELECTION = 50;

interface Chosen {
  ids: ReadonlySet<string>;
  /** The selected node with its neighbours, if there is just one. */
  focus: Focus | null;
}

function chosenIn(graph: CanvasGraph, selected: string | ReadonlySet<string> | null): Chosen {
  const ids: ReadonlySet<string> = selected === null ? new Set() : typeof selected === "string" ? new Set([selected]) : selected;
  return { ids, focus: ids.size === 1 ? focusOn(graph, [...ids][0]!) : null };
}

/** The box the fitted camera should show, for a canvas of this size. */
function targetBox(renderer: Renderer, graph: CanvasGraph, nodeScale: "screen" | "graph"): ViewBox | null {
  const extent = extentOf(graph);
  if (!extent || nodeScale === "screen") return extent;
  const { width, height } = renderer.getDimensions();
  return atLeast(extent, width / LARGEST_SCALE, height / LARGEST_SCALE);
}

const isFitted = ({ x, y, ratio, angle }: { x: number; y: number; ratio: number; angle: number }): boolean =>
  x === 0.5 && y === 0.5 && ratio === 1 && angle === 0;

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

function applyTheme(renderer: Renderer, theme: ThemeMode, nameOf: (property: string) => string): void {
  // In one call: sigma indexes the whole graph again for each.
  renderer.setSettings({ labelColor: { color: CHROME[theme].label }, defaultDrawNodeHover: drawNodeHover(theme, nameOf) });
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  {
    graph: resolved,
    ontology = null,
    selected = null,
    pinned = NO_PINS,
    nodeScale = "screen",
    emptyMessage = "Nothing to draw.",
    refused = null,
    selectedEdge = null,
    className,
    style,
    incremental = false,
    positions = null,
    onSelect,
    onClearSelection,
    onHover,
    onSelectEdge,
    onSelectBox,
    onNodeDrop,
    onContextMenu,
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
  const labels = useMemo(() => new Map(ontology?.properties.map(({ iri, label }) => [iri, label])), [ontology]);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const nameOf = useCallback((property: string) => labelsRef.current.get(property) || property, []);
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
  callbacksRef.current = { onSelect, onClearSelection, onHover, onSelectEdge };
  const dropRef = useRef(onNodeDrop);
  dropRef.current = onNodeDrop;
  const contextRef = useRef(onContextMenu);
  contextRef.current = onContextMenu;
  const boxRef = useRef(onSelectBox);
  boxRef.current = onSelectBox;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const selectedEdges = useMemo<ReadonlySet<string>>(() => (typeof selectedEdge === "string" ? new Set([selectedEdge]) : selectedEdge ?? new Set()), [selectedEdge]);
  const selectedEdgesRef = useRef(selectedEdges);
  selectedEdgesRef.current = selectedEdges;
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  /** What the pointer is on, with its neighbours. */
  const hoverRef = useRef<Focus | null>(null);
  const chosenRef = useRef<Chosen>({ ids: new Set(), focus: null });
  /** Draws on the next frame and moves the view box a step; keeps going until it arrives. */
  const drawRef = useRef<() => void>(() => {});
  /** Starts moving the view box, if the graph has outgrown it or shrunk. */
  const easeRef = useRef<() => void>(() => {});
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
    hoverRef.current = null;
    chosenRef.current = chosenIn(graph, selectedRef.current);
    const chrome = () => CHROME[paintedRef.current?.columns.theme ?? current.columns.theme];
    const labels = createLabelLayer(() => sigmaRef.current, () => ({
      chrome: chrome(),
      focus: hoverRef.current?.node ?? chosenRef.current.focus?.node ?? null,
      hovered: hoverRef.current !== null,
      priority: (id) => {
        const focus = hoverRef.current ?? chosenRef.current.focus;
        return id === focus?.node ? 2 : focus?.near.has(id) || chosenRef.current.ids.has(id) ? 1 : 0;
      },
      tag: () => {
        const [node, context] = [hoverRef.current?.node, renderer.getCanvases()["hovers"]?.getContext("2d")];
        if (node === undefined || !context || !graph.hasNode(node)) return null;
        const a = graph.getNodeAttributes(node);
        if (a.hidden) return null;
        return hoverTag(context, { ...a, ...renderer.graphToViewport(a), size: renderer.scaleSize(a.size) }, renderer.getSettings(), nameOf)?.box ?? null;
      },
    }));
    /** The scale that the selected edge's width was last worked out for. */
    let edgeScale = 0;
    const renderer: Renderer = new Sigma<NodeAttributes, EdgeAttributes>(graph, container, {
      // A canvas can be hidden while its graph changes. Sigma would otherwise throw.
      allowInvalidContainer: true,
      // Edge labels are drawn by the label layer, which has its own rule for which.
      renderEdgeLabels: false,
      labelFont: 'Inter, "Inter Variable", system-ui, sans-serif',
      labelSize: 13,
      labelWeight: "500",
      // Sigma offers the largest nodes of each cell; the label layer drops those without room.
      labelGridCellSize: 60,
      labelRenderedSizeThreshold: 5,
      itemSizesReference: nodeScale === "graph" ? "positions" : "screen",
      // Sigma's own rule shrinks nodes by the root of the zoom, slower than the space between them.
      ...(nodeScale === "graph" ? { zoomToSizeRatioFunction: (ratio: number) => ratio } : {}),
      defaultNodeType: "shape",
      nodeProgramClasses: { shape: NodeShapeProgram },
      defaultEdgeType: "arrow",
      edgeProgramClasses: { arrow: EdgeStyledArrowProgram },
      stagePadding: paddingFor(container.clientWidth, container.clientHeight),
      // Sigma's own is thick enough to hide a dense part of the graph behind its lines.
      minEdgeThickness: 1,
      zIndex: true,
      // Shapes, icons and labels stay upright, so a turned graph would only pull the lines off them.
      enableCameraRotation: false,
      defaultDrawNodeLabel: (context, data) => labels.collect(context, data),
      nodeReducer: (node, data) => {
        const [hover, chosen] = [hoverRef.current, chosenRef.current];
        const out = { ...data } as typeof data & { zIndex?: number; forceLabel?: boolean };
        if (chosen.ids.has(node)) out.ringColor = chrome().selected;
        if (pinnedRef.current.has(node)) out.pinColor = chrome().background;
        const focus = hover ?? chosen.focus;
        if (focus?.near.has(node)) {
          out.forceLabel = true;
          out.zIndex = node === focus.node ? 2 : 1;
        } else if (hover && !chosen.ids.has(node)) {
          out.color = fadeColor(data.color, FADED_NODE);
          out.borderColor = fadeColor(data.borderColor, FADED_NODE);
          out.label = null;
        } else if (chosen.ids.has(node)) {
          out.forceLabel = chosen.ids.size <= NAMED_SELECTION;
          out.zIndex = 1;
        }
        return out;
      },
      edgeReducer: (edge, data) => {
        if (selectedEdgesRef.current.has(edge)) {
          edgeScale = sigmaRef.current?.scaleSize(1) || 1;
          return { ...data, color: chrome().selected, size: Math.max(data.size, SELECTED_EDGE / edgeScale), zIndex: 2 };
        }
        const focus = hoverRef.current ?? chosenRef.current.focus;
        if (!focus || !graph.hasEdge(edge)) return data;
        const touches = graph.source(edge) === focus.node || graph.target(edge) === focus.node;
        if (touches) return { ...data, zIndex: 1 };
        return hoverRef.current ? { ...data, color: fadeColor(data.color, FADED_EDGE) } : data;
      },
    });
    renderer.on("afterRender", labels.draw);
    // Its width is in pixels, so it has to be worked out again when the scale has changed.
    renderer.on("afterRender", () => {
      const edges = [...selectedEdgesRef.current].filter((edge) => graph.hasEdge(edge));
      // While many nodes are dropped, sigma looks at an empty graph (see dropUnseen).
      if (edges.length === 0 || renderer.getGraph() !== graph) return;
      // Not for every small step of a view that is easing: each costs another drawing.
      if (Math.abs(renderer.scaleSize(1) / edgeScale - 1) < SCALE_SLACK) return;
      renderer.refresh({ partialGraph: { edges }, skipIndexation: true, schedule: true });
    });
    applyTheme(renderer, current.columns.theme, nameOf);
    sigmaRef.current = renderer;
    // Registered before the interactions, which redraw: the focus has to be set by then.
    renderer.on("enterNode", ({ node }) => {
      if (!dragRef.current?.dragging() && !box.drawing()) hoverRef.current = focusOn(graph, node);
    });
    renderer.on("leaveNode", () => {
      if (!dragRef.current?.dragging()) hoverRef.current = null;
    });
    let killed = false;
    bindInteractions(renderer, graph, () => {
      const { onHover, onSelect, onClearSelection, onSelectEdge } = callbacksRef.current;
      const hearing: InteractionCallbacks = { ...(onHover ? { onHover } : {}) };
      // Letting go after a menu or a box is not a click.
      if (menu.asked() || box.drew()) return hearing;
      return {
        ...hearing,
        ...(onClearSelection ? { onClearSelection } : {}),
        ...(onSelectEdge ? { onSelectEdge } : {}),
        onSelect: (id, how) => {
          // Nor does moving one of several selected nodes choose it alone.
          if (dragRef.current?.moved() && (how.add || chosenRef.current.ids.size > 1)) return;
          onSelect?.(id, how);
        },
      };
    }, (point) => edgeAt(graph, point, (at) => renderer.graphToViewport(at), (size) => renderer.scaleSize(size)));
    // The box is placed from the canvas's corner. Only if nothing else positions the canvas: a value
    // set here wins over the host's class.
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    let outline: HTMLElement | null = null;
    const box = bindBoxSelect(renderer, graph, () => boxRef.current, (rect) => {
      if (!rect) {
        outline?.remove();
        outline = null;
        return;
      }
      if (!outline) {
        outline = document.createElement("div");
        const color = chrome().selected;
        Object.assign(outline.style, { position: "absolute", pointerEvents: "none", boxSizing: "border-box", border: `1px solid ${color}`, background: `color-mix(in srgb, ${color} 10%, transparent)` });
        container.append(outline);
      }
      for (const side of ["left", "top", "width", "height"] as const) outline.style[side] = `${rect[side]}px`;
    });
    // Nor are two boxes in quick succession a double click, which would zoom.
    const keepZoom = ({ preventSigmaDefault }: { preventSigmaDefault: () => void }) => {
      if (box.drew()) preventSigmaDefault();
    };
    renderer.on("doubleClickStage", keepZoom);
    renderer.on("doubleClickNode", keepZoom);
    // Escape gives up the box and goes no further: the host may clear the selection with it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !box.drawing()) return;
      event.stopPropagation();
      box.cancel();
    };
    window.addEventListener("keydown", onKey, true);
    /** Puts nodes that were held through a layout frame where that frame has them. */
    const catchUp = () => {
      const frame = positionsRef.current?.latest();
      if (killed || !frame) return;
      follow(graph, frame, heldNodes(graph));
      drawRef.current();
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
      // The view box stays as it is while a node is held: see nextBox.
      if (!held) catchUp();
    });

    const menu = bindContextMenu(renderer, graph, () => {
      const tell = contextRef.current;
      return tell && ((request) => {
        dragRef.current?.cancel();
        box.cancel();
        tell(request);
      });
    });

    // Fit once the container has a size: a canvas mounted in a hidden tab has none yet.
    let retries = 0;
    let frame = 0;
    /** Where the view box goes next, or null if it should stay. */
    const nextBox = (): { box: ViewBox; arrived: boolean } | null => {
      // Someone who has moved the camera, or is holding a node or drawing a box, is looking at
      // something.
      if (!isFitted(renderer.getCamera().getState()) || dragRef.current?.dragging() || box.drawing()) return null;
      const now = renderer.getCustomBBox() as ViewBox | null;
      const target = targetBox(renderer, graph, nodeScale);
      if (!target) return null;
      const next = now ? approach(now, target, reducedMotion() ? 1 : EASE) : target;
      return { box: next, arrived: next === target };
    };
    const tick = () => {
      frame = 0;
      if (killed) return;
      const step = nextBox();
      if (step) renderer.setCustomBBox(step.box);
      renderer.refresh();
      if (step && !step.arrived) drawRef.current();
    };
    drawRef.current = () => {
      if (!killed && frame === 0) frame = requestAnimationFrame(tick);
    };
    easeRef.current = () => {
      const box = renderer.getCustomBBox() as ViewBox | null;
      const step = nextBox();
      const still = box && step && [0, 1].every((i) => box.x[i] === step.box.x[i] && box.y[i] === step.box.y[i]);
      if (step && !still) drawRef.current();
    };
    // Hovering and the view box wait while a node is pressed. Registered after the drag, which
    // has let go of the node by now.
    const released = () => {
      const hovered = hoveredRef.current;
      if ((hoverRef.current?.node ?? null) !== hovered) {
        hoverRef.current = focusOn(graph, hovered);
        drawRef.current();
      }
      easeRef.current();
    };
    // When the pointer leaves the canvas from a node, sigma says so but goes on treating the node
    // as hovered: its tag stays, and coming back to it is not reported.
    renderer.on("leaveStage", () => {
      (renderer as unknown as { hoveredNode: string | null }).hoveredNode = null;
    });
    // Nor does it say that a hover is over when a finger is lifted. This runs after "upNode".
    renderer.getTouchCaptor().on("touchup", () => {
      const node = hoveredRef.current;
      if (node === null) return;
      (renderer as unknown as { hoveredNode: string | null }).hoveredNode = null;
      hoveredRef.current = null;
      hoverRef.current = null;
      if (graph.hasNode(node)) graph.setNodeAttribute(node, "highlighted", false);
      renderer.refresh();
      callbacksRef.current.onHover?.(null);
    });
    renderer.on("upNode", released);
    renderer.on("upStage", released);
    renderer.setCustomBBox(targetBox(renderer, graph, nodeScale));
    const fit = () => {
      if (killed) return;
      renderer.resize();
      renderer.setSetting("stagePadding", paddingFor(container.clientWidth, container.clientHeight));
      const { width, height } = renderer.getDimensions();
      if (width === 0 || height === 0) {
        if (++retries < MAX_SIZE_RETRIES) setTimeout(fit, 100);
        return;
      }
      renderer.setCustomBBox(targetBox(renderer, graph, nodeScale));
      renderer.getCamera().setState(fitState());
      renderer.refresh();
    };
    requestAnimationFrame(() => requestAnimationFrame(fit));

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (killed || container.offsetWidth === 0 || container.offsetHeight === 0) return;
            // Resizing clears the canvas, so draw now and not on the next frame.
            renderer.resize();
            renderer.setSetting("stagePadding", paddingFor(container.clientWidth, container.clientHeight));
            renderer.refresh();
            easeRef.current();
          })
        : null;
    resizeObserver?.observe(container);

    return () => {
      killed = true;
      menu.stop();
      outline?.remove();
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(frame);
      drawRef.current = () => {};
      easeRef.current = () => {};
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
  }, [topology, rebuild, nodeScale]);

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
      hoverRef.current = null;
      if (graph.hasNode(hovered)) graph.setNodeAttribute(hovered, "highlighted", false);
      callbacksRef.current.onHover?.(null);
    }
    if (themeChanged) applyTheme(renderer, resolved.columns.theme, nameOf);
    // The neighbours may have changed, and the node itself may be gone.
    hoverRef.current = focusOn(graph, hoverRef.current?.node ?? null);
    chosenRef.current = chosenIn(graph, selectedRef.current);
    // Now, not on the next frame: a changed setting empties sigma's index until it renders, and
    // another repaint before then would throw.
    renderer.refresh();
    easeRef.current();
  }, [resolved, incremental]);

  // Follow positions between answers. A node being dragged stays under the pointer.
  useEffect(() => {
    if (!positions) return;
    return positions.subscribe((frame) => {
      const renderer = sigmaRef.current;
      const graph = graphRef.current;
      if (!renderer || !graph) return;
      follow(graph, frame, heldNodes(graph));
      drawRef.current();
    });
  }, [positions]);

  useEffect(() => {
    if (graphRef.current) chosenRef.current = chosenIn(graphRef.current, selected);
    sigmaRef.current?.refresh();
  }, [selected, selectedEdges, pinned]);

  useImperativeHandle(ref, () => ({
    fitAll: () => {
      const s = sigmaRef.current;
      const g = graphRef.current;
      if (!s || !g) return;
      s.resize();
      s.setCustomBBox(targetBox(s, g, nodeScale));
      s.getCamera().setState(fitState());
      s.refresh();
    },
    focusNode: (id: string) => {
      const s = sigmaRef.current;
      const g = graphRef.current;
      if (!s || !g) return;
      const target = focusState(g, id, (s.getCustomBBox() as ViewBox | null) ?? undefined);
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
  }), [nodeScale]);

  if (resolved && nodeCount === 0) {
    // Its own key: sigma empties the element it drew in, after React has reused it.
    return <GraphEmpty key="empty" meta={resolved.view.meta} refused={refused} message={emptyMessage} className={className} style={style} />;
  }
  return <div key="canvas" ref={containerRef} className={className} style={{ width: "100%", height: "100%", ...style }} />;
});
