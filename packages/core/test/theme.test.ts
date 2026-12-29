import assert from "node:assert/strict";
import { test } from "node:test";

import { browserDrafts, browserThemes, copyTheme, nameTheme, themeName, type Theme } from "../src/node.js";

const theme = (id: string, label = id): Theme => ({
  themeVersion: "1.0",
  spec: { specVersion: "1.0", id, label, ontologyRef: { system: "external", ontology_id: "bank", version: "1" }, styles: {} },
});

function memory() {
  const held = new Map<string, string>();
  return { held, getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value), removeItem: (key: string) => void held.delete(key) };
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

test("a theme without a name that can be shown goes by its id", () => {
  assert.deepEqual([theme("a", "First"), theme("a", ""), theme("a", 7 as unknown as string)].map(themeName), ["First", "a", "a"]);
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

test("changes that are not saved wait by ontology, with the theme they were made on", () => {
  const storage = memory();
  const drafts = browserDrafts(storage);
  assert.equal(drafts.read("bank"), null);
  const draft = { theme: theme("a"), edits: { styles: { classes: { Account: { size: 3 } } } }, behind: false };
  drafts.write("bank", draft);
  assert.deepEqual(drafts.read("bank"), draft);
  assert.equal(drafts.read("other"), null);
  drafts.write("bank", null);
  assert.equal(storage.held.size, 0);
  storage.setItem("cgv-theme-draft:bank", '{"theme":{}}');
  assert.throws(() => drafts.read("bank"), /cannot be read/);
});
