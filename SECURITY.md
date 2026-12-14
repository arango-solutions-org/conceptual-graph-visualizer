# Security policy

## Supported versions

This project is pre-1.0. Fixes are made on `master` only; there are no maintenance branches.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on this repository's **Security** tab, choose **Report a
vulnerability**. Include:

- what the problem is and what it lets someone do,
- the smallest input that shows it (a spec, an ontology, a graph view, or a request),
- the commit you reproduced it on.

You should hear back within 7 days.

## What is in scope

- The contract core (`crates/`): a spec, ontology or graph that makes the validator or the
  resolver crash, hang, or use memory without bound. The WebAssembly build aborts on a panic,
  so a crash there takes the host page's graph with it.
- The backend (`services/backend`): anything that lets a request to `/api/v1/spec/validate`
  read, write or run something it should not.
- The canvas (`packages/react`): a label or attribute value that is drawn as markup or script
  instead of text.

## What is not

- A page that embeds the canvas and sends no `'wasm-unsafe-eval'` in its content security
  policy: the core will not load there, by design.
