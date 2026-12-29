"""The fabric adapter over a stand-in: what it asks, what it draws, and where it stops."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from email.utils import format_datetime
from functools import partial
from itertools import pairwise
from pathlib import Path
from typing import Any

import httpx
import pytest
from crm import (
    ACCOUNTS,
    CATALOG,
    CONTACTS,
    CRM,
    DOCUMENTS,
    NS,
    PARENTS,
    XSD,
    Fabric,
    add,
    concept,
    link,
)  # fmt: skip
from fastapi.testclient import TestClient
from rdflib import Graph

from cgv_backend.adapters.fabric import CdfFederationAdapter, FabricService, FabricSource
from cgv_backend.adapters.fabric.backend import _same_order
from cgv_backend.adapters.fabric.catalog import Schema, read_catalog
from cgv_backend.adapters.fabric.questions import Question
from cgv_backend.app import create_app
from cgv_backend.errors import BackendError
from cgv_backend.projector import FabricProjection, project_cdf_envelope
from cgv_backend.protocol import (
    EntityLocator,
    ExpandRequest,
    GraphView,
    LoadRequest,
    OntologyRef,
    PropertyDef,
    SourceRef,
    SubClassEdge,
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
    # That both are parties does not make an account and a contact with one number the same.
    assert ontology.sub_class_edges == []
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
    below = {e.source.removeprefix(NS) for e in view.edges if e.target == NS + "Party"}
    assert below == {"Account", "Contact"}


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
    before = len(fabric.asked)
    assert asked.translate_question(REF, "Which accounts?").query == fabric.sparql
    assert len(fabric.asked) == before


def test_the_words_that_a_query_leaves_out_are_told() -> None:
    fabric = Fabric()
    fabric.sparql = f"SELECT ?n WHERE {{ ?a a <{NS}Account> ; <{NS}name> ?n . }}"
    for said, unmatched in ((["berlin", 7], ["berlin"]), ([], []), (None, []), ("berlin", [])):
        fabric.unmatched = said
        asked = adapter(fabric)
        assert asked.translate_question(REF, "Which in Berlin?").unmatched == unmatched
        view = asked.ask_question(REF, "Which in Berlin?")
        assert isinstance(view, FabricProjection) and view.report.unmatched == unmatched
    fabric.sparql = f"SELECT ?k {{ {{ ?a <{NS}name> ?k }} UNION {{ ?b <{NS}title> ?k }} }}"
    fabric.unmatched = ["berlin"]
    view = adapter(fabric).ask_question(REF, "Which in Berlin?")
    assert isinstance(view, FabricProjection) and view.report.unmatched == ["berlin"]
    assert view.nodes == [] and view.meta and view.meta.refusal


def test_a_translation_without_enough_time_is_no_misunderstanding() -> None:
    fabric = Fabric()
    fabric.error = "Ask again with a later deadline (X-CDF-Deadline)."
    error = refusal(lambda: adapter(fabric).translate_question(REF, "Which accounts?"))
    assert error.code == "TIMEOUT" and "X-CDF" not in error.message


def test_the_fabric_is_told_how_long_it_may_work() -> None:
    fabric = Fabric()
    service = FabricService(fabric.client())
    works = timedelta(seconds=58)
    before = datetime.now(UTC)
    service.federate("SELECT ?a WHERE { ?a ?b ?c } LIMIT 1", 60_000)
    until = datetime.fromisoformat(fabric.deadlines[-1] or "")
    assert before + works <= until <= datetime.now(UTC) + works
    # Its own limit is long enough.
    service.federate("SELECT ?a WHERE { ?a ?b ?c } LIMIT 1", 15_000)
    assert fabric.deadlines[-1] is None


@pytest.mark.parametrize(
    ("ahead", "more", "counted"),
    [(45, {}, 45), (-300, {}, -300), (0, {}, 0), (-300, {"Age": "300"}, 0), (None, {}, 0)],
)
def test_the_fabrics_clock_is_allowed_for(
    ahead: int | None, more: dict[str, str], counted: int
) -> None:
    fabric = Fabric()
    service = FabricService(fabric.client())
    made = (
        "then" if ahead is None else format_datetime(datetime.now(UTC) + timedelta(seconds=ahead))
    )
    fabric.headers = {"Date": made, **more}
    service.catalog(15_000)
    before = datetime.now(UTC)
    service.catalog(60_000)
    until = datetime.fromisoformat(fabric.deadlines[-1] or "")
    assert abs(until - before - timedelta(seconds=58 + counted)) < timedelta(seconds=2)


def test_a_date_that_is_no_time_is_ignored() -> None:
    fabric = Fabric()
    service = FabricService(fabric.client())
    fabric.headers = {"Date": "Fri, 31 Dec 9999 23:59:59 GMT"}
    service.catalog(60_000)
    service.catalog(60_000)
    until = datetime.fromisoformat(fabric.deadlines[-1] or "")
    assert until <= datetime.now(UTC) + timedelta(seconds=58)


@pytest.mark.parametrize(
    ("known", "dated", "ahead"),
    [
        # It was asked for 20 seconds ago. The clock is right, whether it was dated then or now.
        (0, -20, 0),
        (0, 0, 0),
        # What is known stays, unless it is no longer possible.
        (45, 25, 45),
        (0, 25, 25),
        (-300, -20, -20),
        # Then it is the least that it can be. More could be too much.
        (300, 0, 0),
        (0, -300, -300),
        (45, 90_000, 45),
    ],
)
def test_a_slow_answer_says_less_of_the_time(known: int, dated: int, ahead: int) -> None:
    service = FabricService(Fabric().client())
    now = datetime.now(UTC)
    service._ahead = timedelta(seconds=known)
    date_ = format_datetime(now + timedelta(seconds=dated))
    service._heard(httpx.Response(200, headers={"Date": date_}), time.monotonic() - 20)
    assert abs(service._ahead - timedelta(seconds=ahead)) < timedelta(seconds=1.5)


def test_a_fabric_that_takes_no_such_deadline_keeps_its_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fabric = Fabric()
    fabric.takes_deadlines = False
    request_ = LoadRequest(limit=5, timeoutMs=60_000)
    assert len(adapter(fabric).load_subgraph(REF, request_).nodes) == 5
    # The first request, for the catalog, is asked again without. The others are not asked twice.
    assert fabric.deadlines[0] is not None and set(fabric.deadlines[1:]) == {None}
    # Not for good.
    monkeypatch.setattr("cgv_backend.adapters.fabric.service.UNTOLD_S", 0)
    fabric.deadlines.clear()
    service = FabricService(fabric.client())
    service.catalog(60_000)
    fabric.takes_deadlines = True
    service.catalog(60_000)
    assert [told is not None for told in fabric.deadlines] == [True, False, True]
    refused = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(400)), base_url="http://fabric"
    )
    error = refusal(lambda: FabricService(refused).federate("SELECT", 60_000))
    assert error.code == "SOURCE_REFUSED"


def test_a_query_that_the_fabric_refuses_says_why() -> None:
    fabric = Fabric()
    sparql = f"SELECT ?a WHERE {{ ?a a <{NS}Account> . ?a <{NS}nope> ?n . }}"
    error = refusal(lambda: adapter(fabric).execute_query(REF, "sparql", sparql, {}))
    assert error.code == "BAD_QUERY" and error.message.endswith(f"unmapped property {NS}nope")
    for unsaid in (
        httpx.Response(422, text="<html>"),
        httpx.Response(422, json={"detail": [1]}),
        # Not about the query, but about where or by whom it is asked.
        httpx.Response(403, json={"detail": "not permitted"}),
        httpx.Response(404, json={"detail": "Not Found"}),
    ):
        fabric.answers = {"SELECT": unsaid}
        error = refusal(lambda: adapter(fabric).execute_query(REF, "sparql", sparql, {}))
        assert (error.code, error.message) == ("SOURCE_REFUSED", "The source refused the query.")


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


# Other catalogs.


def made_up(
    sources: list[tuple[str, dict[str, dict[str, str | None]], dict[str, str]]],
    links: Iterable[dict[str, str]] = (),
    parent: tuple[str, ...] = (),
) -> tuple[Fabric, Graph]:
    """A fabric with these classes per source, and their keys."""
    records = Graph()
    catalog = {
        "conceptBase": NS,
        "contentHash": "one",
        "sources": [
            {
                "sourceId": source,
                "uniqueConstraints": {name: [[key]] for name, key in keys.items()},
                "concepts": [concept(name, held, None) for name, held in classes.items()],
            }
            for source, classes, keys in sources
        ],
        "parents": [
            {
                "name": "Customer",
                "iri": NS + "Customer",
                "contributors": [{"concept": name} for name in parent],
            }
        ]
        if parent
        else [],
        "links": list(links),
    }
    return Fabric(catalog, records), records


def two_sources() -> Fabric:
    held: dict[str, str | None] = {"id": "string"}
    order: dict[str, str | None] = {"id": "string", "of": "string"}
    fabric, records = made_up(
        [
            ("a:one", {"Buyer": held, "Order": order}, {"Buyer": "id", "Order": "id"}),
            ("b:two", {"Caller": held, "Call": order}, {"Caller": "id", "Call": "id"}),
        ],
        [link("placed", "Order", "of", "Buyer", "id"), link("made", "Call", "of", "Caller", "id")],
        ("Buyer", "Caller"),
    )
    add(records, "Buyer", "7", id="C-7")
    add(records, "Caller", "7", id="C-7")
    add(records, "Order", "1", id="O-1", of="C-7")
    add(records, "Call", "1", id="P-1", of="C-7")
    return fabric


def test_the_same_key_in_two_sources_is_two_entities() -> None:
    view = adapter(two_sources()).load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == 4 and len(view.edges) == 2


def test_one_entity_that_two_sources_have_is_expanded_in_both() -> None:
    fabric = two_sources()
    ontology = adapter(fabric).get_ontology(REF)
    same = [SubClassEdge(subClass=NS + c, superClass=NS + "Customer") for c in ("Buyer", "Caller")]
    ontology = ontology.model_copy(update={"sub_class_edges": same})
    asked = CdfFederationAdapter([FabricSource(REF, FabricService(fabric.client()), ontology)])
    view = asked.load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == 3 and len(view.edges) == 2
    [seed] = [n for n in view.nodes if (n.attributes or {}).get(NS + "id") == "C-7"]
    assert seed.locator is not None
    grown = asked.expand_nodes(REF, ExpandRequest(seeds=[seed.locator], seedIds=[seed.id]))
    assert {e.id for e in grown.edges} == {e.id for e in view.edges}


@pytest.mark.parametrize("datatype", ["date", "decimal", "dateTime", "integer", None])
def test_keys_of_each_kind(datatype: str | None) -> None:
    held: dict[str, str | None] = {"key": datatype, "next": datatype}
    fabric, records = made_up(
        [("a:one", {"Day": held}, {"Day": "key"})], [link("then", "Day", "next", "Day", "key")]
    )
    kinds: dict[str | None, Callable[[int], Any]] = {
        "date": lambda n: date(2026, 1, n),
        "dateTime": lambda n: datetime(2026, 1, n, tzinfo=UTC),
        "decimal": lambda n: Decimal(f"{n}.5"),
    }
    make = kinds.get(datatype, lambda n: 2**53 + 2 * n + 1)
    for n in range(1, 6):
        add(records, "Day", str(n), key=make(n), next=make(n + 1))
    client = TestClient(create_app(backend_for=lambda: adapter(fabric)))
    for limit in (3, 10):
        body = client.post("/api/v1/sources/fabric/load", json={"limit": limit}).json()
        assert len(body["nodes"]) == min(limit, 5) and not body["meta"].get("partial")
        if limit == 10 or datatype in ("date", "integer"):
            assert len(body["edges"]) == min(limit, 5) - 1
    for node in body["nodes"]:
        # As a browser sends it back.
        seed = {"seeds": [node["locator"]], "seedIds": [node["id"]]}
        answer = client.post("/api/v1/sources/fabric/expand", json=seed)
        assert answer.status_code == 200 and answer.json()["edges"], answer.text


def test_a_node_of_a_source_within_the_fabric_is_found_by_its_key() -> None:
    fabric = adapter(two_sources())

    def pattern(class_iri: str, wanted: str, key: str = "C-7") -> str:
        source = "a:one" if class_iri == "Buyer" else "b:two"
        locator = EntityLocator(classIri=NS + class_iri, keys={NS + "id": key}, sourceId=source)
        return fabric.node_pattern(REF, locator, NS + wanted)

    text = pattern("Buyer", "Buyer")
    assert text == f'?node a <{NS}Buyer> . ?node <{NS}id> ?part0 . FILTER(?part0 = "C-7")'
    # No source has the parent itself.
    assert pattern("Caller", "Customer") == text.replace("Buyer", "Caller")
    assert refusal(lambda: pattern("Buyer", "Order")).code == "BAD_LOCATOR"
    # It adds the keys to every query itself.
    assert fabric.with_keys(REF, "SELECT ?a", ["b"]) == "SELECT ?a"


def test_a_key_that_can_be_two_things_is_not_guessed() -> None:
    for datatype, kept in (("integer", "2"), ("string", '"2'), (None, None)):
        fabric, _ = made_up([("a:one", {"Day": {"key": datatype}}, {"Day": "key"})])
        locator = EntityLocator(classIri=NS + "Day", keys={NS + "key": "2" * 17})
        pattern = partial(adapter(fabric).node_pattern, REF, locator, NS + "Day")
        if kept is None:
            assert "a number or a text" in refusal(pattern).message
        else:
            assert f"= {kept}" in pattern()


def test_an_instance_without_what_its_class_is_sorted_by_keeps_its_relationships() -> None:
    note: dict[str, str | None] = {"about": "string", "owner": "string"}
    fabric, records = made_up(
        [
            (
                "a:one",
                {"Firm": {"id": "string"}, "Person": {"id": "string"}, "Note": note},
                {"Firm": "id", "Person": "id"},
            )
        ],
        [
            link("about1", "Note", "about", "Firm", "id"),
            link("owner1", "Note", "owner", "Person", "id"),
        ],
    )
    add(records, "Firm", "1", id="F-1")
    add(records, "Person", "1", id="P-1")
    for n in range(4):
        add(records, "Note", str(n), about="F-1" if n > 1 else None, owner="P-1")
    view = adapter(fabric).load_subgraph(REF, LoadRequest(limit=5))
    notes = [n for n in view.nodes if n.primary_class == NS + "Note"]
    assert len(notes) == 3
    assert sum(e.property == NS + "owner1" for e in view.edges) == 3


def test_links_with_one_name_relate_only_the_classes_they_say() -> None:
    held: dict[str, str | None] = {"id": "string", "by": "string"}
    fabric, _ = made_up(
        [("a:one", {c: held for c in "ABCD"}, {c: "id" for c in "ABCD"})],
        [link("owner", "A", "by", "B", "id"), link("owner", "C", "by", "D", "id")],
    )
    request = LoadRequest(abstractionLevel="classSummary")
    view = adapter(fabric).load_subgraph(REF, request)
    ends = {(e.source[-1], e.target[-1]) for e in view.edges}
    assert ends == {("A", "B"), ("C", "D")} and all(e.synthetic for e in view.edges)


def test_what_the_catalog_leaves_out_is_not_asked_for() -> None:
    fabric = Fabric()
    ontology = adapter(fabric).get_ontology(REF)
    withheld = PropertyDef(
        iri=NS + "salary", label="salary", kind="datatype", domain=[NS + "Account"], range=[]
    )
    ontology = ontology.model_copy(update={"properties": [*ontology.properties, withheld]})
    asked = CdfFederationAdapter([FabricSource(REF, FabricService(fabric.client()), ontology)])
    assert related(asked.load_subgraph(REF, LoadRequest())) == ALL
    assert not any("salary" in question for question in fabric.asked)


def test_only_rows_about_what_is_shown_are_projected(monkeypatch: pytest.MonkeyPatch) -> None:
    rows: list[int] = []

    def project(ontology: Any, envelopes: Any, **given: Any) -> Any:
        rows.append(sum(len(one["bindings"]) for one in envelopes))
        return project_cdf_envelope(ontology, envelopes, **given)

    monkeypatch.setattr("cgv_backend.adapters.fabric.backend.project_cdf_envelope", project)
    view = adapter(Fabric()).load_subgraph(REF, LoadRequest(limit=3))
    assert rows[-1] == len(view.nodes) + len(view.edges)


def chain(length: int, *, held_by: int | None = None) -> Fabric:
    """Classes C00, C01 and on, each related to the next, with one instance of each. With `held_by`
    only that one has an instance."""
    held: dict[str, str | None] = {"id": "string", "next": "string"}
    names = [f"C{n:02}" for n in range(length)]
    links = [link("then", a, "next", b, "id") for a, b in pairwise(names)]
    fabric, records = made_up(
        [("a:one", dict.fromkeys(names, held), dict.fromkeys(names, "id"))], links
    )
    for n, name in enumerate(names):
        if held_by in (None, n):
            add(records, name, "1", id="1", next="1")
    return fabric


def asking(fabric: Fabric, questions: int) -> CdfFederationAdapter:
    source = FabricSource(REF, FabricService(fabric.client()), questions=questions)
    return CdfFederationAdapter([source])


def left_out(view: Any) -> tuple[str | None, list[str]]:
    """The reason for what is left out, and what was not asked for."""
    cut = view.meta.truncated if view.meta else None
    return cut and cut.reason, [iri.removeprefix(NS) for iri in view.report.unasked]


def test_many_classes_leave_room_for_their_relationships() -> None:
    fabric = chain(60)
    view = adapter(fabric).load_subgraph(REF, LoadRequest())
    assert len(fabric.asked) <= 50 and len(view.nodes) == 25 and len(view.edges) == 24
    # Not the node limit: a higher one would change nothing.
    assert left_out(view) == ("question limit", [f"C{n:02}" for n in range(25, 60)])
    seeds = [n.locator for n in view.nodes if n.locator]
    assert adapter(fabric).expand_nodes(REF, ExpandRequest(seeds=seeds)).edges


def test_with_more_questions_all_classes_are_there() -> None:
    fabric = chain(60)
    view = asking(fabric, 119).load_subgraph(REF, LoadRequest())
    assert (len(fabric.asked), len(view.nodes), len(view.edges)) == (119, 60, 59)
    assert left_out(view) == (None, [])
    fabric = chain(60)
    summary = LoadRequest(abstractionLevel="classSummary")
    asking(fabric, 7).load_subgraph(REF, summary)
    assert len(fabric.asked) == 7


def test_which_limit_was_reached() -> None:
    # Both, of 10 classes and 9 relationships. Then one, and the other.
    assert left_out(asking(chain(10), 12).load_subgraph(REF, LoadRequest(limit=2))) == (
        "question limit",
        ["C06", "C07", "C08", "C09"],
    )
    many = adapter(Fabric()).load_subgraph(REF, LoadRequest(limit=2))
    assert left_out(many) == ("node limit", [])
    view = asking(Fabric(), 4).load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == 13 and left_out(view) == ("question limit", ["Document"])


def orders(count: int, firms: int = 1) -> Fabric:
    """Some firms, and so many orders of each."""
    order: dict[str, str | None] = {"id": "string", "by": "string"}
    fabric, records = made_up(
        [("a:one", {"Firm": {"id": "string"}, "Order": order}, {"Firm": "id", "Order": "id"})],
        [link("placed", "Order", "by", "Firm", "id")],
    )
    for f in range(1, firms + 1):
        add(records, "Firm", str(f), id=f"F-{f}")
        for n in range(count):
            add(records, "Order", f"{f}-{n}", id=f"O-{f}-{n:02}", by=f"F-{f}")
    return fabric


@pytest.mark.parametrize(
    ("limit", "rows", "nodes", "edges", "reason"),
    [
        (100, 20, 21, 20, None),
        # All nodes are there, and some of their relationships are not.
        (100, 5, 21, 5, "row limit"),
        # A higher node limit does not bring the relationships that are missing.
        (11, 5, 11, 5, "row limit"),
        (11, 20, 11, 10, "node limit"),
    ],
)
def test_a_load_whose_relationships_are_too_many_says_so(
    monkeypatch: pytest.MonkeyPatch, limit: int, rows: int, nodes: int, edges: int, reason: Any
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.fabric.backend.ROWS", rows)
    view = adapter(orders(20)).load_subgraph(REF, LoadRequest(limit=limit))
    assert (len(view.nodes), len(view.edges)) == (nodes, edges)
    assert left_out(view) == (reason, [])


@pytest.mark.parametrize(
    ("limit", "drawn", "nodes", "reason"),
    [
        (100, 100, 21, None),
        # Two answers share the rows: the firm itself, and its orders.
        (100, 20, 11, "row limit"),
        (9, 20, 10, "node limit"),
        # As many rows as nodes: a higher node limit does not bring more.
        (10, 20, 11, "row limit"),
        (5, 100, 6, "node limit"),
        # There is room for one more, but no row.
        (5, 8, 5, "row limit"),
    ],
)
def test_an_expansion_says_which_limit_it_reached(
    monkeypatch: pytest.MonkeyPatch, limit: int, drawn: int, nodes: int, reason: str | None
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.fabric.backend.DRAWN", drawn)
    seed = EntityLocator(classIri=NS + "Firm", keys={NS + "id": "F-1"})
    view = adapter(orders(20)).expand_nodes(REF, ExpandRequest(seeds=[seed], limit=limit))
    assert (len(view.nodes), left_out(view)) == (nodes, (reason, []))


def test_more_nodes_than_fit_are_the_node_limit_also_where_the_rows_ran_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Four answers with 4 rows each: 8 orders of the two firms, and room for 5.
    monkeypatch.setattr("cgv_backend.adapters.fabric.backend.DRAWN", 16)
    seeds = [EntityLocator(classIri=NS + "Firm", keys={NS + "id": f"F-{f}"}) for f in (1, 2)]
    view = adapter(orders(20, 2)).expand_nodes(REF, ExpandRequest(seeds=seeds, limit=5))
    assert (len(view.nodes), left_out(view)) == (7, ("node limit", []))


@pytest.mark.parametrize(
    ("limit", "drawn", "nodes", "reason"),
    [
        (100, 100, 20, None),
        (100, 10, 10, "row limit"),
        (5, 100, 5, "node limit"),
        # There are more nodes in the rows that were taken.
        (5, 10, 5, "node limit"),
    ],
)
def test_the_answer_to_a_query_says_which_limit_it_reached(
    monkeypatch: pytest.MonkeyPatch, limit: int, drawn: int, nodes: int, reason: str | None
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.fabric.backend.DRAWN", drawn)
    sparql = f"SELECT ?id {{ ?o a <{NS}Order> ; <{NS}id> ?id }}"
    view = adapter(orders(20)).execute_query(REF, "sparql", sparql, {}, limit=limit)
    assert (len(view.nodes), left_out(view)) == (nodes, (reason, []))


def test_relationships_that_were_left_out_are_named() -> None:
    order: dict[str, str | None] = dict.fromkeys(["id", "one", "two", "three"], "string")
    fabric, records = made_up(
        [("a:one", {"Firm": {"id": "string"}, "Order": order}, {"Firm": "id", "Order": "id"})],
        [link(f"by {name}", "Order", name, "Firm", "id") for name in ("one", "two", "three")],
    )
    add(records, "Firm", "1", id="F-1")
    add(records, "Order", "1", id="O-1", one="F-1", two="F-1", three="F-1")
    view = asking(fabric, 4).load_subgraph(REF, LoadRequest())
    assert (len(view.nodes), len(view.edges)) == (2, 2)
    assert left_out(view) == ("question limit", ["by two"])


def test_nothing_found_before_the_questions_ran_out_is_not_an_empty_graph() -> None:
    view = asking(chain(10, held_by=9), 4).load_subgraph(REF, LoadRequest())
    assert view.nodes == [] and left_out(view)[0] == "question limit"


def test_an_expansion_says_which_relationships_it_left_out() -> None:
    request = ExpandRequest(seeds=[account("A-1")])
    whole = asking(Fabric(), 50).expand_nodes(REF, request)
    assert left_out(whole) == (None, [])
    some = asking(Fabric(), 2).expand_nodes(REF, request)
    reason, unasked = left_out(some)
    assert reason == "question limit" and unasked and len(some.nodes) < len(whole.nodes)


def test_what_later_hops_would_have_asked_is_named_too() -> None:
    order: dict[str, str | None] = dict.fromkeys(["id", "one", "two", "at"], "string")
    held = {"Firm": {"id": "string"}, "Depot": {"id": "string"}, "Order": order}
    fabric, records = made_up(
        [("a:one", held, dict.fromkeys(held, "id"))],
        [
            link("by one", "Order", "one", "Firm", "id"),
            link("by two", "Order", "two", "Firm", "id"),
            link("from", "Order", "at", "Depot", "id"),
        ],
    )
    add(records, "Firm", "1", id="F-1")
    add(records, "Depot", "1", id="D-1")
    add(records, "Order", "1", id="O-1", one="F-1", two="F-1", at="D-1")
    seed = EntityLocator(classIri=NS + "Firm", keys={NS + "id": "F-1"})
    request = ExpandRequest(seeds=[seed], hops=2)
    assert len(asking(fabric, 50).expand_nodes(REF, request).nodes) == 3
    # One for the firm and one for its orders. How an order leads to a depot is for the second hop.
    view = asking(fabric, 2).expand_nodes(REF, request)
    assert len(view.nodes) == 2
    reason, unasked = left_out(view)
    assert reason == "question limit" and {"by two", "from"} <= set(unasked)


def test_each_node_and_edge_cites_what_its_source_ran_for_it() -> None:
    fabric = Fabric()
    fabric.cites = True
    client = TestClient(create_app(backend_for=lambda: adapter(fabric)))
    loaded = client.post("/api/v1/sources/fabric/load", json={}).json()
    seed = next(n["locator"] for n in loaded["nodes"] if n["class"] == NS + "Account")
    grown = client.post("/api/v1/sources/fabric/expand", json={"seeds": [seed]}).json()
    sparql = f"SELECT ?k {{ ?a a <{NS}Account> ; <{NS}accountId> ?k }}"
    drawn = client.post("/api/v1/sources/fabric/query", json={"query": sparql}).json()
    for view in (loaded, grown, drawn):
        texts = [one["nativeQuery"] for one in view["citations"]]
        classes = {node["id"]: node["class"] for node in view["nodes"]}
        assert view["nodes"]
        for node in view["nodes"]:
            source, cites = node["provenance"]["source"], node["provenance"]["cites"]
            assert cites and len(cites) == len(set(cites))
            for text in (texts[place] for place in cites):
                assert text.startswith(f"{source} for ") and f"<{node['class']}>" in text
        for edge in view["edges"]:
            # A comparison of values is no source's.
            assert bool(edge.get("synthetic")) != ("provenance" in edge)
            for place in edge.get("provenance", {}).get("cites", []):
                assert all(
                    f"<{classes[edge[end]]}>" in texts[place] for end in ("source", "target")
                )
    # Fewer than all: a node does not cite the questions about other classes.
    assert all(len(n["provenance"]["cites"]) < len(loaded["citations"]) for n in loaded["nodes"])


def test_a_node_that_was_not_asked_for_is_not_gone() -> None:
    fabric = Fabric()
    fabric.catalog = {**CATALOG, "links": []}
    ontology = adapter(fabric).get_ontology(REF)
    other = ontology.model_copy(
        update={
            "sub_class_edges": [
                SubClassEdge(subClass=NS + name, superClass=NS + "Party")
                for name in ("Account", "Contact")
            ],
            "classes": [
                c.model_copy(update={"key_fields": [NS + "accountId"]})
                if c.label in ("Party", "Account", "Contact")
                else c
                for c in ontology.classes
            ],
        }
    )
    # Account A-9 is not there, but a contact with that number is. One question reaches one class.
    add(fabric.records, "Contact", "c9", accountId="A-9", fullName="Contact c9")
    request = ExpandRequest(seeds=[account("A-9")])

    def grown(questions: int) -> Any:
        source = FabricSource(REF, FabricService(fabric.client()), other, questions)
        return CdfFederationAdapter([source]).expand_nodes(REF, request)

    assert len(grown(50).nodes) == 1
    assert grown(1).nodes == [] and left_out(grown(1)) == ("question limit", ["Contact"])


def test_a_request_needs_a_question() -> None:
    with pytest.raises(ValueError, match="at least one"):
        asking(Fabric(), 0)


def test_the_key_is_the_one_that_others_refer_to() -> None:
    fabric = Fabric({**CATALOG, "sources": [dict(source) for source in CATALOG["sources"]]})
    fabric.catalog["sources"][0]["uniqueConstraints"] = {"Account": [["Name"], ["accountId"]]}
    [account_] = [c for c in adapter(fabric).get_ontology(REF).classes if c.label == "Account"]
    assert account_.key_fields == [NS + "accountId"]


def test_two_links_with_one_name_over_other_values() -> None:
    order: dict[str, str | None] = {"id": "string", "billed": "string", "shipped": "string"}
    fabric, records = made_up(
        [("a:one", {"Firm": {"id": "string"}, "Order": order}, {"Firm": "id", "Order": "id"})],
        [
            link("firm", "Order", "billed", "Firm", "id"),
            link("firm", "Order", "shipped", "Firm", "id"),
        ],
    )
    for n in "12":
        add(records, "Firm", n, id=f"F-{n}")
    add(records, "Order", "1", id="O-1", billed="F-1", shipped="F-2")
    assert len(adapter(fabric).load_subgraph(REF, LoadRequest()).edges) == 2


def test_a_refusal_beside_nothing_is_not_an_empty_graph() -> None:
    fabric = Fabric()
    fabric.answers[f"?a a <{NS}Document>"] = httpx.Response(422, json={"detail": "no"})
    fabric.answers[f"?a a <{NS}Account>"] = {}
    request = LoadRequest(classIris=[NS + "Account", NS + "Document"])
    view = adapter(fabric).load_subgraph(REF, request)
    assert view.nodes == [] and view.meta and view.meta.partial


def test_a_withheld_source_has_no_name() -> None:
    fabric = Fabric()
    fabric.answers["COUNT"] = {"status": "refused", "failed_sources": ["withheld"]}
    request = LoadRequest(abstractionLevel="classSummary")
    view = adapter(fabric).load_subgraph(REF, request)
    assert view.meta and view.meta.partial and not view.meta.failed_sources


@pytest.mark.parametrize("status", ["refused", "partial"])
@pytest.mark.parametrize(
    "told",
    [
        {"failed_sources": ["withheld"]},
        {"failed_sources": [CRM], "citations": [{"source_id": CRM, "withheld": True}]},
        {"failed_sources": [CRM], "withheld_sources": [CRM]},
    ],
)
def test_a_withheld_source_that_is_down_is_not_named(told: dict[str, Any], status: str) -> None:
    fabric = Fabric()
    for name in ("Account", "Contact"):
        fabric.answers[f"<{NS}{name}>"] = {"status": status, "refusal_reason": "no ?a0"} | told
    asked = adapter(fabric)
    # Not that the node is gone, nor why a question that the reader did not ask was refused.
    grown = asked.expand_nodes(REF, ExpandRequest(seeds=[account("A-1")]))
    assert grown.nodes == []
    views = [grown, asked.load_subgraph(REF, LoadRequest())]
    views.append(asked.load_subgraph(REF, LoadRequest(abstractionLevel="classSummary")))
    for view in views:
        assert view.meta and view.meta.partial and view.meta.refusal is None
        assert CRM not in view.meta.model_dump_json()


def test_a_question_over_more_than_can_be_drawn_shows_the_first() -> None:
    fabric = Fabric()
    rows = [{"n": n, "k": f"K-{n}", "o": f"A-{n}"} for n in range(60_000)]
    fabric.answers["?o"] = {"bindings": rows}
    sparql = f"""SELECT ?n ?k ?o {{ ?d a <{NS}Document> ; <{NS}number> ?n ; <{NS}title> ?k .
        ?d <{NS}accountId> ?o . ?a a <{NS}Account> ; <{NS}accountId> ?o }}"""
    view = adapter(fabric).execute_query(REF, "sparql", sparql, {}, limit=50)
    assert len(view.nodes) == 50 and left_out(view)[0] == "node limit"
    assert view.meta and view.meta.admission_refusal is None
    # Two nodes to a row are too many to draw, so half of the rows are.
    fabric.answers["?o"] = {"bindings": rows}
    view = adapter(fabric).execute_query(REF, "sparql", sparql, {}, limit=50_000)
    assert len(view.nodes) == 40_000 and left_out(view)[0] == "row limit"


@pytest.mark.parametrize(
    ("values", "same"),
    [
        (["A-1", "A-10", "B-2"], True),
        (["9f2c", "a01b"], True),
        ([3, 20], True),
        (["Z1", "a1"], False),
        (["a-1", "ab1"], False),
        (["zoe", "\u00e9mile"], False),
    ],
)
def test_text_that_every_source_sorts_alike(values: list[Any], same: bool) -> None:
    assert _same_order(values) is same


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
    for wrong in ("0", "-3", "many"):
        monkeypatch.setenv("CGV_FABRIC_QUESTIONS", wrong)
        with pytest.raises(SystemExit, match="CGV_FABRIC_QUESTIONS"):
            server.from_environment()
    monkeypatch.setenv("CGV_FABRIC_QUESTIONS", "2")
    with monkeypatch.context() as patched:
        patched.setattr(httpx, "Client", client)
        api = TestClient(server.from_environment(), base_url="http://localhost")
    body = api.post("/api/v1/sources/fabric/load", json={}).json()
    assert body["meta"]["truncated"]["reason"] == "question limit" and body["report"]["unasked"]
