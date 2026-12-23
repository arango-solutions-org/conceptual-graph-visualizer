"""The ArangoDB backend without a database: what it asks, and what it does when that goes wrong."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from bank import NS, TURTLE

from cgv_backend.adapters.arangodb import ArangoSource, ArangoSparqlBackend, SparqlService
from cgv_backend.adapters.arangodb.queries import Query, iri, literal
from cgv_backend.adapters.arangodb.turtle import ontology_from_turtle
from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    EntityLocator,
    ExpandRequest,
    LoadRequest,
    OntologyRef,
    SourceRef,
)

ONTOLOGY_REF = OntologyRef(system="external", ontology_id="bank", version="1")
REF = SourceRef(
    backendKind="arangodb", sourceId="bank", displayName="Bank", ontologyRef=ONTOLOGY_REF
)
PREFIXES = f"""
@prefix : <{NS}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix phys: <http://arangodb.com/schema/physical#> .
"""
Answer = Callable[[httpx.Request], httpx.Response]


def service(answer: Answer, turtle: str | None = TURTLE["lpg"], **more: Any) -> SparqlService:
    client = httpx.Client(transport=httpx.MockTransport(answer), base_url="http://source")
    return SparqlService(client, turtle=turtle, **more)


def backend(answer: Answer, turtle: str | None = TURTLE["lpg"]) -> ArangoSparqlBackend:
    return ArangoSparqlBackend([ArangoSource(REF, service(answer, turtle))])


def nothing(_: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"bindings": []})


def refusal(ask: Callable[[], Any]) -> BackendError:
    with pytest.raises(BackendError) as raised:
        ask()
    return raised.value


# The calls to the service.


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(401), "SESSION_EXPIRED"),
        (httpx.Response(429), "RATE_LIMITED"),
        (
            httpx.Response(503, json={"detail": {"code": "ANALYZER_NOT_INSTALLED"}}),
            "ANALYZER_NOT_INSTALLED",
        ),
        (httpx.Response(400, text="no collection secret_accounts"), "SOURCE_REFUSED"),
        (httpx.Response(500), "SOURCE_REFUSED"),
        (httpx.Response(200, text="<html>"), "SOURCE_UNREADABLE"),
        (httpx.Response(200, json=[]), "SOURCE_UNREADABLE"),
    ],
)
def test_a_failed_call_has_a_code_and_keeps_the_store_out_of_the_message(
    response: httpx.Response, code: str
) -> None:
    error = refusal(lambda: service(lambda _: response).execute("SELECT", 1000))
    assert error.code == code
    assert "secret_accounts" not in str(error)


@pytest.mark.parametrize(
    ("kind", "code"),
    [(httpx.ReadTimeout, "TIMEOUT"), (httpx.ConnectError, "SOURCE_UNREACHABLE")],
)
def test_a_source_that_does_not_answer(kind: type[httpx.TransportError], code: str) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise kind("http://10.0.0.1 failed", request=request)

    error = refusal(lambda: service(fail).execute("SELECT", 1000))
    assert error.code == code
    assert "10.0.0.1" not in str(error)


def test_what_is_sent() -> None:
    sent: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"bindings": []})

    asked = service(answer, "the turtle", tenant_id="t1")
    asked.execute("SELECT ?x", 1500, graph=True, params={"x": 1})
    assert sent[0].url.path == "/execute"
    assert sent[0].headers["X-Tenant-Id"] == "t1"
    assert sent[0].extensions["timeout"]["read"] == 1.5
    assert json.loads(sent[0].content) == {
        "sparql": "SELECT ?x",
        "graph": True,
        "ontology_ttl": "the turtle",
        "params": {"x": 1},
    }


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"status": "pending"}, "SCHEMA_PENDING"),
        ({"status": "ready", "turtle": " "}, "NO_ONTOLOGY"),
        ({"status": "ready", "turtle": "not turtle"}, "BAD_ONTOLOGY"),
    ],
)
def test_a_source_that_has_no_ontology_to_give(body: dict[str, str], code: str) -> None:
    asked = backend(lambda _: httpx.Response(200, json=body), turtle=None)
    assert refusal(lambda: asked.get_ontology(REF)).code == code


def test_the_ontology_that_the_service_found_goes_with_every_query() -> None:
    bodies: list[dict[str, Any]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/schema/owl":
            return httpx.Response(200, json={"status": "ready", "turtle": TURTLE["pg"]})
        bodies.append(json.loads(request.content))
        return nothing(request)

    backend(answer, turtle=None).load_subgraph(REF, LoadRequest())
    assert bodies and all(body["ontology_ttl"] == TURTLE["pg"] for body in bodies)


# The text of a query.


def test_text_from_outside_stays_inside_its_quotes() -> None:
    assert literal('a" } DROP \\ \n') == '"a\\" } DROP \\\\ \\n"'
    assert literal(True) == "true"
    assert literal(7) == "7"
    xsd = "http://www.w3.org/2001/XMLSchema#"
    assert literal("2026-01-01", xsd + "date") == f'"2026-01-01"^^<{xsd}date>'
    assert literal("a", xsd + "string") == '"a"'
    assert refusal(lambda: literal(["a"])).code == "BAD_KEY"


@pytest.mark.parametrize("text", ["urn:a> } #", "urn:a b", "urn:a\n", "plain", 'urn:"'])
def test_an_iri_that_would_end_early_is_refused(text: str) -> None:
    assert refusal(lambda: iri(text)).code == "BAD_IRI"


def test_up_to_a_key_of_two_parts() -> None:
    def test(last: dict[str, Any]) -> str:
        query = Query("q")
        query.up_to([("a", "x"), ("b", "y")], last, {})
        return query.text(1).split("FILTER")[1].split("\n")[0]

    assert test({"a": "DE", "b": 7}) == (
        '(!BOUND(?x) || ?x < "DE" || (?x = "DE" && (!BOUND(?y) || ?y <= 7)))'
    )
    assert test({"a": None, "b": 7}) == "(!BOUND(?x) && (!BOUND(?y) || ?y <= 7))"
    assert test({"a": "DE", "b": None}) == '(!BOUND(?x) || ?x < "DE" || (?x = "DE" && (!BOUND(?y))))'


# Requests that cannot be answered, none of which reach the source.


def unasked(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"asked {request.url}")


ACCOUNT = EntityLocator(classIri=NS + "Account", keys={NS + "accountId": "A-0"})


@pytest.mark.parametrize(
    ("request_", "code"),
    [
        (ExpandRequest(seedIds=["urn:cgv:unknown"], seeds=[ACCOUNT]), "SEED_WITHOUT_LOCATOR"),
        (ExpandRequest(seedIds=["urn:cgv:unknown"]), "SEED_WITHOUT_LOCATOR"),
        (ExpandRequest(seeds=[ACCOUNT.model_copy(update={"keys": {}})]), "BAD_LOCATOR"),
        (
            ExpandRequest(seeds=[ACCOUNT.model_copy(update={"source_id": "other"})]),
            "BAD_LOCATOR",
        ),
        (
            ExpandRequest(seeds=[ACCOUNT.model_copy(update={"class_iri": NS + "Nope"})]),
            "UNKNOWN_CLASS",
        ),
        (ExpandRequest(seeds=[ACCOUNT], propertyIris=[NS + "accountId"]), "UNKNOWN_PROPERTY"),
    ],
)
def test_an_expansion_that_cannot_be_asked(request_: ExpandRequest, code: str) -> None:
    assert refusal(lambda: backend(unasked).expand_nodes(REF, request_)).code == code


def test_other_requests_that_cannot_be_asked() -> None:
    asked = backend(unasked)
    other = REF.model_copy(update={"source_id": "other"})
    assert refusal(lambda: asked.get_ontology(other)).code == "UNKNOWN_SOURCE"
    unknown = LoadRequest(classIris=[NS + "Nope"])
    assert refusal(lambda: asked.load_subgraph(REF, unknown)).code == "UNKNOWN_CLASS"
    assert refusal(lambda: asked.execute_query(REF, "aql", "", {})).code == "UNSUPPORTED_LANGUAGE"
    assert refusal(lambda: asked.execute_action(REF, "a", [])).code == "UNKNOWN_ACTION"


# Reading Turtle.


def test_what_turtle_says_of_the_ontology() -> None:
    ontology = ontology_from_turtle(TURTLE["lpg"], ONTOLOGY_REF)
    classes = {c.iri.removeprefix(NS): c for c in ontology.classes}
    assert classes["CheckingAccount"].label == "Checking account"
    assert classes["Customer"].key_fields == [NS + "country", NS + "customerNo"]
    assert not any(c.abstract for c in ontology.classes)
    assert {(e.sub_class.removeprefix(NS), e.super_class) for e in ontology.sub_class_edges} == {
        ("CheckingAccount", NS + "Account"),
        ("SavingsAccount", NS + "Account"),
    }
    held = next(p for p in ontology.properties if p.iri == NS + "hasCustomer")
    assert (held.kind, held.domain, held.range) == ("object", [NS + "Account"], [NS + "Customer"])


# As `arangodb-schema-analyzer` writes it: a parent without a collection, `Any` for an end that it
# does not know, and no domain where several classes share a property.
FOUND = (
    PREFIXES
    + """
:Account a owl:Class .
:Checking a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "Checking" .
:Savings a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "Savings" .
:accountId a owl:DatatypeProperty ; rdfs:range xsd:string .
:transfersTo a owl:ObjectProperty ; rdfs:domain :Any ; rdfs:range :Any .
"""
)


def test_a_found_ontology_with_gaps_is_still_asked_in_full() -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        text = json.loads(request.content)["sparql"]
        asked.append(text)
        names = text.split("WHERE")[0].replace("SELECT", "").replace("?", "").split()
        row = {n: f"x{i}" for i, n in enumerate(names) if n.startswith("q1")}
        return httpx.Response(200, json={"bindings": [row] if len(asked) == 1 else []})

    view = backend(answer, FOUND).load_subgraph(REF, LoadRequest())
    listing, following = asked
    assert f"a <{NS}Checking>" in listing and f"a <{NS}Savings>" in listing
    assert f"a <{NS}Account>" not in listing
    assert f"<{NS}accountId>" in listing
    assert f"<{NS}transfersTo>" in following
    assert len(view.nodes) == 1


def test_a_summary_says_which_relationships_it_could_not_place() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"bindings": [{"n0": 2}, {"n1": 3}]})

    view = backend(answer, FOUND).load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    shown = view.model_dump(by_alias=True)
    assert shown["report"]["unplaced"] == [NS + "transfersTo"]
    counts = {n["label"]: (n["attributes"] or {}).get("instanceCount") for n in shown["nodes"]}
    assert counts == {"Account": None, "Checking": 2, "Savings": 3}


# Asking in batches.


def test_a_batch_that_hits_the_services_cap_is_asked_again_one_by_one() -> None:
    texts: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        texts.append(json.loads(request.content)["sparql"])
        return httpx.Response(200, json={"bindings": [], "truncated": "UNION" in texts[-1]})

    backend(answer).load_subgraph(REF, LoadRequest())
    assert ["UNION" in text for text in texts] == [True, False, False, False, False]


def test_a_class_that_cannot_be_counted_does_not_stop_the_others() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        text = json.loads(request.content)["sparql"]
        if "SavingsAccount" in text:
            return httpx.Response(400, text="collection not found")
        return httpx.Response(200, json={"bindings": [{"n0": 5}]})

    view = backend(answer).load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    states = {n.label: n.attribute_state for n in view.nodes}
    assert states["Savings account"] == {"instanceCount": "partial"}
    assert not states["Customer"]


def test_a_refusal_of_every_class_is_not_an_empty_summary() -> None:
    asked = backend(lambda _: httpx.Response(400))
    request = LoadRequest(abstractionLevel="classSummary")
    assert refusal(lambda: asked.load_subgraph(REF, request)).code == "SOURCE_REFUSED"
