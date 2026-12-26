"""The fabric adapter against a running fabric. It only reads. Skipped without CGV_TEST_FABRIC_URL."""

from __future__ import annotations

import os

import httpx
import pytest
from test_fabric import REF

from cgv_backend.adapters.fabric import CdfFederationAdapter, FabricService, FabricSource
from cgv_backend.protocol import ExpandRequest, GraphView, LoadRequest

URL = os.environ.get("CGV_TEST_FABRIC_URL")
TOKEN = os.environ.get("CGV_TEST_FABRIC_TOKEN")
pytestmark = pytest.mark.skipif(not URL, reason="CGV_TEST_FABRIC_URL is not set")


@pytest.fixture(scope="module")
def fabric() -> CdfFederationAdapter:
    headers = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else None
    client = httpx.Client(base_url=URL or "", headers=headers)
    return CdfFederationAdapter([FabricSource(REF, FabricService(client))])


def whole(view: GraphView) -> None:
    ids = {node.id for node in view.nodes}
    assert all(edge.source in ids and edge.target in ids for edge in view.edges)


def test_nothing_that_is_asked_is_refused(fabric: CdfFederationAdapter) -> None:
    for limit in (3, 200):
        view = fabric.load_subgraph(REF, LoadRequest(limit=limit))
        assert 0 < len(view.nodes) <= limit
        assert getattr(view, "report").unavailable == []  # noqa: B009
        whole(view)


def test_every_class_is_counted(fabric: CdfFederationAdapter) -> None:
    view = fabric.load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    abstract = {c.iri for c in fabric.get_ontology(REF).classes if c.abstract}
    for node in view.nodes:
        assert node.id in abstract or "instanceCount" in (node.attributes or {})


def test_what_is_loaded_can_be_expanded(fabric: CdfFederationAdapter) -> None:
    view = fabric.load_subgraph(REF, LoadRequest(limit=30))
    seeds = {node.id: node.locator for node in view.nodes if node.locator and node.locator.keys}
    assert seeds
    for node_id, locator in list(seeds.items())[:5]:
        grown = fabric.expand_nodes(REF, ExpandRequest(seeds=[locator], seedIds=[node_id]))
        assert node_id in {node.id for node in grown.nodes}
        # What loading drew of this node is there as well.
        known = {e.id for e in view.edges if node_id in (e.source, e.target)}
        assert known <= {e.id for e in grown.edges}
        whole(grown)
