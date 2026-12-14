# Contributing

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
cd services/backend && uv sync --extra dev && uv run ruff check src tests && uv run mypy src && uv run pytest
```

These are the three CI jobs. `crates/check.sh` also runs the `@cgv/core` and backend tests,
so it alone is enough for a change inside `crates/`.

To see the canvas draw: `npm run harness --workspace @cgv/react`.

## Where things live

| Change | Where | Read first |
|---|---|---|
| A rule: validation, identity, ordering, layout, class precedence, palette, resolving | `crates/cgv-core` | [crates/README.md](crates/README.md) |
| The TypeScript types and typed calls | `packages/core` | [packages/core/README.md](packages/core/README.md) |
| Drawing | `packages/react` | [packages/react/README.md](packages/react/README.md) |
| The HTTP service | `services/backend` | [services/backend/README.md](services/backend/README.md) |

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
