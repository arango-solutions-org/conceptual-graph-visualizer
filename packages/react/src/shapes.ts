// The outlines of the five shapes the resolver can name, all with rounded corners. The node program
// draws them, and an edge's head ends on them. The sizes are chosen so that the five look about as
// large as each other at the same node size.

/** The shapes the resolver can name, in the order the node program numbers them. */
export const SHAPES = ["circle", "square", "diamond", "hexagon", "triangle"] as const;

/** How round the corners are, as a part of the node's size. */
const CORNER = { square: 0.3, diamond: 0.24, hexagon: 0.24, triangle: 0.24 };
const SQUARE = 0.88;
/** Half the side of the diamond, which is a square on its corner. */
const DIAMOND = 0.88;
/** From the middle to a side. */
const HEXAGON = 0.92;
const TRIANGLE = 0.62;
/** How far the middle of the triangle lies under the node's place. */
const TRIANGLE_DROP = 0.2;

const f = (value: number): string => value.toFixed(4);

/** `edgeDistance(p, r)`: how far a point is from the outline of `v_shape` at size `r`, negative inside. */
export const EDGE_DISTANCE = /* glsl */ `
float box(vec2 p, float side) {
  vec2 q = abs(p) - side;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}

float edgeDistance(vec2 p, float r) {
  if (v_shape < 0.5) return length(p) - r;
  if (v_shape < 1.5) return box(p, ${f(SQUARE - CORNER.square)} * r) - ${f(CORNER.square)} * r;
  if (v_shape < 2.5) return box(vec2(p.x + p.y, p.y - p.x) * 0.7071068, ${f(DIAMOND - CORNER.diamond)} * r) - ${f(CORNER.diamond)} * r;
  if (v_shape < 3.5) {
    float side = ${f(HEXAGON - CORNER.hexagon)} * r;
    vec2 q = abs(p);
    q -= 2.0 * min(dot(vec2(-0.8660254, 0.5), q), 0.0) * vec2(-0.8660254, 0.5);
    q -= vec2(clamp(q.x, -0.5773503 * side, 0.5773503 * side), side);
    return length(q) * sign(q.y) - ${f(CORNER.hexagon)} * r;
  }
  float half_ = ${f((TRIANGLE - CORNER.triangle) * Math.sqrt(3))} * r;
  vec2 q = vec2(abs(p.x) - half_, p.y + ${f(TRIANGLE_DROP)} * r + half_ / 1.7320508);
  if (q.x + 1.7320508 * q.y > 0.0) q = vec2(q.x - 1.7320508 * q.y, -1.7320508 * q.x - q.y) / 2.0;
  q.x -= clamp(q.x, -2.0 * half_, 0.0);
  return -length(q) * sign(q.y) - ${f(CORNER.triangle)} * r;
}
`;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function box(x: number, y: number, side: number): number {
  const [qx, qy] = [Math.abs(x) - side, Math.abs(y) - side];
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}

/** The same as `EDGE_DISTANCE`, for a node of size 1. */
export function edgeDistance(shape: number, x: number, y: number): number {
  switch (SHAPES[shape]) {
    case "square":
      return box(x, y, SQUARE - CORNER.square) - CORNER.square;
    case "diamond":
      return box((x + y) * Math.SQRT1_2, (y - x) * Math.SQRT1_2, DIAMOND - CORNER.diamond) - CORNER.diamond;
    case "hexagon": {
      const side = HEXAGON - CORNER.hexagon;
      let [qx, qy] = [Math.abs(x), Math.abs(y)];
      const past = 2 * Math.min(-0.8660254 * qx + 0.5 * qy, 0);
      [qx, qy] = [qx + past * 0.8660254, qy - past * 0.5];
      [qx, qy] = [qx - clamp(qx, -0.5773503 * side, 0.5773503 * side), qy - side];
      return Math.hypot(qx, qy) * Math.sign(qy) - CORNER.hexagon;
    }
    case "triangle": {
      const [half, k] = [(TRIANGLE - CORNER.triangle) * Math.sqrt(3), Math.sqrt(3)];
      let [qx, qy] = [Math.abs(x) - half, y + TRIANGLE_DROP + half / k];
      if (qx + k * qy > 0) [qx, qy] = [(qx - k * qy) / 2, (-k * qx - qy) / 2];
      qx -= clamp(qx, -2 * half, 0);
      return -Math.hypot(qx, qy) * Math.sign(qy) - CORNER.triangle;
    }
    default:
      return Math.hypot(x, y) - 1;
  }
}

/** Directions that a reach is worked out for. Between two, it is read off the line between them. */
const TURN = 128;
const reaches = SHAPES.map(() => null as Float32Array | null);

function measure(shape: number): Float32Array {
  return Float32Array.from({ length: TURN + 1 }, (_, i) => {
    const angle = (i / TURN) * 2 * Math.PI;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    let at = 2;
    for (let step = 0; step < 24; step++) at -= edgeDistance(shape, x * at, y * at);
    return at;
  });
}

/**
 * How far a shape of size 1 reaches from its middle toward (dx, dy), with y pointing up. A head that
 * stops there touches the outline.
 */
export function reachOf(shape: number, dx: number, dy: number): number {
  if (!(shape > 0 && shape < SHAPES.length)) return 1;
  const table = (reaches[shape] ??= measure(shape));
  const at = ((Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1) * TURN;
  const below = Math.floor(at);
  return table[below]! + (table[Math.min(below + 1, TURN)]! - table[below]!) * (at - below);
}

/** An edge's head, in thicknesses of its line. Sigma's own is so small that it reads as a speck. */
export const HEAD = { lengthToThicknessRatio: 4.5, widenessToThicknessRatio: 3.4 };

/** Where the loop of an edge from a node to itself goes, for a node of this size at the middle. */
export interface Loop {
  x: number;
  y: number;
  radius: number;
}

/** Loops lie outside each other, and each starts and ends inside the node. */
export function loopOf(size: number, angle: number, turn = 0, shape = 0): Loop {
  const radius = size * (0.62 + 0.3 * turn);
  const away = size * reachOf(shape, Math.cos(angle), -Math.sin(angle)) * 0.72 + radius;
  return { x: Math.cos(angle) * away, y: Math.sin(angle) * away, radius };
}

/**
 * The part of a loop that is outside the node, as angles around the loop's middle: it goes from the
 * first up to the second. Both ends are on the outline of the shape.
 */
export function loopEnds({ x, y, radius }: Loop, size: number, angle: number, shape = 0): [start: number, end: number] {
  const inside = (at: number) => edgeDistance(shape, (x + Math.cos(at) * radius) / size, -(y + Math.sin(at) * radius) / size) < 0;
  const back = angle + Math.PI;
  const leaves = (turn: 1 | -1): number => {
    let [within, out] = [0, 0];
    while (out < Math.PI && inside(back + turn * out)) [within, out] = [out, out + Math.PI / 24];
    for (let step = 0; step < 8; step++) {
      const middle = (within + out) / 2;
      if (inside(back + turn * middle)) within = middle;
      else out = middle;
    }
    return out;
  };
  return [back + leaves(1), back - leaves(-1) + 2 * Math.PI];
}

/** How much of its circle the head of a loop takes, in radians, whatever the thickness of its line. */
export const loopHead = (thickness: number, radius: number, visible: number, heads: number): number =>
  Math.min((thickness * HEAD.lengthToThicknessRatio) / radius, 1, (visible * 0.6) / Math.max(heads, 1));

/**
 * The direction with the most room for a loop, given those that the node's other edges take. Of
 * equals, the one nearest to straight up, which `angle` counts from the right with y pointing down.
 */
export function loopAngle(taken: readonly number[]): number {
  let best = -Math.PI / 2;
  let most = -1;
  for (const turn of [0, 1, -1, 2, -2, 3, -3]) {
    const angle = -Math.PI / 2 + (turn * Math.PI) / 4;
    const room = Math.min(Math.PI / 2, ...taken.map((other) => Math.abs(Math.atan2(Math.sin(other - angle), Math.cos(other - angle)))));
    if (room > most + 0.05) [best, most] = [angle, room];
  }
  return best;
}
