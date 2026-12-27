# AGENTS.md — conceptual-graph-visualizer

Canonical instructions for AI coding agents. `CLAUDE.md` is a symlink to this file.

## Identity
- PROJECT_ID: conceptual-graph-visualizer
- PROJECT_TYPE: library
- PRD_FILE: docs/conceptual-graph-visualizer-prd.md
- PRIMARY: arango-solutions-org/conceptual-graph-visualizer

The PRD is the source of truth. Trace work to its `CGV-CC-*`, `CGV-FR-*`,
and `CGV-NFR-*` markers. The archived pre-migration plan deferred
`arango-sparql-py` and contextual-data-fabric to later phases. This PRD
pulls that integration forward: Phase 2 is the SPARQL projector, Phase 3
is the CDF adapter. Follow the roadmap in the PRD, not the archived phase
numbers.

## Repo topology
- **PRIMARY: `arango-solutions-org/conceptual-graph-visualizer`** — open and
  review pull requests here.

## Single-core invariant (`CGV-CC-1`)
A rule about what a graph means or how it looks is written once, in
`crates/cgv-core`. `@cgv/core`, `@cgv/react`, `cgv-py`, and `services/backend`
call that crate. The same input must produce the same bytes from the native
build, the WebAssembly module, and the Python extension. Shared cases live
in `crates/cgv-core/tests/vectors`. A rule change re-records them:

```sh
python3 crates/cgv-core/tests/vectors/make_cases.py
CGV_BLESS=1 cargo test -p cgv-core --test vectors
```

Name every recorded answer that changed, and why, in the pull request.

## Spec 1.0 slots (`CGV-CC-6`)
`packages/core/schema/spec-1.0.schema.json` keeps `bindings`, `analytics`,
`composition`, `layers`, and `describe`. Do not delete those slots or the
`select.where` and `NON_CANONICAL_CONTROL_REF` checks that pin them. A
populated slot that nothing executes must be reported in diagnostics, not
dropped and not accepted in silence.

## `control-plane-graph` (`CGV-CC-8`)
`GraphView` stays a strict superset of `control-plane-graph` 0.1.0.
`locator` is optional. Consume ASA, CSI, and OWL as given. Do not sniff
entity types from field names. A missing analyzer bundle fails loudly.

## Verify before done
```sh
crates/check.sh
npm run typecheck && npm run build && npm test
```

`crates/check.sh` is the Rust-core CI job: format, clippy, native tests,
the three builds, shared cases, `@cgv/core`, `@cgv/react`, and the backend.
The npm command is the TypeScript job, which then checks the tarballs with
`node scripts/check-packs.mjs`. A change inside `crates/` is covered by
`crates/check.sh` alone. For a backend change outside that script, also
run `uv run ruff check src tests demo && uv run mypy src` from `services/backend`.
