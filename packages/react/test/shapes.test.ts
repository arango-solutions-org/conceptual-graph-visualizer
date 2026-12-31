import assert from "node:assert/strict";
import { test } from "node:test";

import { edgeDistance, loopAngle, loopEnds, loopHead, loopOf, reachOf, SHAPES } from "../src/shapes.js";

const turns = Array.from({ length: 72 }, (_, i) => (i * 5 * Math.PI) / 180);

test("an edge's head ends on the outline of each shape, from every side", () => {
  SHAPES.forEach((name, shape) => {
    for (const angle of turns) {
      const [x, y] = [Math.cos(angle), Math.sin(angle)];
      const reach = reachOf(shape, x, y);
      const away = Math.abs(edgeDistance(shape, x * reach, y * reach));
      assert.ok(away < 0.01, `${name} at ${angle.toFixed(2)}: ${away}`);
      assert.ok(edgeDistance(shape, x * reach * 0.9, y * reach * 0.9) < 0, `${name}: nearer the middle is inside`);
      assert.ok(reach > 0.5 && reach < 1.3, `${name} at ${angle.toFixed(2)}: ${reach}`);
    }
  });
  assert.equal(reachOf(-1, 1, 0), 1, "a shape that is not known is drawn as a circle");
});

test("the shapes stand upright, with y pointing up", () => {
  const triangle = SHAPES.indexOf("triangle");
  assert.ok(reachOf(triangle, 1, 1) < reachOf(triangle, 1, -1), "narrow above, wide below");
  assert.ok(Math.abs(reachOf(triangle, 1, 0.3) - reachOf(triangle, -1, 0.3)) < 0.01);
  const diamond = SHAPES.indexOf("diamond");
  assert.ok(reachOf(diamond, 1, 0) > reachOf(diamond, 1, 1));
});

test("a loop goes where the other edges leave room, and each starts and ends on its node", () => {
  assert.equal(loopAngle([Math.PI / 2]), -Math.PI / 2, "up, over a label");
  assert.equal(loopAngle([Math.PI / 2, -Math.PI / 2, Math.PI]), 0, "right, with one up and one to the left");
  for (const turn of [0, 1, 2]) {
    const { x, radius } = loopOf(10, 0, turn);
    assert.ok(x - radius < 10 && x + radius > 10, `${turn}`);
    assert.ok(loopOf(10, 0, turn + 1).radius > radius);
  }
});

test("the ends of a loop are on the outline of any shape, on whichever side it is", () => {
  for (const shape of SHAPES.keys()) {
    for (let eighth = 0; eighth < 8; eighth++) {
      const angle = (eighth * Math.PI) / 4;
      for (const turn of [0, 2]) {
        const loop = loopOf(10, angle, turn, shape);
        const [start, end] = loopEnds(loop, 10, angle, shape);
        const off = (at: number) => edgeDistance(shape, (loop.x + Math.cos(at) * loop.radius) / 10, -(loop.y + Math.sin(at) * loop.radius) / 10);
        const where = `${SHAPES[shape]} ${eighth} ${turn}`;
        assert.ok(Math.abs(off(start)) < 0.02 && Math.abs(off(end)) < 0.02, where);
        assert.ok(end - start > Math.PI && off((start + end) / 2) > 0.3, `${where}: most of it is outside`);
      }
    }
  }
});

test("the head of a thick loop is cut to the size of the loop", () => {
  assert.equal(loopHead(1, 9, 4, 1), 0.5);
  assert.equal(loopHead(10, 6, 4, 1), 1);
  assert.ok(2 * loopHead(10, 6, 3, 2) < 3 * 0.61, "two leave some of the line");
});
