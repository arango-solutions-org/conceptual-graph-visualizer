# @cgv/core

The typed TypeScript face of the [Rust contract core](../../crates/README.md). The rules
(spec validator, conceptual identity, canonical order, seeded layout, class precedence,
palette, style resolver) are compiled to WebAssembly and shipped inside this package as
`dist/cgv_core.wasm`. This package adds the types and one function per rule.

Two things are still TypeScript because the core does not have them yet: the context-menu
builder (`buildContextMenu`) and `getLegalPropertiesForClass`.

## Loading

In Node the module is loaded at import, and every function can be called straight away:

```ts
import { validateSpec } from "@cgv/core";
validateSpec(spec, ontology);
```

Anywhere else, await `init` once with the bytes of the module, or a `fetch` of it, before
calling anything. Calls made before that throw.

```ts
import { init, validateSpec } from "@cgv/core";
await init(fetch(urlOfCgvCoreWasm)); // the file is exported as "@cgv/core/cgv_core.wasm"
```

A page with a content security policy must allow `'wasm-unsafe-eval'` in `script-src`.

## Repainting

`resolveVisualState(spec, view, ontology)` sends the whole graph on every call. A canvas
that repaints on each control change should open a `GraphSession` once per graph and read
the column answer:

```ts
const session = new GraphSession(view, ontology);
const columns = session.resolveColumns(spec); // one array per field, in session.nodeOrder
// ... on every spec change: session.resolveColumns(nextSpec)
session.close(); // when the graph is replaced; nothing closes it for you
```

At 5,000 nodes and 15,000 edges a repaint takes about 6 ms this way, against about 64 ms
through `resolveVisualState`. A graph that changes has to be opened again.
[`@cgv/react`](../react/README.md) does this for a React host.

## Values cross as JSON

Inputs and answers pass through JSON. `undefined` fields are left out, `NaN` and infinities
arrive as `null`, and `-0` arrives as `0`.

## Building and testing

```sh
npm run build --workspace @cgv/core   # tsc, then cargo builds the core and copies the module into dist
npm test --workspace @cgv/core
```

Both need `cargo`; the compiler version and the `wasm32-unknown-unknown` target come from
[rust-toolchain.toml](../../rust-toolchain.toml). `npm run typecheck` does not.

The tests include every [shared case](../../crates/cgv-core/tests/vectors), which the
WebAssembly build must answer byte for byte as the native build recorded.
