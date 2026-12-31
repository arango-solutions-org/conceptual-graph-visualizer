// The edges from a node to itself. Sigma draws an edge as a straight line between its ends, which
// for one of these has no length. Each is a small circle beside the node instead, where the node's other edges
// leave the most room, drawn on the 2D canvas that lies over the lines and under the nodes.

import type Sigma from "sigma";

import { plainColor } from "./color.js";
import type { CanvasGraph, EdgeAttributes, NodeAttributes } from "./graph.js";
import { HEAD, loopAngle, loopOf } from "./shapes.js";

type Point = { x: number; y: number };

export interface DrawnLoop {
  edge: string;
  node: string;
  /** The circle, in pixels. */
  x: number;
  y: number;
  radius: number;
  /** From the node to the circle's middle, with y pointing down. */
  angle: number;
  /** Its place among the loops of the node, from the smallest, and where the largest is furthest from the node. */
  turn: number;
  outermost: { x: number; y: number };
}

/** Below a node is its label. */
const DOWN = Math.PI / 2;

/** Where the loops go on screen. `toScreen` takes a place in the graph to pixels, and `sizeOf` a node's size. */
export function loopsOf(graph: CanvasGraph, toScreen: (at: Point) => Point, sizeOf: (size: number) => number): DrawnLoop[] {
  const found: DrawnLoop[] = [];
  if (graph.selfLoopCount === 0) return found;
  const at = new Map<string, { place: Point; size: number; angle: number; drawn: number; outermost: Point }>();
  graph.forEachEdge((edge, { hidden }, node, target, a) => {
    if (node !== target || hidden || a.hidden) return;
    let own = at.get(node);
    if (!own) {
      const place = toScreen(a);
      const taken = [DOWN];
      graph.forEachNeighbor(node, (other, b) => {
        if (other === node || b.hidden) return;
        const there = toScreen(b);
        taken.push(Math.atan2(there.y - place.y, there.x - place.x));
      });
      own = { place, size: sizeOf(a.size), angle: loopAngle(taken), drawn: 0, outermost: { ...place } };
      at.set(node, own);
    }
    const turn = own.drawn++;
    const loop = loopOf(own.size, own.angle, turn);
    // The next one, if there is one, reaches further, and says so to all.
    own.outermost.x = own.place.x + loop.x + Math.cos(own.angle) * loop.radius;
    own.outermost.y = own.place.y + loop.y + Math.sin(own.angle) * loop.radius;
    found.push({ edge, node, x: own.place.x + loop.x, y: own.place.y + loop.y, radius: loop.radius, angle: own.angle, turn, outermost: own.outermost });
  });
  return found;
}

/** How far a point is from a loop's line. */
export const distanceToLoop = (point: Point, loop: DrawnLoop): number => Math.abs(Math.hypot(point.x - loop.x, point.y - loop.y) - loop.radius);

const DASHES = { solid: [], dashed: [4, 4], dotted: [0.01, 3] };

export function drawLoops(context: CanvasRenderingContext2D, sigma: Sigma<NodeAttributes, EdgeAttributes>, loops: readonly DrawnLoop[]): void {
  for (const { edge, node, x, y, radius, angle } of loops) {
    const data = sigma.getEdgeDisplayData(edge) as (EdgeAttributes & { size: number }) | undefined;
    if (!data) continue;
    const width = Math.max(sigma.scaleSize(data.size), 1.2);
    const size = sigma.scaleSize(sigma.getGraph().getNodeAttribute(node, "size"));
    context.save();
    context.strokeStyle = context.fillStyle = plainColor(data.color);
    context.lineWidth = width;
    if (data.lineStyle !== "solid") {
      context.lineCap = "round";
      context.setLineDash(DASHES[data.lineStyle].map((part) => part * width));
    }
    // Where the circle comes out of the node, as seen from the circle's middle.
    const away = size * 0.72 + radius;
    const half = Math.acos(Math.min(1, Math.max(-1, (away * away + radius * radius - size * size) / (2 * away * radius))));
    const back = angle + Math.PI;
    const [headLength, headWidth] = [width * HEAD.lengthToThicknessRatio, width * HEAD.widenessToThicknessRatio];
    const cut = data.arrow === "none" ? 0 : headLength / radius;
    const atTarget = data.arrow === "target" || data.arrow === "both";
    const atSource = data.arrow === "source" || data.arrow === "both";
    context.beginPath();
    context.arc(x, y, radius, back + half + (atSource ? cut * 0.8 : 0), back - half + 2 * Math.PI - (atTarget ? cut * 0.8 : 0));
    context.stroke();
    context.setLineDash([]);
    const head = (at: number, turn: 1 | -1) => {
      const [tip, tail] = [at, at - turn * cut];
      const [tx, ty] = [x + Math.cos(tip) * radius, y + Math.sin(tip) * radius];
      const [bx, by] = [x + Math.cos(tail) * radius, y + Math.sin(tail) * radius];
      const length = Math.hypot(tx - bx, ty - by) || 1;
      const [nx, ny] = [((ty - by) / length) * (headWidth / 2), (-(tx - bx) / length) * (headWidth / 2)];
      context.beginPath();
      context.moveTo(tx, ty);
      context.lineTo(bx + nx, by + ny);
      context.lineTo(bx - nx, by - ny);
      context.closePath();
      context.fill();
    };
    if (atTarget) head(back - half + 2 * Math.PI, 1);
    if (atSource) head(back + half, -1);
    context.restore();
  }
}
