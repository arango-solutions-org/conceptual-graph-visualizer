import assert from "node:assert/strict";
import { test } from "node:test";

import { browserThemes, copyTheme, nameTheme, type TextStorage, type Theme } from "../src/node.js";

const theme = (id: string, label = id): Theme => ({
  themeVersion: "1.0",
  spec: { specVersion: "1.0", id, label, ontologyRef: { system: "external", ontology_id: "bank", version: "1" }, styles: {} },
});

function memory(): TextStorage & { held: Map<string, string> } {
  const held = new Map<string, string>();
  return { held, getItem: (key) => held.get(key) ?? null, setItem: (key, value) => void held.set(key, value) };
}

test("themes are kept by ontology, replaced by id, and removed with their place as the default", async () => {
  const store = browserThemes(memory());
  assert.deepEqual(await store.list("bank"), { themes: [], defaultId: null });
  await store.put("bank", theme("a"));
  await store.put("bank", theme("b"));
  await store.put("bank", theme("a", "Renamed"));
  await store.setDefault("bank", "a");
  assert.deepEqual(await store.list("bank"), { themes: [theme("a", "Renamed"), theme("b")], defaultId: "a" });
  assert.deepEqual((await store.list("other")).themes, []);
  await store.remove("bank", "a");
  assert.deepEqual(await store.list("bank"), { themes: [theme("b")], defaultId: null });
});

test("a copy has an id of its own, and a name leaves the rest of a theme as it was", () => {
  const first = nameTheme(theme("a"), { label: "First", description: "By risk" });
  assert.deepEqual(first, { ...theme("a", "First"), spec: { ...theme("a", "First").spec, description: "By risk" } });
  const copy = copyTheme(first, { label: "Second", description: "" });
  assert.match(copy.spec.id, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
  assert.notEqual(copy.spec.id, "a");
  assert.deepEqual({ ...copy.spec, id: "a" }, theme("a", "Second").spec);
});

test("saved themes that cannot be read are an error, and are not written over", async () => {
  for (const broken of ["{", "[]", '{"themes":[{}]}']) {
    const storage = memory();
    storage.setItem("cgv-themes:bank", broken);
    const store = browserThemes(storage);
    await assert.rejects(store.list("bank"), /cannot be read/);
    await assert.rejects(store.put("bank", theme("a")), /cannot be read/);
    assert.equal(storage.held.get("cgv-themes:bank"), broken);
  }
});
