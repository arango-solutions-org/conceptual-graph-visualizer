"""Tests for conceptual identity minting (composite keys, multi-tenant, root-class stability, ephemeral)."""

from __future__ import annotations

from cgv_backend.identity import (
    canonicalize_graph_view,
    find_root_class,
    mint_conceptual_edge_id,
    mint_conceptual_id,
)
from cgv_backend.protocol import (
    ClassDef,
    GraphEdge,
    GraphNode,
    GraphView,
    OntologyModel,
    OntologyRef,
    SubClassEdge,
)


def _sample_ontology() -> OntologyModel:
    return OntologyModel(
        ref=OntologyRef(system="aoe", ontology_id="account-taxonomy", version="v1.0.0"),
        classes=[
            ClassDef(iri="Account", label="Account"),
            ClassDef(iri="CustomerAccount", label="Customer"),
            ClassDef(iri="TierOneCustomer", label="Tier One"),
        ],
        subClassEdges=[
            SubClassEdge(subClass="CustomerAccount", superClass="Account", confidence=1.0),
            SubClassEdge(subClass="TierOneCustomer", superClass="CustomerAccount", confidence=1.0),
        ],
    )


def test_root_class_stability_across_subclass_depth() -> None:
    ont = _sample_ontology()
    assert find_root_class(ont, "Account") == "Account"
    assert find_root_class(ont, "CustomerAccount") == "Account"
    assert find_root_class(ont, "TierOneCustomer") == "Account"


def test_composite_key_and_rfc3986_encoding() -> None:
    id1, kind1 = mint_conceptual_id(
        "Account",
        ["region", "accountNo"],
        {"region": "us/west", "accountNo": "A&B=1"},
    )
    assert kind1 == "canonical"
    assert id1 == "urn:cgv:Account:region=us%2Fwest&accountNo=A%26B%3D1"


def test_multi_tenant_scoping_prevents_collision() -> None:
    id_a, kind_a = mint_conceptual_id(
        "Account", ["accountNo"], {"accountNo": "42"}, tenant_id="tenant-a"
    )
    id_b, kind_b = mint_conceptual_id(
        "Account", ["accountNo"], {"accountNo": "42"}, tenant_id="tenant-b"
    )
    assert kind_a == "canonical" and kind_b == "canonical"
    assert id_a != id_b
    assert "tenant=tenant-a" in id_a
    assert "tenant=tenant-b" in id_b


def test_missing_or_null_key_falls_back_to_ephemeral() -> None:
    cid, kind = mint_conceptual_id(
        "Account", ["region", "accountNo"], {"region": "us", "accountNo": None}
    )
    assert kind == "ephemeral"
    assert ":ephemeral=" in cid


def test_canonicalize_sorts_and_drops_dangling_edges() -> None:
    n1 = GraphNode(id="urn:cgv:Account:id=2", label="Two")
    n2 = GraphNode(id="urn:cgv:Account:id=1", label="One")
    e_ok = GraphEdge(
        id=mint_conceptual_edge_id("transfersTo", n2.id, n1.id),
        source=n2.id,
        target=n1.id,
        property="transfersTo",
    )
    e_bad = GraphEdge(
        id="urn:cgv:edge:dangling",
        source=n2.id,
        target="urn:cgv:Account:id=999",
    )
    canon = canonicalize_graph_view(GraphView(nodes=[n1, n2], edges=[e_bad, e_ok]))
    assert [n.id for n in canon.nodes] == ["urn:cgv:Account:id=1", "urn:cgv:Account:id=2"]
    assert [e.id for e in canon.edges] == [e_ok.id]
