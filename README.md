# conceptual-graph-visualizer

A graph visualizer that styles a graph from its **conceptual model** (the ontology: classes,
their hierarchy, and properties), not from how the data happens to be stored.

**Status: early.** The contract core and the canvas are built and tested. No data adapter
exists yet, so nothing here loads a graph from a database: a host application supplies the
graph and the ontology, and this draws them.

## Why

ArangoDB has no fixed graph schema. A collection is a storage and sharding decision, and the
same domain can be laid out as one collection per class, as one collection with a type field,
or with relationships that are not edges at all. Styling by collection is therefore styling by
a storage artifact, and two graphs over the same domain come out as incomparable pictures.

Resolving the look from the conceptual model makes a display spec portable: every class gets a
colour and a shape from its place in the class tree, a subclass looks related to its parent,
an entity of several classes is drawn as its most specific one, and an entity whose class the
ontology lacks is drawn grey and counted, never guessed at. The same ontology gives the same
picture for every query and every store.

## What is here

| Part | Where | State |
|---|---|---|
| **Contract core** (Rust): spec validator, conceptual identity, canonical order, seeded layout, class precedence, palette, style resolver with legend | [`crates/`](crates/README.md) | Built. One crate, compiled to WebAssembly, a Python extension and a command-line validator. All three are held to the same recorded answers in CI. |
| **`@cgv/core`** (TypeScript): types, and one typed function per rule | [`packages/core`](packages/core/README.md) | Built. Runs on the WebAssembly build. |
| **`@cgv/react`**: the canvas and legend, over sigma.js | [`packages/react`](packages/react/README.md) | Built. Draws what the core resolves: colour, border, shape, size, opacity, line style, labels. No icons, dragging or context menus yet. |
| **Backend** (FastAPI) | [`services/backend`](services/backend/README.md) | `POST /api/v1/spec/validate`, the spec schema, and identity minting, all on the Rust core. The interface a data adapter implements is defined; nothing implements it. |
| **Data adapters** | — | Not started. |

The rules about what a graph means and how it looks are written once, in the Rust core. The
TypeScript and Python packages call it, so the browser and the backend cannot disagree.

## Using it

The canvas does not fetch data. A host gives it three things, and it draws them:

- a **`GraphView`**: nodes with ids, labels, class IRIs and attribute values, and edges;
- an **`OntologyModel`**: classes, subclass links and properties;
- a **`DisplaySpec`**: which may declare no styles at all, in which case every colour and shape
  is derived from the class tree.

[`packages/react/README.md`](packages/react/README.md) shows the few lines this takes in a
React app. The packages are not published to a registry yet; a host installs them from
`npm pack` tarballs.

To see it draw, with `rustup`, Node 22 or later and `npm` installed:

```sh
npm ci
npm run harness --workspace @cgv/react
```

## Contributing, security, license

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks. Report security problems as
[SECURITY.md](SECURITY.md) describes. MIT licensed: see [LICENSE](LICENSE).
