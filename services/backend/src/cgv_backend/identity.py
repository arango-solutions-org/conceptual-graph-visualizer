"""Conceptual identity minting and canonical ordering.

Mints layout-invariant conceptual node IDs from root class + declared identity keys
(supporting composite keys and multi-tenant scoping) with RFC 3986 percent-encoding,
falling back cleanly to explicit ephemeral IDs when identity keys are absent or null.

The rules live in the Rust contract core, so the browser and the backend mint the same ids.
These are the typed calls.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from cgv_backend._core import call
from cgv_backend.protocol import GraphView, IdentityKind, OntologyModel


def find_root_class(ontology: OntologyModel, class_iri: str) -> str:
    """Walks subclass edges to find the canonical root class IRI for identity stability.

    For DAG multiple inheritance, deterministically selects the smallest reachable root class
    (by Unicode code point) so that an instance's conceptual ID stays invariant across
    `CLASS_PER_COLLECTION`, `MULTI_LABEL`, and `DISCRIMINATOR` physical layouts.
    """
    edges = [
        {"subClass": e.sub_class, "superClass": e.super_class} for e in ontology.sub_class_edges
    ]
    root: str = call("findRootClass", {"subClassEdges": edges, "classIri": class_iri})
    return root


def mint_conceptual_id(
    root_class: str,
    identity_keys: Sequence[str],
    attributes: Mapping[str, Any],
    *,
    tenant_id: str | None = None,
    ephemeral_seed: str | None = None,
) -> tuple[str, IdentityKind]:
    """Mints a conceptual node URN invariant across physical ArangoDB layouts.

    - Supports single and composite identity keys in declared ontology order.
    - Scopes by `tenant_id` when multi-tenant isolation is active.
    - Never mints a canonical ID from a missing/null key; falls back to `identityKind="ephemeral"`.
    """
    out = call(
        "mintConceptualId",
        {
            "rootClass": root_class,
            "identityKeys": list(identity_keys),
            "attributes": dict(attributes),
            "tenantId": tenant_id,
            "ephemeralSeed": ephemeral_seed,
        },
    )
    return out["id"], out["identityKind"]


def mint_conceptual_edge_id(
    property_iri: str,
    source_id: str,
    target_id: str,
    discriminator: str | None = None,
) -> str:
    """Mints a layout-invariant conceptual edge URN from property IRI and conceptual endpoints."""
    edge_id: str = call(
        "mintConceptualEdgeId",
        {
            "propertyIri": property_iri,
            "sourceId": source_id,
            "targetId": target_id,
            "discriminator": discriminator,
        },
    )
    return edge_id


def canonicalize_graph_view(view: GraphView) -> GraphView:
    """Returns a canonically sorted GraphView (nodes by id, edges by (id, source, target))
    with dangling edges removed.

    Only ids cross into the core; the node and edge objects are reordered here.
    """
    order = call(
        "canonicalOrder",
        {
            "nodes": [n.id for n in view.nodes],
            "edges": [[e.id, e.source, e.target] for e in view.edges],
        },
    )
    return GraphView(
        nodes=[view.nodes[i] for i in order["nodeOrder"]],
        edges=[view.edges[i] for i in order["edgeOrder"]],
        meta=view.meta,
    )
