"""The backend's typed calls into the Rust core, held to the shared cases.

`crates/cgv-core/tests/vectors` holds the inputs every build of the core must answer the same
way and the answers recorded from the native build. These tests send each case through the
functions the backend actually uses, so the pydantic models on the way in and out are covered too.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from cgv_backend._core import call, core_version
from cgv_backend.identity import (
    canonicalize_graph_view,
    find_root_class,
    mint_conceptual_edge_id,
    mint_conceptual_id,
)
from cgv_backend.projector import (
    fabric_relations,
    project_cdf_envelope,
    project_sparql_result,
    widen_fabric_query,
)
from cgv_backend.protocol import GraphEdge, GraphNode, GraphView, OntologyModel
from cgv_backend.summary import class_summary, identity_keys
from cgv_backend.validator import load_spec_schema, validate_spec

REPO = Path(__file__).resolve().parents[3]
VECTORS = REPO / "crates" / "cgv-core" / "tests" / "vectors"
CASES: list[dict[str, Any]] = json.loads((VECTORS / "cases.json").read_text(encoding="utf-8"))
EXPECTED: list[dict[str, str]] = json.loads((VECTORS / "expected.json").read_text(encoding="utf-8"))
REF = {"system": "external", "ontology_id": "o", "version": "1"}


def _recorded(op: str) -> list[Any]:
    found = [
        pytest.param(case["input"], json.loads(want["answer"])["ok"], id=case["name"])
        for case, want in zip(CASES, EXPECTED, strict=True)
        if case["op"] == op
    ]
    assert found, f"no shared case for {op}"
    return found


def test_the_extension_is_the_core_this_repository_builds() -> None:
    assert core_version().count(".") == 2


def test_the_schema_served_is_the_one_in_packages_core() -> None:
    on_disk = json.loads(
        (REPO / "packages" / "core" / "schema" / "spec-1.0.schema.json").read_text(encoding="utf-8")
    )
    assert load_spec_schema() == on_disk


@pytest.mark.parametrize(("given", "want"), _recorded("validateSpec"))
def test_validate_spec(given: dict[str, Any], want: dict[str, Any]) -> None:
    ontology = OntologyModel.model_validate(given["ontology"]) if "ontology" in given else None
    assert validate_spec(given["spec"], ontology).model_dump(exclude_none=True) == want


@pytest.mark.parametrize(("given", "want"), _recorded("mintConceptualId"))
def test_mint_conceptual_id(given: dict[str, Any], want: dict[str, Any]) -> None:
    minted = mint_conceptual_id(
        given["rootClass"],
        given["identityKeys"],
        given["attributes"],
        tenant_id=given.get("tenantId"),
        ephemeral_seed=given.get("ephemeralSeed"),
    )
    assert minted == (want["id"], want["identityKind"])


@pytest.mark.parametrize(("given", "want"), _recorded("mintConceptualEdgeId"))
def test_mint_conceptual_edge_id(given: dict[str, Any], want: str) -> None:
    minted = mint_conceptual_edge_id(
        given["propertyIri"], given["sourceId"], given["targetId"], given.get("discriminator")
    )
    assert minted == want


@pytest.mark.parametrize(("given", "want"), _recorded("findRootClass"))
def test_find_root_class(given: dict[str, Any], want: str) -> None:
    ontology = OntologyModel.model_validate(
        {
            "ref": REF,
            "classes": [],
            "subClassEdges": [{**edge, "confidence": 1.0} for edge in given["subClassEdges"]],
            "properties": [],
        }
    )
    assert find_root_class(ontology, given["classIri"]) == want


@pytest.mark.parametrize(("given", "want"), _recorded("canonicalOrder"))
def test_canonicalize_graph_view(given: dict[str, Any], want: dict[str, Any]) -> None:
    view = GraphView(
        nodes=[
            GraphNode(id=node_id, label=str(position))
            for position, node_id in enumerate(given["nodes"])
        ],
        edges=[
            GraphEdge(id=edge_id, source=source, target=target, label=str(position))
            for position, (edge_id, source, target) in enumerate(given["edges"])
        ],
    )
    ordered = canonicalize_graph_view(view)
    # Labels carry each element's input position, so this checks which object landed where.
    assert [int(node.label) for node in ordered.nodes] == want["nodeOrder"]
    assert [int(edge.label or -1) for edge in ordered.edges] == want["edgeOrder"]
    assert len(view.edges) - len(ordered.edges) == want["droppedEdges"]


@pytest.mark.parametrize(("given", "want"), _recorded("projectSparqlResult"))
def test_project_sparql_result(given: dict[str, Any], want: dict[str, Any]) -> None:
    projection = project_sparql_result(
        OntologyModel.model_validate(given["ontology"]),
        given["result"],
        rows=given.get("rows"),
        tenant_id=given.get("tenantId"),
        source_id=given.get("sourceId"),
    )
    got = projection.model_dump(by_alias=True, exclude_unset=True)
    assert got == want


@pytest.mark.parametrize(("given", "want"), _recorded("projectCdfEnvelope"))
def test_project_cdf_envelope(given: dict[str, Any], want: dict[str, Any]) -> None:
    projection = project_cdf_envelope(
        OntologyModel.model_validate(given["ontology"]),
        given["envelopes"] if "envelopes" in given else given["envelope"],
        catalog=given.get("catalog"),
        tenant_id=given.get("tenantId"),
    )
    assert projection.model_dump(by_alias=True, exclude_unset=True) == want


@pytest.mark.parametrize(("given", "want"), _recorded("widenFabricQuery"))
def test_widen_fabric_query(given: dict[str, Any], want: dict[str, Any]) -> None:
    ontology = OntologyModel.model_validate(given["ontology"])
    more = {name: given.get(name) for name in ("catalog", "nodes")}
    wide = widen_fabric_query(ontology, given["sparql"], **more)
    assert wide.model_dump(by_alias=True) == want


@pytest.mark.parametrize(("given", "want"), _recorded("fabricRelations"))
def test_fabric_relations(given: dict[str, Any], want: list[dict[str, Any]]) -> None:
    found = fabric_relations(OntologyModel.model_validate(given["ontology"]), given.get("catalog"))
    assert [one.model_dump(by_alias=True) for one in found] == want


@pytest.mark.parametrize(("given", "want"), _recorded("identityKeys"))
def test_identity_keys(given: dict[str, Any], want: dict[str, Any]) -> None:
    rule = identity_keys(OntologyModel.model_validate(given["ontology"]), given["classIri"])
    assert rule.model_dump(by_alias=True) == want


@pytest.mark.parametrize(("given", "want"), _recorded("classSummary"))
def test_class_summary(given: dict[str, Any], want: dict[str, Any]) -> None:
    ontology = OntologyModel.model_validate(given["ontology"])
    counts = {
        (one["property"], one["source"], one["target"]): one["count"]
        for one in given.get("linkCounts", [])
    }
    summary = class_summary(ontology, given.get("classIris"), counts)
    assert summary.model_dump(by_alias=True, exclude_unset=True) == want


def test_nan_and_infinities_reach_the_core_as_null_as_they_do_from_a_browser() -> None:
    spec = next(c["input"]["spec"] for c in CASES if c["name"] == "validate: valid base spec")
    for not_json in (float("nan"), float("inf"), float("-inf")):
        broken = {**spec, "label": not_json}
        assert validate_spec(broken) == validate_spec({**spec, "label": None})
        minted = mint_conceptual_id("Account", ["k"], {"k": not_json})
        assert minted == mint_conceptual_id("Account", ["k"], {"k": None})
        assert minted[1] == "ephemeral"


def test_an_error_from_the_core_is_raised() -> None:
    with pytest.raises(ValueError, match="unknown operation"):
        call("nope", {})
