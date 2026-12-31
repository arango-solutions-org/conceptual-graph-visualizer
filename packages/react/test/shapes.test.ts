import assert from "node:assert/strict";
import { test } from "node:test";

import { edgeDistance, loopAngle, loopOf, reachOf, SHAPES } from "../src/shapes.js";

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
