# cgv-backend

The source-neutral FastAPI backend. Its spec validator ([validator.py](src/cgv_backend/validator.py))
and conceptual identity rules ([identity.py](src/cgv_backend/identity.py)) are typed calls into
the [Rust contract core](../../crates/README.md), through the Python extension `cgv_core_rs`
built from [crates/cgv-py](../../crates/cgv-py). The browser package `@cgv/core` calls the
same core, so both give the same verdicts and mint the same ids.

[projector.py](src/cgv_backend/projector.py) turns a SPARQL result into a graph, also in the core.
No backend for a store exists yet.

## Setting up

```sh
uv sync --extra dev
```

This builds the extension from source, so it needs `cargo`; the compiler version comes from
[rust-toolchain.toml](../../rust-toolchain.toml). After a change to the Rust sources,
`uv sync` rebuilds it.

## Checking

```sh
uv run ruff check src tests
uv run mypy src
uv run pytest
```

The tests include the [shared cases](../../crates/cgv-core/tests/vectors) sent through the
backend's own functions.

## Values cross as JSON

Inputs to the core must be JSON values. A `NaN` or an infinity arrives as `null`, as it does
from a browser; anything else that is not JSON raises `TypeError`.
