#!/usr/bin/env bash
# Every check CI runs on the Rust contract core. From anywhere:  crates/check.sh
#
# Needs rustup (the compiler and the WebAssembly target come from rust-toolchain.toml),
# node >= 22, uv, and `npm ci` already done at the repository root.
# Leaves its outputs in target/check, and builds the backend's own environment
# (services/backend/.venv), which is where the Python extension is installed.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT=$ROOT/target/check
PY=$ROOT/services/backend/.venv/bin/python
VECTORS=crates/cgv-core/tests/vectors
mkdir -p "$OUT"

step() { printf '\n== %s\n' "$1"; }

step "1. Format and lint"
cargo fmt --all --check
# The extension crate needs a Python to be checked against; use the one the backend runs on.
PYO3_PYTHON=$(cd services/backend && uv python find) cargo clippy --locked --workspace --all-targets -- -D warnings

step "2. Native tests: schema checker against the reference validator, shared cases, sessions"
# cgv-py is left out: an extension module only links when maturin builds it (step 3).
cargo test --locked --workspace --exclude cgv-py

step "3. Build: WebAssembly module, Python extension, command-line tool"
cargo build --locked -p cgv-wasm --target wasm32-unknown-unknown --profile wasm
WASM=target/wasm32-unknown-unknown/wasm/cgv_wasm.wasm
echo "wasm: $(wc -c <$WASM | tr -d ' ') bytes, $(gzip -9 -c $WASM | wc -c | tr -d ' ') gzipped"
# The backend depends on the extension, so syncing its environment builds it with maturin.
# --reinstall-package rebuilds it even if uv believes its copy is current.
(cd services/backend && uv sync --quiet --locked --extra dev --reinstall-package cgv-core-rs)
cargo build --locked --release -p cgv-cli

step "4. Python extension and command-line tool: shared cases"
"$PY" crates/cgv-py/tests/run_vectors.py
"$PY" crates/cgv-py/tests/session_check.py
"$PY" - "$VECTORS/cases.json" "$OUT" <<'PY'
import json, sys
cases = {c["name"]: c["input"] for c in json.load(open(sys.argv[1], encoding="utf-8"))}
for file, value in (
    ("cli-valid.json", cases["validate: valid base spec"]["spec"]),
    ("cli-invalid.json", cases["validate: id removed"]["spec"]),
    ("cli-ontology.json", cases["validate: valid base spec"]["ontology"]),
):
    json.dump(value, open(f"{sys.argv[2]}/{file}", "w", encoding="utf-8"))
PY
target/release/cgv validate "$OUT/cli-valid.json" "$OUT/cli-ontology.json" >/dev/null
if target/release/cgv validate "$OUT/cli-invalid.json" "$OUT/cli-ontology.json" >/dev/null; then
  echo "cgv validate accepted an invalid spec"
  exit 1
fi
echo "command-line tool: accepts a valid spec, exits 1 on an invalid one"

step "5. @cgv/core, the wrapper over the WebAssembly build: shared cases and its own suite"
npm test --workspace @cgv/core

step "6. @cgv/react, the canvas, which draws the shared cases"
npm test --workspace @cgv/react

step "7. The backend, which calls the extension: shared cases through its functions and its own suite"
(cd services/backend && "$PY" -m pytest -q)

printf '\nAll checks passed.\n'
