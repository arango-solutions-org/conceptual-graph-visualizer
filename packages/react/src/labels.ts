// Which labels are drawn, and the drawing. Sigma picks labels by a grid over the nodes and lets
// their text overlap. Here a label is drawn only where no more important label already is, and
// an edge's label only when its node has the focus or when zoomed in far enough to read it.

import type Sigma from "sigma";

import type { Chrome } from "./chrome.js";
import type { EdgeAttributes, NodeAttributes } from "./graph.js";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The node drawn in this box, and its size. It keeps off the labels of smaller nodes and of
   * nodes about its own size. A much larger node's label may cover it.
   */
  node?: { id: string; size: number };
}

export interface LabelCandidate {
  key: string;
  box: Box;
  /** Compared first: 2 for the node in focus, which is always labelled, 1 for its neighbours, 0 for the rest. */
  priority: number;
  /** Compared second: a larger node wins. */
  size: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The candidates to draw: the most important first, each only if it is clear of those before it
 * and of `taken`. Adds the boxes it uses to `taken`.
 */
export function placeLabels<T extends LabelCandidate>(candidates: readonly T[], taken: Box[]): T[] {
  const ranked = [...candidates].sort(
    (a, b) => b.priority - a.priority || b.size - a.size || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  return ranked.filter(({ key, box, size, priority }) => {
    const blocks = ({ node }: Box) => !node || (node.id !== key && node.size > size * 0.6);
    if (priority < 2 && taken.some((other) => overlaps(box, other) && blocks(other))) return false;
    taken.push(box);
    return true;
  });
}

const LONGEST = 32;
export const shorten = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text);

const FONT = 'Inter, "Inter Variable", system-ui, sans-serif';
const NODE_SIZE = 13;
const EDGE_SIZE = 13;
/** Zoomed in at least this far, edge labels are drawn without a focus. */
const EDGE_LABEL_RATIO = 0.4;
/** A node with more labelled edges than this gets them only when zoomed in; "Held at" forty times says nothing. */
const EDGE_LABEL_LIMIT = 12;
/** The shapes reach a little past a circle of the node's size. */
const REACH = 1.3;

function drawText(context: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, chrome: Chrome): void {
  context.lineJoin = "round";
  context.lineWidth = 4;
  context.strokeStyle = chrome.background;
  context.strokeText(text, x, y);
  context.fillStyle = color;
  context.fillText(text, x, y);
}

interface NodeLabel extends LabelCandidate {
  text: string;
}

interface EdgeLabel extends LabelCandidate {
  text: string;
  x: number;
  y: number;
  angle: number;
}

/** Nodes on screen that are large enough to be worth keeping labels off. */
function nodeBoxes(sigma: Sigma<NodeAttributes, EdgeAttributes>): Box[] {
  const { width, height } = sigma.getDimensions();
  const boxes: Box[] = [];
  sigma.getGraph().forEachNode((id, a) => {
    const half = sigma.scaleSize(a.size);
    if (a.hidden || half < 3) return;
    const { x, y } = sigma.graphToViewport(a);
    if (x < -half || y < -half || x > width + half || y > height + half) return;
    boxes.push({ x: x - half, y: y - half, width: 2 * half, height: 2 * half, node: { id, size: half } });
  });
  return boxes;
}

export interface LabelLayer {
  /** For sigma's `defaultDrawNodeLabel`: notes a label sigma would draw. */
  collect: (context: CanvasRenderingContext2D, data: { key?: string; label: string | null; x: number; y: number; size: number; ringColor?: string }) => void;
  /** Bind to sigma's `afterRender`: draws what fits. */
  draw: () => void;
}

/**
 * `focus` is the node whose edges are labelled, if any. `priority` ranks a node's label.
 */
export function createLabelLayer(
  renderer: () => Sigma<NodeAttributes, EdgeAttributes> | null,
  state: () => { chrome: Chrome; focus: string | null; hovered: boolean; priority: (node: string) => number },
): LabelLayer {
  let waiting: NodeLabel[] = [];
  let nodeContext: CanvasRenderingContext2D | null = null;

  const edgeLabels = (sigma: Sigma<NodeAttributes, EdgeAttributes>, context: CanvasRenderingContext2D): EdgeLabel[] => {
    const { focus, hovered } = state();
    const graph = sigma.getGraph();
    const { width, height } = sigma.getDimensions();
    const found: EdgeLabel[] = [];
    const consider = (key: string, label: string | null, source: string, target: string, hidden: boolean) => {
      if (!label || hidden || source === target) return;
      const [s, t] = [graph.getNodeAttributes(source), graph.getNodeAttributes(target)];
      if (s.hidden || t.hidden) return;
      const [from, to] = [sigma.graphToViewport(s), sigma.graphToViewport(t)];
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const [near, far] = [sigma.scaleSize(s.size) * REACH, sigma.scaleSize(t.size) * REACH];
      const text = shorten(label);
      const textWidth = context.measureText(text).width;
      if (length - near - far < textWidth + 16) return;
      // The middle of the part of the line that shows between the two nodes.
      const at = (near + (length - far)) / 2 / length;
      const x = from.x + (to.x - from.x) * at;
      const y = from.y + (to.y - from.y) * at;
      if (x < 0 || y < 0 || x > width || y > height) return;
      let angle = Math.atan2(to.y - from.y, to.x - from.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle < -Math.PI / 2) angle += Math.PI;
      const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
      const boxWidth = textWidth * cos + EDGE_SIZE * sin;
      const boxHeight = textWidth * sin + EDGE_SIZE * cos;
      found.push({
        key, text, x, y, angle, size: length,
        priority: source === focus || target === focus ? 1 : 0,
        box: { x: x - boxWidth / 2, y: y - boxHeight / 2, width: boxWidth, height: boxHeight },
      });
    };
    if (focus !== null && graph.hasNode(focus)) {
      graph.forEachEdge(focus, (key, a, source, target) => consider(key, a.label, source, target, a.hidden));
    }
    if (found.length > EDGE_LABEL_LIMIT && sigma.getCamera().ratio > EDGE_LABEL_RATIO) found.length = 0;
    // With the pointer on a node the other edges are faded, so they get no label.
    if (!hovered && sigma.getCamera().ratio <= EDGE_LABEL_RATIO) {
      graph.forEachEdge((key, a, source, target) => {
        if (source !== focus && target !== focus) consider(key, a.label, source, target, a.hidden);
      });
    }
    return found;
  };

  return {
    collect(context, data) {
      if (!data.label || data.key === undefined) return;
      nodeContext = context;
      context.font = `500 ${NODE_SIZE}px ${FONT}`;
      const text = shorten(data.label);
      // The ring around the selected node takes some room.
      const x = data.x + data.size * (data.ringColor ? 1.6 : REACH) + 4;
      waiting.push({
        key: data.key, text, size: data.size, priority: state().priority(data.key),
        box: { x, y: data.y - NODE_SIZE / 2 - 1, width: context.measureText(text).width, height: NODE_SIZE + 2 },
      });
    },
    draw() {
      const sigma = renderer();
      const { chrome } = state();
      const taken = sigma && waiting.length > 0 ? nodeBoxes(sigma) : [];
      if (nodeContext) {
        nodeContext.font = `500 ${NODE_SIZE}px ${FONT}`;
        nodeContext.textBaseline = "middle";
        nodeContext.textAlign = "left";
        for (const { text, box } of placeLabels(waiting, taken)) {
          drawText(nodeContext, text, box.x, box.y + box.height / 2, chrome.label, chrome);
        }
      }
      waiting = [];
      const context = sigma?.getCanvases()["edgeLabels"]?.getContext("2d");
      if (!sigma || !context) return;
      context.font = `400 ${EDGE_SIZE}px ${FONT}`;
      context.textBaseline = "middle";
      context.textAlign = "center";
      for (const { text, x, y, angle } of placeLabels(edgeLabels(sigma, context), taken)) {
        context.save();
        context.translate(x, y);
        context.rotate(angle);
        drawText(context, text, 0, 0, chrome.edgeLabel, chrome);
        context.restore();
      }
    },
  };
}

