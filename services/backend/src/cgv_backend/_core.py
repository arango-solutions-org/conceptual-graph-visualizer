"""The one place the backend crosses into the Rust contract core (`crates/cgv-core`).

The core has a single entry point: an operation name and a JSON document in, a JSON document
out. `cgv_core_rs` is the Python extension built from it (`crates/cgv-py`).
"""

from __future__ import annotations

import json
import math
from typing import Any

import cgv_core_rs


def _finite(value: Any) -> Any:
    """`value` with every NaN and infinity replaced by None."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: _finite(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_finite(item) for item in value]
    return value


def _to_json(payload: dict[str, Any]) -> str:
    try:
        return json.dumps(payload, ensure_ascii=False, allow_nan=False)
    except ValueError:
        # NaN and the infinities are not JSON. Send null in their place, as JSON.stringify does
        # in the browser, so the core sees the same input from both surfaces.
        return json.dumps(_finite(payload), ensure_ascii=False, allow_nan=False)


def call(op: str, payload: dict[str, Any]) -> Any:
    """Runs one core operation and returns its answer, or raises what the core reported.

    The input crosses as JSON, so it must be made of JSON values. A `NaN` or an infinity
    arrives as `null`; anything else that is not JSON raises `TypeError`.
    """
    answer = json.loads(cgv_core_rs.call(op, _to_json(payload)))
    if "error" in answer:
        raise ValueError(f"cgv-core {op}: {answer['error']}")
    return answer["ok"]


def core_version() -> str:
    """Version of the Rust core inside the installed extension."""
    version: str = call("version", {})
    return version
