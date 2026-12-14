# @cgv/react

The conceptual graph canvas: React components over sigma.js and graphology that paint what
[`@cgv/core`](../core/README.md) resolves, with a legend.

The canvas decides nothing about how a node looks. Colour, border, shape, size, opacity, line
style, label, visibility and position all come from the core's answer, so the same spec over
the same data gives the same picture on every surface.

## Using it

```tsx
import { GraphCanvas, GraphLegend, loadCore, useConceptualGraph } from "@cgv/react";
import wasmUrl from "@cgv/core/cgv_core.wasm?url"; // Vite; any way of getting the file's URL will do

loadCore(fetch(wasmUrl)); // once, anywhere

function Graph({ view, ontology, spec, theme }) {
  const { graph, loading, error } = useConceptualGraph({ view, ontology, spec, theme });
  const [selected, setSelected] = useState<string | null>(null);
  if (error) return <p>{error.message}</p>;
  return (
    <>
      <GraphCanvas graph={graph} selected={selected} onSelect={setSelected} onClearSelection={() => setSelected(null)} />
      <GraphLegend graph={graph} ontology={ontology} />
    </>
  );
}
```

- **`view`** is a `GraphView` and **`ontology`** an `OntologyModel`, as `@cgv/core` types them.
  Keep the same objects between renders unless the data changed: a new object reopens the
  graph inside the core.
- **`spec`** is a `DisplaySpec`. A new spec, or a new `theme`, repaints in place.
- The canvas fills its parent, which must have a size.
- A page with a content security policy must allow `'wasm-unsafe-eval'` in `script-src`.

`GraphCanvas` takes a ref with `fitAll()`, `focusNode(id)` and `positions()`.

## Paint never relayouts

A change of spec or theme sends only the spec to the core and repaints the existing graph.
No node or edge is added or removed, and nothing is laid out again; a node moves only when
the spec's own `layout` changes. The positions are the core's seeded layout, so they are the
same wherever the same graph is drawn.

## What is drawn

| From the resolver | Drawn as |
|---|---|
| `color`, `borderColor`, `opacity` | Fill and border, premultiplied for sigma's blending |
| `shape` | Circle, square, diamond, hexagon or triangle ([shapeProgram.ts](src/shapeProgram.ts)) |
| `size`, `x`, `y`, `label`, `hidden` | As given |
| Edge `color`, `width`, `opacity`, `label`, `hidden` | As given, with an arrow head |
| Edge `lineStyle` | Solid, dashed or dotted ([edgeProgram.ts](src/edgeProgram.ts)) |
| `legend` | [GraphLegend](src/GraphLegend.tsx): classes, unknown and unclassed counts, relationships, rules that applied |

Not drawn yet: icons (`icon` is resolved but there is no icon set), and hover information.

Not built yet: dragging nodes, selecting several, context menus, and a ready-built browser
file for hosts without a build step.

## The harness

```sh
npm run harness --workspace @cgv/react         # a page with switches for spec, theme, layout and size
npm run harness:build --workspace @cgv/react   # the same page, built into harness/dist
node packages/react/harness/check.mjs          # opens the built page in Chromium and checks it
```

[check.mjs](harness/check.mjs) serves the built harness under a strict content security
policy and checks, in a real browser, that the graph is drawn, that a change of spec or theme
moves no node, that a change of layout does, and that the page says so when the policy
refuses WebAssembly. It needs a Chromium for Playwright (`npx playwright install chromium`,
once) and does not run in CI.

## Testing

```sh
npm test --workspace @cgv/react
```

The unit tests run in Node without WebGL: the graph is built and repainted from the core's
answer on the shared cases, and checked against `resolveVisualState` node by node. Sigma
itself is exercised only by the browser check above.
