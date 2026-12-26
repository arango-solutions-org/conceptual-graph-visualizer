# Rust contract core

The rules every surface must agree on, written once: the spec validator, conceptual identity,
canonical order, the layouts, class precedence, the palette and the style resolver; the arena, a
graph that changes in place and can be undone; what a SPARQL result or a data fabric's answer is
as a graph; the summary of the classes; and what to tell a reader about a result or an element.
They are in Rust so that the browser, the Python backend and a command-line tool all run the
same code: one crate, compiled three ways, and held to the same recorded answers.

| Crate | What it is |
|---|---|
| [cgv-core](cgv-core/src) | The rules. One entry point: an operation name and a JSON document in, a JSON document out. |
| [cgv-wasm](cgv-wasm/src/lib.rs) | WebAssembly build. [`@cgv/core`](../packages/core/README.md) loads it and gives it types. |
| [cgv-py](cgv-py) | Python extension (PyO3, built with maturin), module `cgv_core_rs`. The [backend](../services/backend/README.md) depends on it. |
| [cgv-cli](cgv-cli/src/main.rs) | `cgv validate <spec.json> [ontology.json]`. |

`@cgv/core` and the backend both run on this core. Neither keeps a copy of these rules. Two others
are [still in TypeScript](../packages/core/README.md).

## Checking

```sh
crates/check.sh
```

This is the whole of the `rust-core` CI job. It needs `rustup`, Node 22 or later, `uv`, and
`npm ci` done at the repository root. The compiler version and the WebAssembly target come
from [rust-toolchain.toml](../rust-toolchain.toml). It runs, in order:

1. `cargo fmt --check` and `cargo clippy` with warnings as errors.
2. The native tests: the schema checker against a reference validator, the shared cases, sessions,
   arenas and the projections.
3. The three builds: WebAssembly module, Python extension, command-line tool.
4. The shared cases through the Python extension, which must give the same bytes as the
   native run, and a smoke test of the command-line tool.
5. The `@cgv/core` test suite, which runs on the WebAssembly build and includes the shared cases.
6. The backend's test suite, which runs on the Python extension and sends the shared cases
   through the backend's own functions.

## Shared cases

[cgv-core/tests/vectors](cgv-core/tests/vectors) holds the inputs (`cases.json`) and the
recorded answers (`expected.json`) that every build is held to. To add a case, edit
`make_cases.py`, run it, then re-record the answers:

```sh
python3 crates/cgv-core/tests/vectors/make_cases.py
CGV_BLESS=1 cargo test -p cgv-core --test vectors
```
