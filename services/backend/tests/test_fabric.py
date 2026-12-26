"""The fabric adapter over a stand-in: what it asks, what it draws, and where it stops."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from crm import ACCOUNTS, CATALOG, CONTACTS, CRM, DOCUMENTS, NS, PARENTS, XSD, Fabric
from fastapi.testclient import TestClient

from cgv_backend.adapters.fabric import CdfFederationAdapter, FabricService, FabricSource
from cgv_backend.adapters.fabric.catalog import Schema, read_catalog
from cgv_backend.adapters.fabric.questions import Question
from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    EntityLocator,
    ExpandRequest,
    GraphView,
    LoadRequest,
    OntologyRef,
    SourceRef,
)

REF = SourceRef(
    backendKind="cdf",
    sourceId="fabric",
    displayName="Fabric",
    ontologyRef=OntologyRef(system="cdf", ontology_id="crm", version="1"),
)
LIMITS = [1, 2, 3, 5, 9, 14, 24, 25, 100]


def adapter(fabric: Fabric, ref: SourceRef = REF) -> CdfFederationAdapter:
    return CdfFederationAdapter([FabricSource(ref, FabricService(fabric.client()))])


def refusal(ask: Callable[[], Any]) -> BackendError:
    with pytest.raises(BackendError) as raised:
        ask()
    return raised.value


def account(key: str, source: str = CRM) -> EntityLocator:
    return EntityLocator(classIri=NS + "Account", keys={NS + "accountId": key}, sourceId=source)


def names(view: GraphView) -> dict[str, str]:
    """A short name for each node: an account's key, a document's number, a contact's name."""
    out = {}
    for node in view.nodes:
        given = node.attributes or {}
        kind = (node.primary_class or "").removeprefix(NS)
        by = {"Account": "accountId", "Document": "number", "Contact": "fullName"}[kind]
        out[node.id] = str(given[NS + by])
    return out


def related(view: GraphView) -> set[tuple[str, str, str]]:
    called = names(view)
    return {
        (called[e.source], (e.property or "").removeprefix(NS), called[e.target])
        for e in view.edges
    }


ALL = (
    {(child, "parent", parent) for child, parent in PARENTS.items()}
    | {(f"Contact {key}", "accountId", account) for key, account in CONTACTS if account}
    | {(str(number), "about", account) for number, account in DOCUMENTS}
)


# The catalog.


def test_the_ontology_is_what_the_catalog_says() -> None:
    ontology = adapter(Fabric()).get_ontology(REF)
    classes = {c.label: c for c in ontology.classes}
    assert classes.keys() == {"Account", "Contact", "Document", "Party"}
    assert classes["Account"].key_fields == [NS + "accountId"]
    assert classes["Contact"].key_fields is None
    assert classes["Party"].abstract
    assert {(e.sub_class, e.super_class) for e in ontology.sub_class_edges} == {
        (NS + "Account", NS + "Party"),
        (NS + "Contact", NS + "Party"),
    }
    held = {p.label: p for p in ontology.properties}
    assert held["about"].kind == "object" and held["about"].range == [NS + "Account"]
    # One source gives its datatype and the other does not.
    assert held["accountId"].range == [] and held["name"].range == [XSD + "string"]


@pytest.mark.parametrize("catalog", [{}, {"conceptBase": NS, "sources": [{}]}])
def test_a_catalog_that_cannot_be_read(catalog: dict[str, Any]) -> None:
    fabric = Fabric()
    fabric.catalog = catalog
    assert refusal(lambda: adapter(fabric).get_ontology(REF)).code == "SOURCE_UNREADABLE"


def test_a_fabric_without_a_catalog() -> None:
    client = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(404)), base_url="http://fabric"
    )
    source = FabricSource(REF, FabricService(client))
    assert refusal(lambda: CdfFederationAdapter([source]).get_ontology(REF)).code == "NO_ONTOLOGY"


def test_the_catalog_is_read_once_until_it_changes() -> None:
    fabric = Fabric()
    asked = adapter(fabric)
    asked.load_subgraph(REF, LoadRequest())
    asked.load_subgraph(REF, LoadRequest())
    assert fabric.catalogs == 1
    fabric.catalog = CATALOG | {"contentHash": "two"}
    asked.load_subgraph(REF, LoadRequest())
    asked.load_subgraph(REF, LoadRequest())
    assert fabric.catalogs == 2


def test_the_catalog_is_read_again_after_a_refusal() -> None:
    fabric = Fabric()
    asked = adapter(fabric)
    fabric.answers["SELECT"] = httpx.Response(422, json={"detail": "no such concept"})
    assert refusal(lambda: asked.load_subgraph(REF, LoadRequest())).code == "SOURCE_REFUSED"
    fabric.answers.clear()
    assert asked.load_subgraph(REF, LoadRequest()).nodes
    assert fabric.catalogs == 2


# Loading.


def test_everything() -> None:
    fabric = Fabric()
    view = adapter(fabric).load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == len(ACCOUNTS) + len(CONTACTS) + len(DOCUMENTS)
    # The contact of no account is there as well.
    assert "Contact c4" in names(view).values()
    assert related(view) == ALL
    assert all(edge.synthetic for edge in view.edges)
    assert view.meta and not view.meta.truncated and not view.meta.partial


@pytest.mark.parametrize("limit", LIMITS)
def test_within_a_limit_all_that_relates_the_nodes_is_there(limit: int) -> None:
    fabric = Fabric()
    view = adapter(fabric).load_subgraph(REF, LoadRequest(limit=limit))
    assert len(view.nodes) == min(limit, 25)
    shown = set(names(view).values())
    assert related(view) == {e for e in ALL if e[0] in shown and e[2] in shown}
    assert (view.meta is not None and view.meta.truncated is not None) == (limit < 25)
    assert view == adapter(fabric).load_subgraph(REF, LoadRequest(limit=limit))


def test_no_class_crowds_out_another() -> None:
    view = adapter(Fabric()).load_subgraph(REF, LoadRequest(limit=9))
    classes = [node.primary_class for node in view.nodes]
    assert {classes.count(NS + c) for c in ("Account", "Contact", "Document")} == {3}


def test_a_class_stands_for_those_below_it() -> None:
    view = adapter(Fabric()).load_subgraph(REF, LoadRequest(classIris=[NS + "Party"]))
    assert len(view.nodes) == len(ACCOUNTS) + len(CONTACTS)


def test_no_classes_is_an_empty_graph() -> None:
    fabric = Fabric()
    assert adapter(fabric).load_subgraph(REF, LoadRequest(classIris=[])).nodes == []
    assert fabric.asked == []


def test_a_question_that_is_refused_leaves_the_others() -> None:
    fabric = Fabric()
    fabric.answers[f"?a a <{NS}Document>"] = httpx.Response(422, json={"detail": "no"})
    view: Any = adapter(fabric).load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == len(ACCOUNTS) + len(CONTACTS)
    assert view.meta.partial and view.report.unavailable == [NS + "Document"]


def test_a_refusal_in_an_answer_is_told() -> None:
    fabric = Fabric()
    fabric.answers["SELECT"] = {"status": "refused", "refusal_reason": "Not for you."}
    view = adapter(fabric).load_subgraph(REF, LoadRequest())
    assert view.nodes == [] and view.meta and view.meta.refusal
    assert view.meta.refusal.message == "Not for you."


@pytest.mark.parametrize(("status", "code"), [(500, "SOURCE_FAILED"), (429, "RATE_LIMITED")])
def test_a_failure_ends_the_request(status: int, code: str) -> None:
    fabric = Fabric()
    fabric.answers[f"<{NS}Document>"] = httpx.Response(status, text="secret_table")
    error = refusal(lambda: adapter(fabric).load_subgraph(REF, LoadRequest()))
    assert error.code == code and "secret_table" not in str(error)


# The classes.


def test_the_classes_with_their_counts_and_relationships() -> None:
    fabric = Fabric()
    fabric.answers[f"?a a <{NS}Contact>"] = httpx.Response(422, json={"detail": "no"})
    view = adapter(fabric).load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    counts = {n.label: (n.attributes or {}).get("instanceCount") for n in view.nodes}
    assert counts["Account"] == 8 and counts["Document"] == 12
    # Not known, which is not none.
    assert counts["Contact"] is None
    ends = {
        (e.source.removeprefix(NS), e.target.removeprefix(NS)) for e in view.edges if e.synthetic
    }
    assert ends == {("Account", "Account"), ("Contact", "Account"), ("Document", "Account")}


# Expanding.


def test_the_neighbours_of_a_node() -> None:
    view = adapter(Fabric()).expand_nodes(REF, ExpandRequest(seeds=[account("A-1")]))
    assert related(view) == {e for e in ALL if "A-1" in (e[0], e[2])}


@pytest.mark.parametrize(
    ("direction", "found"), [("out", {("A-1", "parent", "A-0")}), ("in", None)]
)
def test_one_direction(direction: Any, found: set[tuple[str, str, str]] | None) -> None:
    request = ExpandRequest(seeds=[account("A-1", "fabric")], direction=direction)
    want = {e for e in ALL if e[2] == "A-1"} if found is None else found
    assert related(adapter(Fabric()).expand_nodes(REF, request)) == want


def test_one_relationship_over_two_hops() -> None:
    request = ExpandRequest(seeds=[account("A-0")], hops=2, propertyIris=[NS + "parent"])
    view = adapter(Fabric()).expand_nodes(REF, request)
    assert set(names(view).values()) == {"A-0", "A-1", "A-2", "A-3"}


@pytest.mark.parametrize("limit", [1, 2, 4])
def test_past_the_limit_the_node_itself_stays(limit: int) -> None:
    request = ExpandRequest(seeds=[account("A-1")], hops=2, limit=limit)
    view = adapter(Fabric()).expand_nodes(REF, request)
    assert "A-1" in names(view).values() and len(view.nodes) == limit + 1
    assert view.meta and view.meta.truncated


def test_what_loading_gave_can_be_expanded() -> None:
    asked = adapter(Fabric())
    loaded = asked.load_subgraph(REF, LoadRequest())
    for node in loaded.nodes:
        if node.locator is None or node.primary_class == NS + "Contact":
            continue
        view = asked.expand_nodes(REF, ExpandRequest(seeds=[node.locator], seedIds=[node.id]))
        assert node.id in {n.id for n in view.nodes}
        name = names(loaded)[node.id]
        assert related(view) == {e for e in ALL if name in (e[0], e[2])}


@pytest.mark.parametrize(
    ("request_", "code"),
    [
        (ExpandRequest(seeds=[account("A-99")]), "NODE_NOT_FOUND"),
        (ExpandRequest(seeds=[account("A-1", "elsewhere")]), "BAD_LOCATOR"),
        (ExpandRequest(seeds=[EntityLocator(classIri=NS + "Contact", keys={})]), "BAD_LOCATOR"),
        (ExpandRequest(seeds=[EntityLocator(classIri=NS + "No", keys={})]), "UNKNOWN_CLASS"),
        (ExpandRequest(seeds=[account("A-1")], seedIds=["other"]), "SEED_WITHOUT_LOCATOR"),
        (ExpandRequest(seeds=[account("A-1")], propertyIris=[NS + "no"]), "UNKNOWN_PROPERTY"),
        (ExpandRequest(seeds=[account("A-1")], orderBy="weight"), "ORDER_BY_UNSUPPORTED"),
    ],
)
def test_an_expansion_that_cannot_be(request_: ExpandRequest, code: str) -> None:
    assert refusal(lambda: adapter(Fabric()).expand_nodes(REF, request_)).code == code


def test_a_source_that_is_down_is_named() -> None:
    fabric = Fabric()
    down = {"status": "refused", "refusal_reason": "no ?a0", "failed_sources": [CRM]}
    for name in ("Account", "Contact"):
        fabric.answers[f"<{NS}{name}>"] = down
    asked = adapter(fabric)
    grown = asked.expand_nodes(REF, ExpandRequest(seeds=[account("A-1")]))
    # Not that the node is gone, nor why a question that the reader did not ask was refused.
    assert grown.nodes == []
    views = [grown, asked.load_subgraph(REF, LoadRequest())]
    assert len(views[1].nodes) == len(DOCUMENTS)
    views.append(asked.load_subgraph(REF, LoadRequest(abstractionLevel="classSummary")))
    for view in views:
        assert view.meta and view.meta.partial and view.meta.refusal is None
        assert view.meta.failed_sources == [CRM]


# Questions.


def test_a_question_is_asked_with_the_keys_it_lacks() -> None:
    fabric = Fabric()
    sparql = f"""PREFIX c: <{NS}>
        SELECT ?name ?title WHERE {{ ?a a c:Account ; c:name ?name ; c:accountId ?k .
        ?d a c:Document ; c:title ?title ; c:accountId ?k . }}"""
    view = adapter(fabric).execute_query(REF, "sparql", sparql, {})
    assert len(view.nodes) == 4 + 12 and len(view.edges) == 12
    cut = adapter(fabric).execute_query(REF, "sparql", sparql, {}, limit=5)
    assert len(cut.nodes) == 5 and cut.meta and cut.meta.truncated


def test_a_question_that_cannot_be_drawn_is_not_asked() -> None:
    fabric = Fabric()
    sparql = f"SELECT ?k {{ {{ ?a <{NS}name> ?k }} UNION {{ ?b <{NS}title> ?k }} }}"
    view = adapter(fabric).execute_query(REF, "sparql", sparql, {})
    assert view.meta and view.meta.refusal and fabric.asked == []


def test_a_question_in_words() -> None:
    fabric = Fabric()
    asked = adapter(fabric)
    error = refusal(lambda: asked.ask_question(REF, "Which accounts?"))
    assert (error.code, error.message) == ("NOT_UNDERSTOOD", "This cannot be answered.")
    fabric.sparql = f"SELECT ?n WHERE {{ ?a a <{NS}Account> ; <{NS}name> ?n . }}"
    assert len(asked.ask_question(REF, "Which accounts?").nodes) == 8


def test_what_it_does_not_do() -> None:
    asked = adapter(Fabric())
    assert asked.supported_query_languages() == ["sparql"] and asked.list_actions(REF) == []
    assert refusal(lambda: asked.execute_query(REF, "aql", "", {})).code == "UNSUPPORTED_LANGUAGE"
    given = refusal(lambda: asked.execute_query(REF, "sparql", "", {"a": 1}))
    assert given.code == "UNSUPPORTED_PARAMS"
    assert refusal(lambda: asked.execute_action(REF, "x", [])).code == "UNKNOWN_ACTION"
    other = REF.model_copy(update={"source_id": "other"})
    assert refusal(lambda: asked.get_ontology(other)).code == "UNKNOWN_SOURCE"


def test_a_value_stays_inside_its_quotes() -> None:
    catalog = {**CATALOG, "sources": [dict(CATALOG["sources"][0])]}
    concepts = catalog["sources"][0]["concepts"]
    sized = {"name": "size", "iri": NS + "size", "datatype": XSD + "integer", "joinKey": False}
    held = [*concepts[0]["mapping"]["properties"], sized]
    catalog["sources"][0]["concepts"] = [{**concepts[0], "mapping": {"properties": held}}]
    schema = Schema(catalog, read_catalog(catalog, REF.ontology_ref))

    def filtered(name: str, value: Any) -> str:
        question = Question(schema, NS + "Account")
        question.entity("a", NS + "Account")
        question.compare("a", NS + name, "=", value)
        return question.text(1).split("FILTER")[1].split("\n")[0]

    assert filtered("accountId", 'x" || true #') == '(?a0 = "x\\" || true #")'
    # A large number comes from a browser as text.
    assert filtered("size", "9007199254740993") == "(?a1 = 9007199254740993)"
    assert filtered("size", "nan") == '(?a1 = "nan")'
    assert filtered("size", "1) || (1 = 1") == '(?a1 = "1) || (1 = 1")'


# Over HTTP.


def test_the_ready_server(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from cgv_backend.adapters.fabric import server

    fabric = Fabric()
    made = fabric.client()
    sent: list[Any] = []

    def client(**given: Any) -> httpx.Client:
        sent.append(given)
        return made

    monkeypatch.delenv("CGV_FABRIC_URL", raising=False)
    with pytest.raises(SystemExit):
        server.from_environment()
    ontology = adapter(fabric).get_ontology(REF)
    for one in ontology.classes:
        if one.label == "Account":
            one.label_property = NS + "name"
    file = tmp_path / "ontology.json"
    file.write_text(ontology.model_dump_json(by_alias=True, exclude_none=True), encoding="utf-8")
    monkeypatch.setenv("CGV_FABRIC_URL", "http://fabric")
    monkeypatch.setenv("CGV_FABRIC_TOKEN", "secret")
    monkeypatch.setenv("CGV_ONTOLOGY", str(file))
    with monkeypatch.context() as patched:
        patched.setattr(httpx, "Client", client)
        app = server.from_environment()
    assert sent[0]["headers"] == {"Authorization": "Bearer secret"}
    api = TestClient(app, base_url="http://localhost")
    body = api.post("/api/v1/sources/fabric/load", json={"classIris": [NS + "Account"]}).json()
    assert {node["label"] for node in body["nodes"]} == {f"Company {key}" for key in ACCOUNTS}
    seed = body["nodes"][1]
    grown = api.post("/api/v1/sources/fabric/expand", json={"seeds": [seed["locator"]]})
    assert seed["id"] in {node["id"] for node in grown.json()["nodes"]}
    assert TestClient(app, base_url="http://elsewhere").get("/api/v1/sources").status_code == 400
