# Security policy

## Supported versions

This project is pre-1.0. Fixes are made on `main` only; there are no maintenance branches.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on this repository's **Security** tab, choose **Report a
vulnerability**. Include:

- what the problem is and what it lets someone do,
- the smallest input that shows it (a spec, an ontology, a graph view, or a request),
- the commit you reproduced it on.

You should hear back within 7 days.

## What is in scope

- The contract core (`crates/`): a spec, ontology, graph or query result that makes it crash,
  hang, or use memory without bound. The WebAssembly build aborts on a panic, so a crash there
  takes the host page's graph with it.
- The backend (`services/backend`): anything that lets a request to any of its
  [endpoints](services/backend/README.md#over-http) read, write or run something it should not,
  such as a source that the host's `backend_for` does not list, or a value that changes the query
  it is put into.
- What the reader may not see: a withheld source's name, a masked value, or a collection name or
  document id that reaches the graph or an error's `message`. A citation can name collections if the
  host asked for that (`cite_aql`), or if a data fabric gives them.
- The canvas (`packages/react`): a label or attribute value that is drawn as markup or script
  instead of text.

## What is not

- A page that embeds the canvas and sends no `'wasm-unsafe-eval'` in its content security
  policy: the core will not load there, by design.
- The ready servers (`adapters/*/server.py`) have no sign-in. They are for one's own machine, and
  answer only requests that name it. Getting past that check is in scope.
