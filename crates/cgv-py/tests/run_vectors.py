"""Runs the shared cases (crates/cgv-core/tests/vectors) through the Python extension and holds
it to the recorded answers.
"""
import json
import platform
import sys
from pathlib import Path

import cgv_core_rs

vectors = Path(__file__).resolve().parents[2] / "cgv-core/tests/vectors"
cases = json.loads((vectors / "cases.json").read_text(encoding="utf-8"))
expected = json.loads((vectors / "expected.json").read_text(encoding="utf-8"))

different = 0
for case, want in zip(cases, expected, strict=True):
    raw = cgv_core_rs.call(case["op"], json.dumps(case["input"], ensure_ascii=False))
    if raw != want["answer"]:
        different += 1
        print(f"DIFFERENT: {case['name']}\n  python:   {raw[:300]}\n  expected: {want['answer'][:300]}")
print(f"python extension ({platform.python_version()}, {platform.machine()}): "
      f"{len(cases) - different} of {len(cases)} answers byte-identical to expected.json")
sys.exit(1 if different else 0)
