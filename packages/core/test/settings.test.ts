import assert from "node:assert/strict";
import { test } from "node:test";

import { editStyle, hasStyle, isEmptyLayer, type SpecLayer } from "../src/node.js";

test("a change to one setting keeps the others, and taking out the last change leaves an empty layer", () => {
  const first = editStyle({}, "classes", "Account", { color: "#ff0000" });
  const both = editStyle(first, "classes", "Account", { size: 12 });
  assert.deepEqual(both, { styles: { classes: { Account: { color: "#ff0000", size: 12 } } } });
  const more = editStyle(both, "relationships", "ownedBy", { width: 3 });
  assert.deepEqual(first, { styles: { classes: { Account: { color: "#ff0000" } } } });
  assert.ok(hasStyle(more, "relationships", "ownedBy") && !hasStyle(more, "classes", "ownedBy") && !hasStyle({}, "classes", "toString"));
  const back = editStyle(more, "classes", "Account", null);
  assert.deepEqual(back.styles?.relationships, { ownedBy: { width: 3 } });
  assert.ok(!hasStyle(back, "classes", "Account") && !isEmptyLayer(back));
  assert.deepEqual(editStyle(back, "relationships", "ownedBy", null), {});
});

test("a layer with rules or a palette is not empty", () => {
  const rule = { id: "a", label: "A", scope: "node", when: { property: "p", op: "notNull" }, apply: { size: 3 } } as const;
  const layers: SpecLayer[] = [{ styles: { rules: [rule] } }, { palette: { theme: "light" } }];
  assert.deepEqual(layers.map(isEmptyLayer), [false, false]);
  assert.ok(isEmptyLayer({ styles: { classes: {}, rules: [] } }));
});
