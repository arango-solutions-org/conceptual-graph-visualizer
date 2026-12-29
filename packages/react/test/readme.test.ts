// The README's examples, checked against the types as a host's compiler would. What an example takes
// from its surroundings is declared here.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));

const IMPORTS = `
import { useMemo, useState, type ComponentProps } from "react";
import { browserDrafts, browserQueries, browserThemes, freshId, layerSpecs, type GraphService, type QueryInput, type Theme } from "@cgv/core";
import type { ContextMenuItem, DisplaySpec, GraphEdge, GraphNode, OntologyModel, ThemeMode, GraphView } from "@cgv/core";
import { GraphCanvas, GraphContextMenu, GraphDetailPanel, GraphLegend, GraphStatusBanner, useGraphArena, useSavedQueries, useThemes } from "@cgv/react";
import type { ArenaLayout, ContextRequest, GraphArena, Themes } from "@cgv/react";
`;
const SURROUNDINGS = `
declare const wasm: ArrayBuffer | null;
declare const ontology: OntologyModel;
declare const spec: DisplaySpec;
declare const base: DisplaySpec;
declare const Workspace: (props: { spec: DisplaySpec }) => null;
declare const specs: Record<"risk" | "plain", DisplaySpec>;
declare const theme: ThemeMode;
declare const arena: GraphArena;
declare const service: GraphService;
declare const sparql: string;
declare const inputs: QueryInput[];
declare const themes: Themes;
declare const setSelected: (ids: ReadonlySet<string>) => void;
declare const actions: ComponentProps<typeof GraphContextMenu>["actions"];
declare const nodesById: Map<string, GraphNode>;
declare const edgesById: Map<string, GraphEdge>;
declare const nameOf: (id: string) => string;
declare const goTo: (id: string) => void;
declare const run: (item: ContextMenuItem, id: string) => void;
declare const toggled: (all: ReadonlySet<string>, id: string) => ReadonlySet<string>;
`;

/** An example as a module: a whole one as it is, and statements with JSX after them as a component. */
function moduleOf(example: string): string {
  if (example.startsWith("import")) {
    const props = "{ view: GraphView; ontology: OntologyModel; spec: DisplaySpec; theme: ThemeMode }";
    const typed = example.replace("{ view, ontology, spec, theme })", `{ view, ontology, spec, theme }: ${props})`);
    return `import { useState } from "react";\nimport type { GraphView, OntologyModel, DisplaySpec, ThemeMode } from "@cgv/core";\n${typed}`;
  }
  const jsx = example.search(/^(<|\{spec)/m);
  const [statements, drawn] = jsx < 0 ? [example, ""] : [example.slice(0, jsx), example.slice(jsx)];
  return `${IMPORTS}${SURROUNDINGS}export function Example() {\n${statements}\nreturn <>${drawn}</>;\n}\n`;
}

test("the README's examples compile", () => {
  const examples = [...readFileSync(`${root}README.md`, "utf8").matchAll(/```tsx\n(.*?)```/gs)].map((match) => match[1]!);
  assert.ok(examples.length >= 7, `found ${examples.length} examples`);
  // Inside the package, so that its dependencies are found.
  const directory = `${root}dist-test/readme/`;
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  writeFileSync(`${directory}wasm.d.ts`, 'declare module "*?url" {\n  const url: string;\n  export default url;\n}\n');
  const files = examples.map((example, i) => {
    writeFileSync(`${directory}example${i + 1}.tsx`, moduleOf(example));
    return `${directory}example${i + 1}.tsx`;
  });
  const program = ts.createProgram([`${directory}wasm.d.ts`, ...files], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    paths: { "@cgv/react": [`${root}src/index.ts`] },
  });
  const found = ts.getPreEmitDiagnostics(program).map((d) => {
    const at = d.file ? `${d.file.fileName.replace(directory, "")}: ` : "";
    return at + ts.flattenDiagnosticMessageText(d.messageText, "\n");
  });
  assert.deepEqual(found, []);
});
