"""AST boundary test enforcing source neutrality.

Verifies zero ArangoDB imports exist anywhere in `src/cgv_backend/` outside
`src/cgv_backend/adapters/arangodb/`.
"""

from __future__ import annotations

import ast
from pathlib import Path

SRC_ROOT = Path(__file__).resolve().parents[1] / "src" / "cgv_backend"
ALLOWED_ARANGO_DIR = SRC_ROOT / "adapters" / "arangodb"
FORBIDDEN_ROOTS = ("arango", "arango_sparql", "arango_semantic_analyzer", "python_arango")


def _imported_roots(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    roots: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                roots.append(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and node.module:
            roots.append(node.module.split(".")[0])
    return roots


def test_no_arango_imports_outside_arangodb_adapter() -> None:
    py_files = list(SRC_ROOT.rglob("*.py"))
    assert py_files, "Expected Python source files under src/cgv_backend"

    violations: list[str] = []
    for file_path in py_files:
        if ALLOWED_ARANGO_DIR in file_path.parents or file_path.parent == ALLOWED_ARANGO_DIR:
            continue
        for root in _imported_roots(file_path):
            if any(root == f or root.startswith(f"{f}_") for f in FORBIDDEN_ROOTS):
                violations.append(f"{file_path.relative_to(SRC_ROOT)} imports {root}")

    assert not violations, f"Source-neutrality violations: {violations}"
