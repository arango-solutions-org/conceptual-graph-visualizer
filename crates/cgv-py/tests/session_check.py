"""The session and the column answer, through the Python extension: a repaint on an open
graph must equal a fresh one-call answer."""
import json
import sys
from pathlib import Path

import cgv_core_rs

vectors = Path(__file__).resolve().parents[2] / "cgv-core/tests/vectors"
cases = json.loads((vectors / "cases.json").read_text(encoding="utf-8"))
fixture = next(c for c in cases if c["op"] == "resolveVisualState")["input"]


def call(op: str, payload: dict) -> dict:
    return json.loads(cgv_core_rs.call(op, json.dumps(payload, ensure_ascii=False)))


def fresh(spec: dict, **extra) -> dict:
    answer = call("resolveColumns", {"spec": spec, "view": fixture["view"], "ontology": fixture["ontology"], **extra})
    for key in ("nodeOrder", "edgeOrder", "droppedEdges"):
        answer["ok"].pop(key)
    return answer


handle = call("openGraph", {"view": fixture["view"], "ontology": fixture["ontology"]})["ok"]["handle"]
checks = [
    call("resolveGraph", {"handle": handle, "spec": fixture["spec"]}) == fresh(fixture["spec"]),
    call("resolveGraph", {"handle": handle, "spec": fixture["spec"], "theme": "light"}) == fresh(fixture["spec"], theme="light"),
    call("resolveGraph", {"handle": handle, "spec": fixture["spec"]}) == fresh(fixture["spec"]),
    call("closeGraph", {"handle": handle})["ok"] is True,
    "error" in call("resolveGraph", {"handle": handle, "spec": fixture["spec"]}),
]
print(f"python extension, session and columns: {sum(checks)} of {len(checks)} checks pass")
sys.exit(0 if all(checks) else 1)
