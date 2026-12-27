# Contributing

## Contributor License Agreement

Contributions from outside Arango are welcome. Before we can accept a pull request, you must
have signed the applicable agreement:

- [Individual Contributor License Agreement](https://arango.ai/contributor-license)
- [Corporate Contributor License Agreement](https://arango.ai/corporate-cla), if you
  contribute on behalf of your employer

These are the same agreements as for ArangoDB itself. To sign, fill in and sign the
agreement, then email a scan of it as a PDF to [cla@arangodb.com](mailto:cla@arangodb.com).
The agreement itself lists the fax and postal alternatives. Sign before you open the pull
request, and mention in the pull request that you have sent it. We cannot merge a pull
request from a contributor who has not signed.

## What you need

- `rustup`. The compiler version, `clippy`, `rustfmt` and the WebAssembly target are named in
  [rust-toolchain.toml](rust-toolchain.toml) and installed on first use.
- Node 22 or later.
- [`uv`](https://docs.astral.sh/uv/), for the Python backend and extension.

## Setting up and checking

```sh
npm ci
crates/check.sh                          # everything about the Rust core, as CI runs it
npm run typecheck && npm run build && npm test   # the TypeScript packages
cd services/backend && uv sync --extra dev && uv run ruff check src tests demo && uv run mypy src && uv run pytest
```

These are the three CI jobs, except that CI also checks what `npm pack` puts in the packages
(`node scripts/check-packs.mjs`) and runs the backend tests that need an ArangoDB.
Without one they are skipped; [the backend's README](services/backend/README.md#checking) says how
to run them. `crates/check.sh` also runs the `@cgv/core`, `@cgv/react` and backend tests, so it alone
is enough for a change inside `crates/`.

To see the canvas draw: `npm run harness --workspace @cgv/react`.

## Where things live

| Change | Where | Read first |
|---|---|---|
| A rule: validation, identity, ordering, layout, class precedence, palette, resolving, changing a graph in place, turning a query result into a graph | `crates/cgv-core` | [crates/README.md](crates/README.md) |
| The TypeScript types and typed calls | `packages/core` | [packages/core/README.md](packages/core/README.md) |
| Drawing | `packages/react` | [packages/react/README.md](packages/react/README.md) |
| The HTTP service and the data adapters | `services/backend` | [services/backend/README.md](services/backend/README.md) |

What the project is to do, and how far it is, is in the
[requirements](docs/conceptual-graph-visualizer-prd.md). Name the `CGV-*` marker that a change
belongs to in its pull request.

## The one rule that matters

A rule about what a graph means or how it looks is written once, in `crates/cgv-core`. The
TypeScript and Python packages call it; they do not restate it. If a change seems to need the
same logic in two languages, it belongs in the core.

Every build of the core (native, WebAssembly, Python extension) must give the same bytes for
the same input. The shared cases in `crates/cgv-core/tests/vectors` hold them to that. A
change to a rule changes recorded answers: add or adjust a case, re-record, and say in the
pull request which answers changed and why. [crates/README.md](crates/README.md#shared-cases)
has the two commands.

## Pull requests

- One change per pull request, with tests for the behaviour it changes.
- Say what you ran and what you did not.
- Commit messages are scoped and say what changed: `feat(core): return a legend with the
  resolved state`, not `updates`.
