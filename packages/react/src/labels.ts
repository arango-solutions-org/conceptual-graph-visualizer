// Which labels are drawn, and the drawing. Sigma picks labels by a grid over the nodes and lets
// their text overlap. Here a label is drawn only where no more important label already is: a
// node's below it, or else beside or above it, and rather where no line crosses it. With few edges
// all have their label. With more, an edge's is drawn only when its node has the focus or when
// zoomed in far enough to read it.

import type Sigma from "sigma";

import type { Chrome } from "./chrome.js";
import type { CanvasGraph, EdgeAttributes, NodeAttributes } from "./graph.js";
import { drawLoops, loopsOf, type DrawnLoop } from "./loops.js";
import { HEAD, reachOf } from "./shapes.js";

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
  /** Where else the label may go if `box` is not clear, best first. */
  others?: readonly Box[];
  /** Compared first: 2 for the node in focus, which is always labelled, 1 for its neighbours, 0 for the rest. */
  priority: number;
  /** Compared second: a larger node wins. */
  size: number;
  /** It covers no node, however small. Otherwise it only keeps off those about its own size. */
  offNodes?: boolean;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The side of a cell of `BoxIndex`, in pixels: about as wide as a short label. */
const CELL = 64;
/** A box over more cells than this is compared with every other instead. */
const MOST_CELLS = 64;

/** Finds which boxes overlap a box without looking at those far from it. */
class BoxIndex {
  private readonly all: Box[] = [];
  private readonly large: Box[] = [];
  private readonly cells = new Map<string, Box[]>();

  add(box: Box): void {
    this.all.push(box);
    const keys = cellsOf(box);
    if (!keys) this.large.push(box);
    else {
      for (const key of keys) {
        const cell = this.cells.get(key);
        if (cell) cell.push(box);
        else this.cells.set(key, [box]);
      }
    }
  }

  /** Whether a box that overlaps this one passes `test`. */
  some(box: Box, test: (other: Box) => boolean): boolean {
    const hit = (other: Box) => overlaps(box, other) && test(other);
    const keys = cellsOf(box);
    if (!keys) return this.all.some(hit);
    return this.large.some(hit) || keys.some((key) => this.cells.get(key)?.some(hit));
  }
}

/** The cells a box touches, or null if they are too many, or too far off to be counted. */
function cellsOf({ x, y, width, height }: Box): string[] | null {
  const [left, right] = [Math.floor(x / CELL), Math.floor((x + width) / CELL)];
  const [top, bottom] = [Math.floor(y / CELL), Math.floor((y + height) / CELL)];
  if (![left, right, top, bottom].every(Number.isSafeInteger)) return null;
  if ((right - left + 1) * (bottom - top + 1) > MOST_CELLS) return null;
  const keys: string[] = [];
  for (let i = left; i <= right; i++) for (let j = top; j <= bottom; j++) keys.push(`${i},${j}`);
  return keys;
}

/** A line between two places, and the edge that it is. */
export type Segment = readonly [x1: number, y1: number, x2: number, y2: number, edge?: string];

/** Labels keep this far off the lines of other edges, in pixels, if they can. */
const OFF_LINES = 10;
const wider = ({ x, y, width, height }: Box, by: number): Box => ({ x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by });

/** Whether a line passes through a box. */
export function crosses([x1, y1, x2, y2]: Segment, { x, y, width, height }: Box): boolean {
  let [from, to] = [0, 1];
  for (const [start, way, low, high] of [[x1, x2 - x1, x, x + width], [y1, y2 - y1, y, y + height]] as const) {
    if (way === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const [one, other] = [(low - start) / way, (high - start) / way];
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }
  return from < to;
}

/**
 * The candidates to draw: the most important first, each in the first of its boxes that is clear
 * of those before it and of `taken`, and only if one is. Of the clear ones it is rather one that covers no small
 * node and that none of `lines` crosses but its own. `box` of a candidate returned is the box it got. Adds the boxes it uses to `taken`.
 */
export function placeLabels<T extends LabelCandidate>(candidates: readonly T[], taken: Box[], lines: readonly Segment[] = []): T[] {
  const ranked = [...candidates].sort(
    (a, b) => b.priority - a.priority || b.size - a.size || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  const index = new BoxIndex();
  for (const box of taken) index.add(box);
  return ranked.flatMap((candidate) => {
    const { key, box: first, others = [], size, priority, offNodes = false } = candidate;
    const blocks = ({ node }: Box) => !node || (node.id !== key && (offNodes || node.size > size * 0.6));
    const clear = [first, ...others].filter((at) => !index.some(at, blocks));
    const open = clear.filter((at) => !index.some(at, ({ node }) => node !== undefined && node.id !== key));
    const uncrossed = (off: number) => open.find((at) => !lines.some((line) => line[4] !== key && crosses(line, wider(at, off))));
    const box = (lines.length > 0 ? uncrossed(OFF_LINES) ?? uncrossed(0) : null) ?? open[0] ?? clear[0] ?? (priority < 2 ? null : first);
    if (!box) return [];
    taken.push(box);
    index.add(box);
    return [box === first ? candidate : { ...candidate, box }];
  });
}

const LONGEST = 32;
export const shorten = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text);

const FONT = 'Inter, "Inter Variable", system-ui, sans-serif';
const NODE_SIZE = 13;
const EDGE_SIZE = 13;
/** Zoomed in at least this far, edge labels are drawn without a focus. */
const EDGE_LABEL_RATIO = 0.4;
/** With at most this many labels for edges, all are drawn. */
const FEW_EDGES = 40;
/** This much of a line shows on both sides of a label across it, in pixels, and its heads. */
const LEFT_OPEN = 12;
/** With more edges than this, labels do not look out for them: each label is compared with each edge. */
const MOST_LINES = 300;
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

/** Room around the text of a stamp for its outline, in pixels. */
const STAMP_PAD = 4;
const STAMP_HEIGHT = 2 * EDGE_SIZE;
/** Stamps have this many times the resolution of the screen, or turning them would blur the text. */
const STAMP_DETAIL = 2;
/** At most this many stamps are kept. Labels past that are drawn as text. */
const MOST_STAMPS = 100;

interface Stamps {
  /** Call before the labels of a frame: makes room, if there is none, by dropping what the last frame did not use. */
  startFrame: () => void;
  /** Draws a label around the origin. */
  draw: (context: CanvasRenderingContext2D, text: string, textWidth: number, scale: number, chrome: Chrome) => void;
}

/**
 * Draws edge labels as pictures of themselves. Outlining text is slow, and zoomed in on a large
 * graph many edges carry the same few labels.
 */
function createStamps(): Stamps {
  const stamps = new Map<string, HTMLCanvasElement>();
  const used = new Set<string>();

  const make = (context: CanvasRenderingContext2D, text: string, width: number, scale: number, chrome: Chrome): HTMLCanvasElement | null => {
    const stamp = context.canvas.ownerDocument.createElement("canvas");
    stamp.width = Math.ceil(width * scale * STAMP_DETAIL);
    stamp.height = Math.ceil(STAMP_HEIGHT * scale * STAMP_DETAIL);
    const own = stamp.getContext("2d");
    if (!own) return null;
    own.scale(stamp.width / width, stamp.height / STAMP_HEIGHT);
    own.font = context.font;
    own.textBaseline = "middle";
    own.textAlign = "center";
    drawText(own, text, width / 2, STAMP_HEIGHT / 2, chrome.edgeLabel, chrome);
    return stamp;
  };

  return {
    startFrame() {
      if (stamps.size >= MOST_STAMPS) {
        for (const key of stamps.keys()) if (!used.has(key)) stamps.delete(key);
      }
      used.clear();
    },
    draw(context, text, textWidth, scale, chrome) {
      // The width tells a label drawn before the font had loaded from one drawn after.
      const key = [text, textWidth, scale, chrome.edgeLabel, chrome.background].join("\n");
      const width = Math.ceil(textWidth) + 2 * STAMP_PAD;
      let stamp = stamps.get(key) ?? null;
      if (!stamp && stamps.size < MOST_STAMPS) {
        stamp = make(context, text, width, scale, chrome);
        if (stamp) {
          stamps.set(key, stamp);
          // The browser can empty a canvas, as when the graphics process stops. It says so here.
          stamp.addEventListener("contextlost", () => stamps.delete(key));
        }
      }
      if (!stamp) return drawText(context, text, 0, 0, chrome.edgeLabel, chrome);
      used.add(key);
      context.drawImage(stamp, -width / 2, -STAMP_HEIGHT / 2, width, STAMP_HEIGHT);
    },
  };
}

interface NodeLabel extends LabelCandidate {
  text: string;
}

interface EdgeLabel extends LabelCandidate {
  text: string;
  textWidth: number;
  /** How far it is turned to go along its line. */
  angle: number;
  /** It lies across its line, which would run through the letters. */
  across?: boolean;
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

/** Edges without a label take no room from those that have one. */
const isFew = (graph: CanvasGraph): boolean => {
  if (graph.size <= FEW_EDGES) return true;
  if (graph.size > MOST_LINES) return false;
  let labels = 0;
  return !graph.someEdge((_, { label, hidden }) => Boolean(label) && !hidden && ++labels > FEW_EDGES);
};

/** The lines that are drawn, unless they are too many to look out for. */
function linesOf(sigma: Sigma<NodeAttributes, EdgeAttributes>): Segment[] {
  const graph = sigma.getGraph();
  const lines: Segment[] = [];
  if (graph.size > MOST_LINES) return lines;
  graph.forEachEdge((edge, { hidden }, source, target, s, t) => {
    if (hidden || s.hidden || t.hidden || source === target) return;
    const [from, to] = [sigma.graphToViewport(s), sigma.graphToViewport(t)];
    lines.push([from.x, from.y, to.x, to.y, edge]);
  });
  return lines;
}

export interface LabelLayer {
  /** For sigma's `defaultDrawNodeLabel`: notes a label sigma would draw. */
  collect: (context: CanvasRenderingContext2D, data: { key?: string; label: string | null; x: number; y: number; size: number; shape?: number; ringColor?: string }) => void;
  /** Bind to sigma's `afterRender`: draws what fits. */
  draw: () => void;
}

/**
 * `focus` is the node whose edges are labelled, if any. `priority` ranks a node's label.
 */
export function createLabelLayer(
  renderer: () => Sigma<NodeAttributes, EdgeAttributes> | null,
  state: () => { chrome: Chrome; focus: string | null; hovered: boolean; priority: (node: string) => number; /** What is drawn for the node under the pointer. */ tag: () => Box | null },
): LabelLayer {
  let waiting: NodeLabel[] = [];
  let nodeContext: CanvasRenderingContext2D | null = null;
  const stamps = createStamps();

  /** Moving a label to another side is no help if it is cut off there. */
  const onCanvas = ({ x, y, width, height }: Box): boolean => {
    const canvas = renderer()?.getDimensions();
    return !canvas || (x >= 0 && y >= 0 && x + width <= canvas.width && y + height <= canvas.height);
  };

  const edgeLabels = (sigma: Sigma<NodeAttributes, EdgeAttributes>, context: CanvasRenderingContext2D, loops: readonly DrawnLoop[]): EdgeLabel[] => {
    const { focus, hovered } = state();
    const graph = sigma.getGraph();
    const few = isFew(graph);
    const { width, height } = sigma.getDimensions();
    const found: EdgeLabel[] = [];
    // Many edges share a few labels.
    const widths = new Map<string, number>();
    const widthOf = (text: string): number => {
      const known = widths.get(text);
      if (known !== undefined) return known;
      const { width: measured } = context.measureText(text);
      widths.set(text, measured);
      return measured;
    };
    const consider = (key: string, label: string | null, source: string, target: string, hidden: boolean) => {
      if (!label || hidden || source === target) return;
      const [s, t] = [graph.getNodeAttributes(source), graph.getNodeAttributes(target)];
      if (s.hidden || t.hidden) return;
      const [from, to] = [sigma.graphToViewport(s), sigma.graphToViewport(t)];
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const [near, far] = [sigma.scaleSize(s.size) * REACH, sigma.scaleSize(t.size) * REACH];
      // Before the text is measured: this turns most edges away.
      const shows = length - near - far;
      if (shows < 16) return;
      // The middle of the part of the line that shows between the two nodes.
      const at = (near + (length - far)) / 2 / length;
      const x = from.x + (to.x - from.x) * at;
      const y = from.y + (to.y - from.y) * at;
      if (x < 0 || y < 0 || x > width || y > height) return;
      const text = shorten(label);
      const textWidth = widthOf(text);
      const priority = source === focus || target === focus ? 1 : 0;
      if (few) {
        // Level, which is easier to read, somewhere on the part of the line that shows.
        const [dx, dy] = [(to.x - from.x) / length, (to.y - from.y) / length];
        const [boxWidth, boxHeight] = [textWidth + 8, EDGE_SIZE + 4];
        const box = (part: number, aside = 0): Box => {
          const along = near + shows * part;
          return { x: from.x + dx * along - dy * aside - boxWidth / 2, y: from.y + dy * along + dx * aside - boxHeight / 2, width: boxWidth, height: boxHeight };
        };
        // How much of the line it covers. Where little would be left to see, it goes beside it.
        const covers = Math.min(boxWidth / Math.abs(dx), boxHeight / Math.abs(dy));
        const { arrow, size: thickness } = sigma.getEdgeDisplayData(key) as unknown as EdgeAttributes;
        const open = (end: "source" | "target") =>
          Math.max(LEFT_OPEN, arrow === end || arrow === "both" ? sigma.scaleSize(thickness) * HEAD.lengthToThicknessRatio + 4 : 0);
        const [low, high] = [(covers / 2 + open("source")) / shows, 1 - (covers / 2 + open("target")) / shows];
        const across = low <= high;
        const beside = (Math.abs(dy) * boxWidth + Math.abs(dx) * boxHeight) / 2 + 2;
        const [first, ...others] = across
          ? [Math.min(Math.max(0.5, low), high), 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82].filter((part) => part >= low && part <= high).map((part) => box(part))
          : [0.5, 0.35, 0.65, 0.2, 0.8].flatMap((part) => [box(part, beside), box(part, -beside)]);
        found.push({ key, text, textWidth, angle: 0, across, offNodes: true, size: length, priority, box: first!, others });
        return;
      }
      if (shows < textWidth + 16) return;
      let angle = Math.atan2(to.y - from.y, to.x - from.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle < -Math.PI / 2) angle += Math.PI;
      const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
      const boxWidth = textWidth * cos + EDGE_SIZE * sin;
      const boxHeight = textWidth * sin + EDGE_SIZE * cos;
      found.push({
        key, text, textWidth, angle, size: length,
        priority,
        box: { x: x - boxWidth / 2, y: y - boxHeight / 2, width: boxWidth, height: boxHeight },
      });
    };
    if (focus !== null && graph.hasNode(focus)) {
      graph.forEachEdge(focus, (key, a, source, target) => consider(key, a.label, source, target, a.hidden));
    }
    for (const { edge, node, angle, turn, outermost } of loops) {
      const label = graph.getEdgeAttribute(edge, "label");
      if (!label || !(node === focus || (!hovered && (few || sigma.getCamera().ratio <= EDGE_LABEL_RATIO)))) continue;
      const text = shorten(label);
      const textWidth = widthOf(text);
      // Past the far side of the largest loop of the node, one under the other in the order of the loops.
      const [boxWidth, boxHeight] = [textWidth + 8, EDGE_SIZE + 4];
      const row = (n: number): Box => ({
        x: outermost.x + Math.cos(angle) * (4 + boxWidth / 2) - boxWidth / 2,
        y: outermost.y + Math.sin(angle) * (4 + boxHeight / 2) - boxHeight / 2 + n * (boxHeight + 1) * (Math.sin(angle) < -0.1 ? -1 : 1),
        width: boxWidth, height: boxHeight,
      });
      found.push({ key: edge, text, textWidth, angle: 0, offNodes: few, size: 1, priority: node === focus ? 1 : 0, box: row(turn), others: [row(turn + 1), row(turn + 2)] });
    }
    if (found.length > EDGE_LABEL_LIMIT && !few && sigma.getCamera().ratio > EDGE_LABEL_RATIO) found.length = 0;
    // With the pointer on a node the other edges are faded, so they get no label.
    if (!hovered && (few || sigma.getCamera().ratio <= EDGE_LABEL_RATIO)) {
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
      // The tag of a hovered node says it, and need not lie over the place of its label.
      const { focus, hovered, priority } = state();
      if (hovered && data.key === focus) return;
      context.font = `500 ${NODE_SIZE}px ${FONT}`;
      const text = shorten(data.label);
      // Up is where y grows for the shapes, as in the graph. The ring around the selected node takes some room.
      const gap = (dx: number, dy: number) => data.size * (reachOf(data.shape ?? 0, dx, dy) + (data.ringColor ? 0.25 : 0)) + 6;
      const [width, height] = [context.measureText(text).width, NODE_SIZE + 2];
      const at = (x: number, y: number): Box => ({ x, y, width, height });
      const [middle, centre] = [data.y - height / 2, data.x - width / 2];
      const places = [at(centre, data.y + gap(0, -1)), at(data.x + gap(1, 0), middle), at(data.x - gap(-1, 0) - width, middle), at(centre, data.y - gap(0, 1) - height)].filter(onCanvas);
      const importance = priority(data.key);
      if (places.length === 0 && importance < 2) return;
      waiting.push({
        key: data.key, text, size: data.size, priority: importance,
        box: places[0] ?? at(centre, data.y + gap(0, -1)),
        others: places.slice(1),
      });
    },
    draw() {
      const sigma = renderer();
      const { chrome, tag } = state();
      const labelled = sigma !== null && (waiting.length > 0 || isFew(sigma.getGraph()));
      const taken = labelled ? nodeBoxes(sigma) : [];
      const lines = labelled ? linesOf(sigma) : [];
      const loops = sigma ? loopsOf(sigma.getGraph(), (at) => sigma.graphToViewport(at), (size) => sigma.scaleSize(size)) : [];
      taken.push(...loops.map(({ x, y, radius }) => ({ x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius })));
      const over = tag();
      if (over) taken.push(over);
      if (nodeContext) {
        nodeContext.font = `500 ${NODE_SIZE}px ${FONT}`;
        nodeContext.textBaseline = "middle";
        nodeContext.textAlign = "left";
        for (const { text, box } of placeLabels(waiting, taken, lines)) {
          drawText(nodeContext, text, box.x, box.y + box.height / 2, chrome.label, chrome);
        }
      }
      waiting = [];
      const context = sigma?.getCanvases()["edgeLabels"]?.getContext("2d");
      if (!sigma || !context) return;
      drawLoops(context, sigma, loops);
      context.font = `400 ${EDGE_SIZE}px ${FONT}`;
      context.textBaseline = "middle";
      context.textAlign = "center";
      const placed = placeLabels(edgeLabels(sigma, context, loops), taken, isFew(sigma.getGraph()) ? lines : []);
      const uses = new Map<string, number>();
      for (const { text } of placed) uses.set(text, (uses.get(text) ?? 0) + 1);
      stamps.startFrame();
      // Sigma scales its canvases to the pixels of the screen.
      const scale = context.getTransform().a || 1;
      for (const { text, textWidth, box, angle, across } of placed) {
        context.save();
        if (across) {
          context.fillStyle = chrome.background;
          context.fillRect(box.x, box.y, box.width, box.height);
        }
        context.translate(box.x + box.width / 2, box.y + box.height / 2);
        context.rotate(angle);
        // A picture of a label that is there once would cost more than it saves.
        if (uses.get(text)! > 1) stamps.draw(context, text, textWidth, scale, chrome);
        else drawText(context, text, 0, 0, chrome.edgeLabel, chrome);
        context.restore();
      }
    },
  };
}

