"""The ArangoDB backend without a database: what it asks, and what it does when that goes wrong."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from bank import NS, TURTLE
from fastapi.testclient import TestClient
from rdflib import OWL

from cgv_backend.adapters.arangodb import ArangoSource, ArangoSparqlBackend, SparqlService
from cgv_backend.adapters.arangodb.queries import Query, iri, literal, only_rows
from cgv_backend.adapters.arangodb.turtle import declared_ref, read_turtle
from cgv_backend.errors import BackendError
from cgv_backend.projector import SparqlProjection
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


def service(answer: Answer, turtle: str | None = TURTLE["lpg"]) -> SparqlService:
    client = httpx.Client(transport=httpx.MockTransport(answer), base_url="http://source")
    return SparqlService(client, turtle=turtle)


def backend(answer: Answer, turtle: str | None = TURTLE["lpg"]) -> ArangoSparqlBackend:
    return ArangoSparqlBackend([ArangoSource(REF, service(answer, turtle))])


def nothing(_: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"bindings": []})


def test_a_number_that_64_bits_do_not_hold_is_the_float_that_the_database_has() -> None:
    # As it writes them: 2^65 in digits, and the largest integers, which are exact.
    row = '{"n": [36893488147419103000, 18446744073709551615, -9223372036854775808, true, "1"]}'
    asked = service(lambda _: httpx.Response(200, text=f'{{"bindings": [{row}]}}'))
    held = asked.execute("", 1000)["bindings"][0]["n"]
    assert held == [2.0**65, 2**64 - 1, -(2**63), True, "1"]
    assert [type(n) for n in held] == [float, int, int, bool, str]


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
        (httpx.Response(500, text="secret_accounts"), "SOURCE_FAILED"),
        (httpx.Response(504, json={"detail": {"code": "E_TIMEOUT"}}), "TIMEOUT"),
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

    asked = service(answer, "the turtle").for_tenant("t1")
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
    ("header", "ontology_id", "version"),
    [
        ("", "bank", "1"),
        ("<http://x.org/bank#> a owl:Ontology .", "http://x.org/bank", "1"),
        (
            '<http://x.org/bank> a owl:Ontology ; owl:versionInfo "2.0" .',
            "http://x.org/bank",
            "2.0",
        ),
        ("<> a owl:Ontology .", "bank", "1"),
        ("not turtle", "bank", "1"),
        ("<http://x.org/a> a owl:Ontology . <http://x.org/b> a owl:Ontology .", "bank", "1"),
    ],
)
def test_an_ontology_goes_by_its_own_name(header: str, ontology_id: str, version: str) -> None:
    ref = declared_ref(f"@prefix owl: <{OWL}> . {header}", ONTOLOGY_REF)
    assert (ref.ontology_id, ref.version) == (ontology_id, version)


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
    # SPARQL turns \\u005C into a backslash first, and only then reads the text.
    assert literal('a" } DROP \\ \n') == '"a\\" } DROP \\u005C\\u005C \\n"'
    assert literal("\\u0041") == '"\\u005C\\u005Cu0041"'
    assert literal(True) == "true"
    assert literal(7) == "7"
    xsd = "http://www.w3.org/2001/XMLSchema#"
    assert literal("2026-01-01", xsd + "date") == f'"2026-01-01"^^<{xsd}date>'
    assert literal("a", xsd + "string") == '"a"'
    assert refusal(lambda: literal(["a"])).code == "BAD_KEY"


def test_a_key_of_another_kind_than_declared_is_compared_as_text() -> None:
    xsd = "http://www.w3.org/2001/XMLSchema#"

    def test(values: list[Any], datatype: str) -> str:
        query = Query("q")
        query.one_of([("k", "x")], [{"k": value} for value in values], {"k": xsd + datatype})
        return query.text(1).split("FILTER")[1].split("\n")[0]

    assert test(["7", 7, True], "string") == '(?x IN ("7") || STR(?x) IN ("7", "true"))'
    assert test([7, "7"], "integer") == '(?x IN (7) || STR(?x) IN ("7"))'
    assert test(["2026-01-01"], "date") == f'(?x IN ("2026-01-01"^^<{xsd}date>))'
    both = Query("q")
    wanted = [{"a": 7, "b": 8}]
    both.one_of([("a", "x"), ("b", "y")], wanted, {"a": xsd + "string", "b": xsd + "int"})
    assert '((STR(?x) = "7" && ?y = 8))' in both.text(1)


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
    assert (
        test({"a": "DE", "b": None}) == '(!BOUND(?x) || ?x < "DE" || (?x = "DE" && (!BOUND(?y))))'
    )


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
    ontology = read_turtle(TURTLE["lpg"], ONTOLOGY_REF)[0]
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
:transfersTo a owl:ObjectProperty ; rdfs:domain :Any ; rdfs:range :Any ;
    phys:edgeCollectionName "transfersTo" .
"""
)


Rows = list[dict[str, Any]]


class Source:
    """Answers each SELECT of a request on its own. Its first variables are q1e0, q1v1 and so on."""

    def __init__(self, one: Callable[[str, list[str]], Rows | None], cap: int = 10_000) -> None:
        self._one = one
        self._cap = cap
        self.requests: list[str] = []
        self.selects: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        text = json.loads(request.content)["sparql"]
        self.requests.append(text)
        rows: Rows = []
        for part in re.findall(r"\{ (SELECT \?.*? LIMIT \d+) \}", text, re.DOTALL):
            self.selects.append(part)
            names = re.findall(r"\?(\w+)", part.split("WHERE")[0])
            found = self._one(part, names)
            if found is None:
                return httpx.Response(400, text="collection not found")
            rows += found[: int(part.rsplit(" ", 1)[1])]
        cut = len(rows) > self._cap
        return httpx.Response(200, json={"bindings": rows[: self._cap], "truncated": cut})

    def about(self, *texts: str) -> list[str]:
        return [one for one in self.selects if all(text in one for text in texts)]


def a(name: str) -> str:
    return f"a <{NS}{name}>"


def p(name: str) -> str:
    return f" <{NS}{name}> ?"


def test_a_found_ontology_with_gaps_is_still_asked_in_full() -> None:
    def one(text: str, names: list[str]) -> Rows:
        if a("Checking") in text and p("transfersTo") not in text:
            return [{names[0]: "x1", names[1]: "A-1"}, {names[0]: "x2", names[1]: "A-2"}]
        if a("Checking") in text:
            return [{names[0]: "x1", names[1]: "x2"}, {names[0]: "x1", names[1]: "elsewhere"}]
        return []

    source = Source(one)
    view = backend(source, FOUND).load_subgraph(REF, LoadRequest())
    assert not source.about(a("Account"))
    assert source.about(a("Savings"), p("accountId"))
    # In the order of the listing, so that a cut falls on what comes after it.
    link = source.about(p("transfersTo"))[0]
    source_name, target_name = re.findall(r"\?(\w+)", link)[:2]
    assert f"ORDER BY ?{source_name} ?{target_name} LIMIT" in link
    assert len(view.nodes) == 2 and len(view.edges) == 1
    assert view.meta is not None and view.meta.truncated is None and view.meta.partial is None


def test_a_summary_says_which_relationships_it_could_not_place() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"bindings": [{"n0": 5}, {"n1": 2}, {"n2": 3}]})

    view = backend(answer, FOUND).load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    shown = view.model_dump(by_alias=True)
    assert shown["report"]["unplaced"] == [NS + "transfersTo"]
    counts = {n["label"]: (n["attributes"] or {}).get("instanceCount") for n in shown["nodes"]}
    # The parent has no collection of its own, and is counted by its subclasses.
    assert counts == {"Account": 5, "Checking": 2, "Savings": 3}


# Asking in batches.


def many(count: int) -> Callable[[str, list[str]], Rows]:
    """As many instances of every class, each with a key of its own."""

    def one(text: str, names: list[str]) -> Rows:
        kind = re.findall(rf"a <{NS}(\w+)>", text)[0]
        limit = int(text.rsplit(" ", 1)[1])
        return [
            {names[0]: f"{kind}/{i}", **{n: f"{kind}{i:06}" for n in names[1:2]}}
            for i in range(min(count, limit))
        ]

    return one


def test_a_batch_that_hits_the_services_cap_is_asked_again_in_parts() -> None:
    source = Source(many(30), cap=50)
    view = backend(source).load_subgraph(REF, LoadRequest(classIris=[NS + "Account"], limit=30))
    listings = [text for text in source.requests if p("transfersTo") not in text]
    assert [text.count("SELECT") - 1 for text in listings][:3] == [2, 1, 1]
    assert len(view.nodes) == 30


def test_a_load_that_the_core_would_refuse_whole_shows_its_first_part() -> None:
    classes = [f"C{i}" for i in range(6)]
    turtle = PREFIXES + "".join(
        f':{c} a owl:Class ; phys:collectionName "{c}" ; owl:hasKey ( :k{c} ) .\n'
        f":k{c} a owl:DatatypeProperty ; rdfs:domain :{c} ; rdfs:range xsd:string .\n"
        for c in classes
    )
    asked = backend(Source(many(9_000)), turtle)
    view = asked.load_subgraph(REF, LoadRequest(limit=9_000))
    assert len(view.nodes) == 9_000
    assert {n.label[:2] for n in view.nodes} == set(classes)
    assert view.meta is not None and view.meta.truncated is not None


def test_one_call_keeps_within_the_requests_that_the_service_allows() -> None:
    turtle = PREFIXES + "".join(
        [f':C{i} a owl:Class ; phys:collectionName "C{i}" .\n' for i in range(60)]
        + [f':r{i} a owl:ObjectProperty ; phys:edgeCollectionName "r{i}" .\n' for i in range(60)]
    )
    source = Source(many(1))
    view = backend(source, turtle).load_subgraph(REF, LoadRequest())
    assert len(view.nodes) == 60
    assert len(source.requests) == 50
    # Not the node limit: a higher one would change nothing.
    reason, unasked = left_out(view)
    assert reason == "request limit" and unasked and all(name[0] == "r" for name in unasked)


def left_out(view: Any) -> tuple[str | None, list[str]]:
    """The reason for what is left out, and what was not asked for."""
    cut = view.meta.truncated if view.meta else None
    return cut and cut.reason, [iri.removeprefix(NS) for iri in view.report.unasked]


# Four classes, each related to the next, with one instance of each.
LINE = PREFIXES + "".join(
    f':C{i} a owl:Class ; phys:collectionName "C{i}" ; owl:hasKey ( :k{i} ) .\n'
    f":k{i} a owl:DatatypeProperty ; rdfs:domain :C{i} ; rdfs:range xsd:string .\n"
    f":r{i} a owl:ObjectProperty ; rdfs:domain :C{i} ; rdfs:range :C{i + 1} ;\n"
    f'    phys:edgeCollectionName "r{i}" .\n'
    for i in range(4)
).replace(":C4 ;", ":C0 ;")


def line(text: str, names: list[str]) -> Rows:
    link = re.search(rf"\?(\w+) <{NS}r(\d)> \?(\w+)", text)
    if link is None:
        kind = re.findall(rf"a <{NS}C(\d)>", text)[0]
        return [{names[0]: f"x{kind}", names[1]: f"K-{kind}"}]
    source, at, target = link[1], int(link[2]), link[3]
    row = {source: f"x{at}", target: f"x{(at + 1) % 4}"}
    for name, key in re.findall(rf"\?(\w+) <{NS}k\d> \?(\w+)", text):
        row[key] = f"K-{row[name][1:]}"
    return [row]


def asking(
    monkeypatch: pytest.MonkeyPatch, requests: int, one: Callable[[str, list[str]], Rows] = line
) -> tuple[Source, ArangoSparqlBackend]:
    """The line, by a call that may make so many requests, each with one query."""
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.BATCH", 1)
    source = Source(one)
    given = ArangoSource(REF, service(source, LINE), requests=requests)
    return source, ArangoSparqlBackend([given])


@pytest.mark.parametrize(
    ("requests", "nodes", "edges", "said"),
    [
        (8, 4, 4, (None, [])),
        (6, 4, 2, ("request limit", ["r2", "r3"])),
        (3, 3, 0, ("request limit", ["C3", "r0", "r1", "r2"])),
    ],
)
def test_a_host_says_how_many_requests_a_call_may_make(
    monkeypatch: pytest.MonkeyPatch, requests: int, nodes: int, edges: int, said: Any
) -> None:
    source, asked = asking(monkeypatch, requests)
    view = asked.load_subgraph(REF, LoadRequest())
    assert len(source.requests) == requests
    assert (len(view.nodes), len(view.edges)) == (nodes, edges)
    assert left_out(view) == said


def test_which_limit_was_reached(monkeypatch: pytest.MonkeyPatch) -> None:
    fewer = LoadRequest(limit=2)
    assert left_out(asking(monkeypatch, 50)[1].load_subgraph(REF, fewer)) == ("node limit", [])
    both = asking(monkeypatch, 3)[1].load_subgraph(REF, fewer)
    assert len(both.nodes) == 2 and left_out(both)[0] == "request limit"


def fan(text: str, names: list[str]) -> Rows:
    """One C0 that is linked to 40 C1s, and nothing else."""
    ends: list[dict[str, str]] = []
    if link := re.search(rf"\?(\w+) <{NS}r(\d)> \?(\w+)", text):
        if link[2] == "0":
            ends = [{link[1]: "K-0", link[3]: f"Y-{i:02}"} for i in range(40)]
    elif a("C0") in text:
        ends = [{names[0]: "K-0"}]
    elif a("C1") in text:
        ends = [{names[0]: f"Y-{i:02}"} for i in range(40)]
    keys = re.findall(rf"\?(\w+) <{NS}k\d> \?(\w+)", text)
    rows = [row | {key: row[end] for end, key in keys} for row in ends]
    for name, wanted in re.findall(r"\?(\w+) IN \((.*?)\)", text):
        rows = [row for row in rows if row[name] in json.loads(f"[{wanted}]")]
    return rows


@pytest.mark.parametrize(
    ("limit", "rows", "edges", "reason"),
    [
        (100, 40, 40, None),
        # All nodes are there, and some of their relationships are not.
        (100, 10, 10, "row limit"),
        # A higher node limit does not bring the relationships that are missing.
        (30, 10, 10, "row limit"),
        (5, 40, 4, "node limit"),
    ],
)
def test_a_load_whose_relationships_are_too_many_says_so(
    monkeypatch: pytest.MonkeyPatch, limit: int, rows: int, edges: int, reason: str | None
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.ROWS", rows)
    view = asking(monkeypatch, 50, fan)[1].load_subgraph(REF, LoadRequest(limit=limit))
    assert (len(view.nodes), len(view.edges)) == (min(limit, 41), edges)
    assert left_out(view) == (reason, [])


@pytest.mark.parametrize(
    ("limit", "rows", "neighbours", "reason"),
    [
        (40, 40, 40, None),
        (100, 10, 10, "row limit"),
        (5, 10, 5, "node limit"),
        (9, 10, 9, "node limit"),
        # As many rows as nodes: a higher node limit does not bring more.
        (10, 10, 10, "row limit"),
    ],
)
def test_an_expansion_says_which_limit_it_reached(
    monkeypatch: pytest.MonkeyPatch, limit: int, rows: int, neighbours: int, reason: str | None
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.ROWS", rows)
    seed = EntityLocator(classIri=NS + "C0", keys={NS + "k0": "K-0"})
    request = ExpandRequest(seeds=[seed], limit=limit)
    view = asking(monkeypatch, 50, fan)[1].expand_nodes(REF, request)
    assert (len(view.nodes), left_out(view)) == (1 + neighbours, (reason, []))


def test_more_nodes_than_fit_are_the_node_limit_also_where_the_rows_ran_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.ROWS", 10)

    # Two hubs at 6 nodes each make 12 rows, more than are taken, and there is room for 6 nodes.
    def hubs(text: str, names: list[str]) -> Rows:
        rows = fan(text.replace("K-1", "K-0"), names)
        other = [{k: v.replace("K-0", "K-1") for k, v in row.items()} for row in rows]
        return rows + [row for row in other if row not in rows]

    seeds = [EntityLocator(classIri=NS + "C0", keys={NS + "k0": key}) for key in ("K-0", "K-1")]
    request = ExpandRequest(seeds=seeds, limit=6)
    view = asking(monkeypatch, 50, hubs)[1].expand_nodes(REF, request)
    assert (len(view.nodes), left_out(view)) == (8, ("node limit", []))


def test_rows_given_up_for_a_graph_that_can_be_drawn_are_a_row_limit() -> None:
    turtle = PREFIXES + ":Hub a owl:Class ; phys:collectionName 'Hub' ; owl:hasKey ( :k ) .\n"
    turtle += ":k a owl:DatatypeProperty ; rdfs:domain :Hub ; rdfs:range xsd:string .\n"
    turtle += "".join(
        f":r{i} a owl:ObjectProperty ; rdfs:domain :Hub ; rdfs:range :Hub ;\n"
        f"    phys:edgeCollectionName 'r{i}' .\n"
        for i in range(16)
    )

    def one(text: str, names: list[str]) -> Rows:
        link = re.search(rf"\?(\w+) <{NS}r\d+> \?(\w+)", text)
        keys = {name: key for name, key in re.findall(rf"\?(\w+) <{NS}k> \?(\w+)", text)}
        if link is None:
            wanted = re.findall(r'"(\w+)"', text)
            return [{names[0]: key.lower(), names[1]: key} for key in wanted]
        near, far = link[1], link[2]
        return [
            {near: f"s{i}", keys[near]: f"S{i}", far: f"t{j}", keys[far]: f"T{j}"}
            for j in range(100)
            for i in range(100)
        ]

    # Every query is read in full. Together they have 160,000 edges, and 150,000 are the most.
    seeds = [EntityLocator(classIri=NS + "Hub", keys={NS + "k": f"S{i}"}) for i in range(100)]
    request = ExpandRequest(seeds=seeds, limit=2_000, direction="out")
    view = backend(Source(one), turtle).expand_nodes(REF, request)
    assert len(view.edges) == 80_000 and left_out(view) == ("row limit", [])


def test_the_services_own_cap_is_a_row_limit() -> None:
    asked = backend(Source(fan, cap=25), LINE)
    view = asked.load_subgraph(REF, LoadRequest(limit=100))
    assert len(view.nodes) == 26 and left_out(view)[0] == "row limit"


def test_nothing_found_before_the_requests_ran_out_is_not_an_empty_graph(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def last(text: str, names: list[str]) -> Rows:
        return line(text, names) if a("C3") in text else []

    view = asking(monkeypatch, 3, last)[1].load_subgraph(REF, LoadRequest())
    assert view.nodes == [] and left_out(view) == ("request limit", ["C3"])


def test_an_expansion_says_which_relationships_it_left_out(monkeypatch: pytest.MonkeyPatch) -> None:
    seed = EntityLocator(classIri=NS + "C1", keys={NS + "k1": "K-1"})
    request = ExpandRequest(seeds=[seed])
    whole = asking(monkeypatch, 50)[1].expand_nodes(REF, request)
    assert [n.label for n in whole.nodes] == ["K-0", "K-1", "K-2"] and left_out(whole) == (None, [])
    # One for the node itself, and one for the first of its two relationships.
    source, asked = asking(monkeypatch, 2)
    some = asked.expand_nodes(REF, request.model_copy(update={"hops": 2}))
    assert len(source.requests) == 2 and len(some.nodes) == 2
    reason, unasked = left_out(some)
    # Its second, and what the second hop would have asked about the node that was found.
    assert reason == "request limit" and {"r1", "r3"} <= set(unasked)


def test_a_node_that_was_not_asked_for_is_not_gone(monkeypatch: pytest.MonkeyPatch) -> None:
    def nowhere(text: str, names: list[str]) -> Rows:
        return []

    seeds = [EntityLocator(classIri=f"{NS}C{i}", keys={f"{NS}k{i}": f"K-{i}"}) for i in (0, 1)]
    request = ExpandRequest(seeds=seeds)
    view = asking(monkeypatch, 1, nowhere)[1].expand_nodes(REF, request)
    assert isinstance(view, SparqlProjection)
    assert view.nodes == [] and left_out(view) == ("request limit", ["C1"])
    gone = asking(monkeypatch, 2, nowhere)[1]
    assert refusal(lambda: gone.expand_nodes(REF, request)).code == "NODE_NOT_FOUND"


def test_a_summary_keeps_within_the_requests_too(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.BATCH", 1)
    asked: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(200, json={"bindings": [{"n0": 5}]})

    source = ArangoSource(REF, service(answer, LINE), requests=3)
    summary = LoadRequest(abstractionLevel="classSummary")
    view = ArangoSparqlBackend([source]).load_subgraph(REF, summary)
    assert len(asked) == 3
    # The count that is missing is said to be.
    assert [n.label for n in view.nodes if n.attribute_state] == ["C3"]


def answering_aql(one: Callable[[str, list[str]], Rows]) -> Answer:
    """As the service answers: with the AQL that it ran."""
    source = Source(one)

    def answer(request: httpx.Request) -> httpx.Response:
        said = json.loads(source(request).content)
        return httpx.Response(200, json=said | {"aql": f"FOR secret_{len(source.requests)}"})

    return answer


def test_each_node_and_edge_cites_the_sparql_that_found_it() -> None:
    view = backend(answering_aql(line), LINE).load_subgraph(REF, LoadRequest())
    texts = [one["sparql"] for one in view.citations]
    assert len(texts) == 8 and len(view.nodes) == len(view.edges) == 4
    assert all(one.keys() == {"sourceId", "kind", "sparql"} for one in view.citations)
    for node in view.nodes:
        assert node.provenance is not None and node.primary_class is not None
        own = [texts[place] for place in node.provenance.cites or []]
        number = int(node.primary_class[-1])
        # Its class, and the relationships to and from it.
        wanted = [a(f"C{number}"), p(f"r{number}"), p(f"r{(number - 1) % 4}")]
        assert len(own) == 3 and all(any(text in one for one in own) for text in wanted)
    for edge in view.edges:
        assert edge.provenance is not None and edge.property is not None
        [place] = edge.provenance.cites or []
        assert f"<{edge.property}>" in texts[place]


def test_a_query_that_is_cited_says_what_it_does() -> None:
    turtle = LINE.replace(
        ":k1 a owl:DatatypeProperty ;", ":k1 a owl:DatatypeProperty ; rdfs:label 'Key\\n1' ;"
    )
    assert turtle != LINE
    shown = backend(answering_aql(line), turtle)
    listed = shown.load_subgraph(REF, LoadRequest(classIris=[NS + "C1"]))
    assert listed.citations[0]["sparql"] == (
        f"""# Lists instances of C1.
# Reads Key 1.
SELECT ?c1 ?k1
WHERE {{
  ?c1 a <{NS}C1> .
  OPTIONAL {{ ?c1 <{NS}k1> ?k1 . }}
}}
ORDER BY ?k1 ?c1 LIMIT 201"""
    )
    seed = EntityLocator(classIri=NS + "C1", keys={NS + "k1": "K-1"})
    texts = [
        one["sparql"]
        for one in shown.expand_nodes(REF, ExpandRequest(seeds=[seed])).citations
        if "sparql" in one
    ]
    firsts = [text.split("\n")[0] for text in texts]
    # The far end has no class in the query. The ontology has one there.
    assert {"# Follows r0 from C0 to C1.", "# Follows r1 from C1 to C2."} < set(firsts)
    assert "# Looks up 1 instance of C2 by k2." in firsts
    [out] = [text for text in texts if text.startswith("# Follows r1 ")]
    assert out.split("\n")[1:4] == [
        "# Only for 1 instance of C1, named by Key 1.",
        "# Reads Key 1, k2.",
        "SELECT ?c1 ?k1 ?c2 ?k2",
    ]


def test_a_query_for_many_nodes_says_that_its_filter_names_them() -> None:
    def both(text: str, names: list[str]) -> Rows:
        """Two of the seeds are there, and one C0 leads to each."""
        found = [(f"y{n}", f"x{n}", f"K-{n}", f"J-{n}") for n in (1, 2)]
        if f"<{NS}r0>" in text:
            return [dict(zip(names, row, strict=True)) for row in found]
        near = f"a <{NS}C1>" in text
        return [{names[0]: row[1 if near else 0], names[1]: row[2 if near else 3]} for row in found]

    seeds = [EntityLocator(classIri=NS + "C1", keys={NS + "k1": f"K-{n}"}) for n in range(20)]
    asked = backend(answering_aql(both), LINE)
    view = asked.expand_nodes(REF, ExpandRequest(seeds=[*seeds, seeds[0]], direction="in"))
    texts = [one["sparql"] for one in view.citations if "sparql" in one]
    [back] = [text for text in texts if f"<{NS}r0>" in text]
    assert back.startswith(
        f"""# Follows r0 from C0 to C1.
# Only for 20 instances of C1, named by k1.
# Reads k1, k0.
SELECT ?c0 ?c1 ?k1 ?k0
WHERE {{
  ?c0 a <{NS}C0> .
  ?c0 <{NS}r0> ?c1 .
  ?c1 <{NS}k1> ?k1 .
  FILTER(?k1 IN ("K-0", "K-1", """
    )
    assert "# Looks up 20 instances of C1 by k1." in [text.split("\n")[0] for text in texts]


def test_what_a_reader_is_shown_leaves_values_and_repeats_alone() -> None:
    query = Query("q1")
    one, other = query.entity(), query.entity()
    for entity in (one, other):
        query.typed(entity, NS + "HTTPServer")
        name = query.value(entity, NS + "2nd-name")
        query.one_of([(NS + "2nd-name", name)], [{NS + "2nd-name": 'a \\" ?q1e0} ORDER BY'}], {})
    query.linked(one, NS + "linked", other)
    shown = query.shown(5, {}, {})
    assert "SELECT ?httpServer ?httpServer2 ?value ?value2\n" in shown
    assert shown.count('?q1e0} ORDER BY"') == shown.count("?q1") == 2
    assert "}\nORDER BY ?httpServer" in shown
    # The same of both ends is said once.
    assert shown.startswith(
        "# Follows linked from HTTPServer to HTTPServer.\n"
        "# Only for 1 instance of HTTPServer, named by 2nd-name.\n# Reads 2nd-name.\nSELECT"
    )


def test_an_end_that_the_ontology_leaves_open_has_no_class_for_a_reader() -> None:
    def shown(ends: dict[str, tuple[str | None, str | None]]) -> str:
        query = Query("q1")
        owner, account = query.entity(), query.entity()
        query.typed(account, NS + "Account")
        query.linked(account, NS + "ownedBy", owner)
        key = query.value(owner, NS + "partyId")
        query.one_of([(NS + "partyId", key)], [{NS + "partyId": f"P-{n}"} for n in (1, 2, 2)], {})
        return query.shown(5, {NS + "Party": "Party", NS + "ownedBy": "Owned by"}, ends)

    open_ = shown({})
    assert open_.startswith(
        "# Follows Owned by from Account.\n# Only for 2 instances, named by partyId.\n"
        "# Reads partyId.\nSELECT ?node ?account ?partyId\n"
    )
    one = shown({NS + "ownedBy": (NS + "Person", NS + "Party")})
    # What the query says of an end stands. The ontology fills in the other.
    assert one.startswith(
        "# Follows Owned by from Account to Party.\n"
        "# Only for 2 instances of Party, named by partyId.\n"
        "# Reads partyId.\nSELECT ?party ?account ?partyId\n"
    )
    assert one.split("SELECT")[1] == open_.split("SELECT")[1].replace("?node", "?party")


@pytest.mark.parametrize("cite_aql", [False, True])
def test_a_node_says_what_each_of_its_queries_gave(cite_aql: bool) -> None:
    asked = service(answering_aql(line), LINE)
    host = ArangoSparqlBackend([ArangoSource(REF, asked, cite_aql=cite_aql)])
    seed = EntityLocator(classIri=NS + "C1", keys={NS + "k1": "K-1"})
    view = host.expand_nodes(REF, ExpandRequest(seeds=[seed]))
    [node] = [n for n in view.nodes if n.primary_class == NS + "C1"]
    assert node.provenance is not None and node.provenance.gave is not None
    cites = node.provenance.cites or []
    assert len(cites) == len(node.provenance.gave)
    found = set()
    for place, gave in zip(cites, node.provenance.gave, strict=True):
        sparql = view.citations[place].get("sparql")
        if sparql is None:  # what the service ran, for several queries at once
            assert gave == {}
            continue
        links = [each["property"] for each in gave.get("relationships", [])]
        assert all(f"<{iri}>" in sparql for iri in [*gave.get("properties", []), *links])
        found.update(links)
    linked = {e.property for e in view.edges if node.id in (e.source, e.target)}
    assert found == linked and linked


def test_what_a_query_gave_names_no_node_that_is_left_out() -> None:
    seed = EntityLocator(classIri=NS + "C1", keys={NS + "k1": "K-1"})
    source = backend(answering_aql(line), LINE)
    named = []
    for limit in (1, 200):
        view = source.expand_nodes(REF, ExpandRequest(seeds=[seed], limit=limit))
        there = {node.id for node in view.nodes}
        links = [
            link
            for node in view.nodes
            for gave in (node.provenance and node.provenance.gave) or []
            for link in gave.get("relationships", [])
        ]
        assert links and all(link["count"] == 1 for link in links)
        assert all(link["node"] in there for link in links if "node" in link)
        named.append(all("node" in link for link in links))
    assert named == [False, True]


def test_what_ran_for_nothing_that_is_shown_is_not_cited() -> None:
    view = backend(answering_aql(line), LINE).load_subgraph(REF, LoadRequest(limit=1))
    assert len(view.nodes) == 1
    cites = [place for n in view.nodes if n.provenance for place in n.provenance.cites or []]
    assert cites == list(range(len(view.citations)))
    assert not any(a("C2") in one["sparql"] for one in view.citations)


def test_the_aql_is_told_only_if_the_host_says_so() -> None:
    def ask(cite_aql: bool) -> list[Any]:
        asked = service(answering_aql(line), LINE)
        host = ArangoSparqlBackend([ArangoSource(REF, asked, cite_aql=cite_aql)])
        seed = EntityLocator(classIri=NS + "C1", keys={NS + "k1": "K-1"})
        return [
            host.load_subgraph(REF, LoadRequest()),
            host.expand_nodes(REF, ExpandRequest(seeds=[seed])),
        ]

    assert not any("secret" in view.model_dump_json() for view in ask(False))
    for view in ask(True):
        ran = [one for one in view.citations if "nativeQuery" in one]
        # One record for a request, however many queries went with it.
        assert 0 < len(ran) == len({one["nativeQuery"] for one in ran}) < len(view.citations) / 2
        assert all(one["nativeLanguage"] == "AQL" and "sparql" not in one for one in ran)
        for element in (*view.nodes, *view.edges):
            own = [view.citations[place] for place in element.provenance.cites]
            assert {"sparql", "nativeQuery"} <= {name for one in own for name in one}


@pytest.mark.parametrize("cite_aql", [False, True])
@pytest.mark.parametrize("limit", [1, 200])
def test_the_answer_to_a_query_cites_that_query(cite_aql: bool, limit: int) -> None:
    query = f"SELECT ?id {{ ?a a <{NS}Account> ; <{NS}accountId> ?id }}"
    patterns = [
        {
            "subject": {"var": "a"},
            "predicate": {"iri": NS + "accountId"},
            "object": {"var": "id"},
            "kind": "property",
        }
    ]
    body = {
        "bindings": [{"a": f"x{i}", "id": f"A-{i}"} for i in range(2)],
        "graph": {"patterns": patterns},
        "aql": "FOR secret",
    }
    asked = service(lambda _: httpx.Response(200, json=body))
    host = ArangoSparqlBackend([ArangoSource(REF, asked, cite_aql=cite_aql)])
    view = host.execute_query(REF, "sparql", query, {}, limit=limit)
    assert isinstance(view, SparqlProjection) and len(view.nodes) == min(limit, 2)
    aql = {"nativeQuery": "FOR secret", "nativeLanguage": "AQL"} if cite_aql else {}
    assert view.citations == [{"sourceId": "bank", "kind": "arangodb", "sparql": query} | aql]
    assert all(n.provenance and n.provenance.cites == [0] for n in view.nodes)


def test_a_call_needs_a_request() -> None:
    with pytest.raises(ValueError, match="at least one"):
        ArangoSource(REF, service(nothing), requests=0)


def test_the_ready_server_takes_the_number_of_requests(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from cgv_backend.adapters.arangodb import server

    file = tmp_path / "line.ttl"
    file.write_text(LINE, encoding="utf-8")
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.BATCH", 1)
    monkeypatch.setenv("ARANGO_URL", "http://database")
    monkeypatch.setenv("ARANGO_DB", "line")
    monkeypatch.setenv("CGV_ONTOLOGY", str(file))
    monkeypatch.delenv("CGV_ALLOWED_HOSTS", raising=False)
    client = httpx.Client(
        transport=httpx.MockTransport(answering_aql(line)), base_url="http://source"
    )
    monkeypatch.setattr(server, "connect", lambda *_, **__: client)
    for wrong in ("0", "-3", "many"):
        monkeypatch.setenv("CGV_SPARQL_REQUESTS", wrong)
        with pytest.raises(SystemExit, match="CGV_SPARQL_REQUESTS"):
            server.from_environment()

    def loaded() -> Any:
        api = TestClient(server.from_environment(), base_url="http://localhost")
        return api.post("/api/v1/sources/line/load", json={}).json()

    monkeypatch.setenv("CGV_SPARQL_REQUESTS", "6")
    monkeypatch.setenv("CGV_CITE_AQL", "yes")
    with pytest.raises(SystemExit, match="CGV_CITE_AQL"):
        server.from_environment()
    monkeypatch.setenv("CGV_CITE_AQL", "1")
    assert any("nativeQuery" in one for one in loaded()["citations"])
    monkeypatch.delenv("CGV_CITE_AQL")
    body = loaded()
    assert body["citations"] and not any("nativeQuery" in one for one in body["citations"])
    assert body["meta"]["truncated"] == {"shown": 4, "reason": "request limit"}
    assert body["report"]["unasked"] == [NS + "r2", NS + "r3"]
    monkeypatch.delenv("CGV_SPARQL_REQUESTS")
    assert len(loaded()["edges"]) == 4


# What the source cannot be asked about.

GAPS = (
    PREFIXES
    + """
:Account a owl:Class ; owl:hasKey ( :accountId ) .
:Checking a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "Checking" .
:Branch a owl:Class .
:Region a rdfs:Class .
:accountId a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:tag a owl:DatatypeProperty ; rdfs:domain :Account ; phys:multiValued "true" .
:transfersTo a owl:ObjectProperty ; rdfs:domain :Account ; rdfs:range :Account ;
    phys:edgeCollectionName "transfersTo" .
:branch a owl:ObjectProperty ; rdfs:domain :Account ; rdfs:range :Branch ;
    phys:mappingStyle "FOREIGN_KEY" .
"""
)


def chain(text: str, names: list[str]) -> Rows | None:
    """A-0 to A-1 to A-2, all of them checking accounts."""
    if a("Branch") in text or a("Account") in text:
        return None
    wanted = re.search(r"IN \((.*?)\)", text)
    held = json.loads(f"[{wanted[1]}]") if wanted else ["A-0", "A-1", "A-2"]
    if p("transfersTo") in text:
        if re.search(rf"\?{names[0]} <{NS}transfersTo>", text) is None:
            return []
        last = names.index(next(n for n in names if "e" in n and n != names[0]))
        out = []
        for key in held:
            at = int(key[2:])
            if at < 2:
                row = {names[0]: f"x{at}", names[1]: key, names[last]: f"x{at + 1}"}
                out.append(row | {n: f"A-{at + 1}" for n in names[last + 1 :]})
        return out
    if p("tag") in text:
        return [
            {names[0]: f"x{k[2:]}", names[1]: k, names[2]: tag} for k in held for tag in ("a", "b")
        ]
    return [{names[0]: f"x{key[2:]}", names[1]: key} for key in held]


def test_a_load_shows_what_there_is_and_says_what_it_could_not_ask() -> None:
    source = Source(chain)
    view = backend(source, GAPS).load_subgraph(REF, LoadRequest())
    assert [n.label for n in view.nodes] == ["A-0", "A-1", "A-2"]
    assert len(view.edges) == 2
    assert all((n.attributes or {})[NS + "tag"] == ["a", "b"] for n in view.nodes)
    assert view.meta is not None and view.meta.partial is True
    report = view.model_dump(by_alias=True)["report"]
    assert report["unavailable"] == [NS + "Branch", NS + "Region", NS + "branch"]
    assert not source.about(p("branch")) and not source.about(a("Region"))


def test_values_that_come_one_to_a_row_do_not_use_up_the_limit() -> None:
    view = backend(Source(chain), GAPS).load_subgraph(REF, LoadRequest(limit=2))
    assert [n.label for n in view.nodes] == ["A-0", "A-1"]
    assert all((n.attributes or {})[NS + "tag"] == ["a", "b"] for n in view.nodes)


def test_two_hops_through_a_parent_that_is_not_stored() -> None:
    start = EntityLocator(classIri=NS + "Checking", keys={NS + "accountId": "A-0"})
    request = ExpandRequest(seeds=[start], hops=2)
    view = backend(Source(chain), GAPS).expand_nodes(REF, request)
    assert [n.label for n in view.nodes] == ["A-0", "A-1", "A-2"]
    assert {n.primary_class for n in view.nodes} == {NS + "Checking"}
    assert view.model_dump(by_alias=True)["report"]["unavailable"] == [NS + "branch"]
    along = ExpandRequest(seeds=[start], propertyIris=[NS + "branch"])
    asked = backend(Source(chain), GAPS)
    assert refusal(lambda: asked.expand_nodes(REF, along)).code == "UNSUPPORTED_PROPERTY"


def pattern(turtle: str, class_iri: str, wanted: str, key: Any = "A-0", **more: Any) -> str:
    locator = EntityLocator(classIri=NS + class_iri, keys={NS + "accountId": key}, **more)
    return backend(nothing, turtle).node_pattern(REF, locator, NS + wanted)


def test_a_node_is_asked_for_by_a_class_that_can_be_named() -> None:
    assert a("Checking") in pattern(GAPS, "Checking", "Checking")
    # The parent is stored as its subclasses only.
    assert a("Checking") in pattern(GAPS, "Checking", "Account")
    assert a("Checking") in pattern(GAPS, "Account", "Account")
    several = GAPS + ':Savings a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "S" .'
    assert "several classes" in refusal(lambda: pattern(several, "Account", "Account")).message
    assert a("Savings") in pattern(several, "Savings", "Account")
    assert a("SavingsAccount") in pattern(TURTLE["lpg"], "Account", "SavingsAccount")
    # A class that the query alone knows is for the query to say.
    assert a("Account") in pattern(TURTLE["lpg"], "Account", "Elsewhere")


def test_a_node_whose_class_has_a_key_that_the_wanted_one_lacks() -> None:
    has_key = " ; owl:hasKey ( :accountId )"
    keyless = GAPS.replace(has_key, "").replace(
        ":Checking a owl:Class", f":Checking a owl:Class{has_key}"
    )
    assert a("Checking") in pattern(keyless, "Checking", "Account")


def test_a_node_that_is_not_there_to_start_from() -> None:
    for ask in (
        lambda: pattern(TURTLE["lpg"], "Account", "Customer"),
        lambda: pattern(TURTLE["lpg"], "Account", "Account", sourceId="other"),
    ):
        assert refusal(ask).code == "BAD_LOCATOR"


def test_a_long_number_that_may_be_a_text_is_looked_for_as_both() -> None:
    anything = TURTLE["lpg"].replace("rdfs:range xsd:string", "rdfs:comment ''")
    text = pattern(anything, "Account", "Account", "90071992547409931")
    assert '?part0 = "90071992547409931" || ?part0 = 90071992547409931' in text


def test_what_the_mapping_says_can_be_asked() -> None:
    ontology, storage = read_turtle(GAPS, ONTOLOGY_REF)
    assert storage.only_a_parent == {NS + "Account"}
    assert storage.unknown == {NS + "Region"}
    assert storage.not_edges == {NS + "branch"}
    assert storage.one_to_a_row == {NS + "tag"}
    unsupported = {q.iri for q in ontology.properties if q.unsupported_in_mvp}
    assert unsupported == {NS + "branch"}


def test_a_property_below_label_names_the_instances() -> None:
    turtle = (
        GAPS
        + """
:called rdfs:subPropertyOf rdfs:label .
:title a owl:DatatypeProperty ; rdfs:subPropertyOf :called ; rdfs:domain :Account, :Branch .
"""
    )
    ontology, _ = read_turtle(turtle, ONTOLOGY_REF)
    named = {c.iri: c.label_property for c in ontology.classes if c.label_property}
    assert named == {NS + "Account": NS + "title", NS + "Branch": NS + "title"}


def test_a_naming_property_without_a_domain_is_for_classes_without_another() -> None:
    turtle = (
        GAPS
        + """
:called a owl:DatatypeProperty ; rdfs:subPropertyOf rdfs:label .
:title a owl:DatatypeProperty ; rdfs:subPropertyOf rdfs:label ; rdfs:domain :Account .
:Saving a owl:Class ; rdfs:subClassOf :Account .
"""
    )
    ontology, _ = read_turtle(turtle, ONTOLOGY_REF)
    named = {c.iri: c.label_property for c in ontology.classes}
    assert named[NS + "Account"] == NS + "title" and named[NS + "Branch"] == NS + "called"
    # It has its parent's.
    assert named[NS + "Saving"] is None


def test_a_union_of_classes_as_a_domain() -> None:
    turtle = (
        GAPS + ":owns a owl:ObjectProperty ; rdfs:domain [ owl:unionOf ( :Branch :Account ) ] ."
    )
    ontology, _ = read_turtle(turtle, ONTOLOGY_REF)
    owns = next(q for q in ontology.properties if q.iri == NS + "owns")
    assert owns.domain == [NS + "Account", NS + "Branch"]


def test_neighbours_of_several_classes_are_known_by_their_class() -> None:
    turtle = (
        PREFIXES
        + """
:Account a owl:Class ; phys:collectionName "Account" ; owl:hasKey ( :accountId ) .
:Person a owl:Class ; phys:collectionName "Person" ; owl:hasKey ( :taxId ) .
:Company a owl:Class ; phys:collectionName "Company" ; owl:hasKey ( :taxId ) .
:accountId a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:taxId a owl:DatatypeProperty ; rdfs:domain :Person, :Company ; rdfs:range xsd:string .
:ownedBy a owl:ObjectProperty ; rdfs:domain :Account ; rdfs:range :Person, :Company ;
    phys:edgeCollectionName "ownedBy" .
"""
    )

    def one(text: str, names: list[str]) -> Rows:
        if p("ownedBy") in text:
            if a("Person") not in text:
                return []
            row = {n: "T-1" for n in names if "v" in n} | {names[0]: "x0", names[1]: "A-0"}
            return [row | {next(n for n in names[1:] if "e" in n): "y1"}]
        return [{names[0]: "x0", names[1]: "A-0"}] if a("Account") in text else []

    start = EntityLocator(classIri=NS + "Account", keys={NS + "accountId": "A-0"})
    view = backend(Source(one), turtle).expand_nodes(REF, ExpandRequest(seeds=[start]))
    owner = next(n for n in view.nodes if n.label == "T-1")
    assert (owner.primary_class, owner.identity_kind) == (NS + "Person", "canonical")


# Queries, tenants and time.


def test_a_query_with_a_limit_draws_only_what_its_answer_holds() -> None:
    bodies: list[dict[str, Any]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        if not body["graph"]:
            return httpx.Response(200, json={"bindings": [{"id": "A-2"}]})
        rows = [{"a": f"x{i}", "id": f"A-{i}"} for i in range(4)]
        pattern = {
            "subject": {"var": "a"},
            "predicate": {"iri": NS + "accountId"},
            "object": {"var": "id"},
            "kind": "property",
        }
        shape = {"patterns": [pattern], "widened": True}
        return httpx.Response(200, json={"bindings": rows, "graph": shape})

    query = f"SELECT ?id WHERE {{ ?a <{NS}accountId> ?id }}"
    limited = backend(answer).execute_query(REF, "sparql", query + " limit 1", {})
    assert [n.label for n in limited.nodes] == ["A-2"]
    assert [body["graph"] for body in bodies] == [False, True]
    assert len(backend(answer).execute_query(REF, "sparql", query, {}).nodes) == 4
    assert [body["graph"] for body in bodies] == [False, True, True]


@pytest.mark.parametrize(
    ("code", "said", "message"),
    [
        (
            "E_SPARQL_PARSE",
            "failed to parse SPARQL: Expected SelectQuery, found '?'  (at char 9), (line:2, col:5)",
            "The query cannot be read. Expected SelectQuery, found '?' (line 2, column 5)",
        ),
        ("E_SPARQL_PARSE", "secret_accounts", "The query cannot be read."),
        (
            "E_SCHEMA_RESOLVE",
            "secret_accounts",
            "The query names something that is not in the ontology.",
        ),
        (
            "E_SPARQL_UNSUPPORTED",
            "secret_accounts",
            "The query has something in it that this source cannot answer.",
        ),
    ],
)
@pytest.mark.parametrize("ending", ["", " LIMIT 1"])
def test_a_query_that_is_wrong_says_what_to_change(
    code: str, said: str, message: str, ending: str
) -> None:
    refused = httpx.Response(422, json={"detail": {"code": code, "error": said}})
    asked = backend(lambda _: refused)
    error = refusal(lambda: asked.execute_query(REF, "sparql", "SELECT ?a" + ending, {}))
    assert (error.code, error.message) == ("BAD_QUERY", message)
    assert said in (error.detail or "")


@pytest.mark.parametrize("detail", ["secret_accounts", {"code": "E_AQL_1203"}, {"code": 7}, None])
def test_another_refusal_of_a_query_keeps_the_store_out_of_the_message(detail: Any) -> None:
    asked = backend(lambda _: httpx.Response(400, json={"detail": detail}))
    error = refusal(lambda: asked.execute_query(REF, "sparql", "SELECT ?a", {}))
    assert (error.code, error.message) == ("SOURCE_REFUSED", "The source refused the query.")


@pytest.mark.parametrize("form", ["ASK { ?a a :B }", "construct { ?a a :B } { }", "DESCRIBE :a"])
def test_only_a_select_is_drawn(form: str) -> None:
    prologue = "# SELECT\nBASE <http://x/#>\nPREFIX : <http://x/#> prefix b-c: <u:y>\n"
    asked = backend(nothing)
    error = refusal(lambda: asked.execute_query(REF, "sparql", prologue + form, {}))
    assert error.code == "BAD_QUERY" and "SELECT" in error.message
    assert asked.execute_query(REF, "sparql", prologue + "SELECT ?ask { }", {}).nodes == []


def test_the_tenant_of_the_ids_is_the_tenant_that_is_read() -> None:
    seen: list[str | None] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("X-Tenant-Id"))
        return nothing(request)

    shared = service(answer)
    refs = [REF.model_copy(update={"source_id": t, "tenant_id": t}) for t in ("acme", "demo")]
    asked = ArangoSparqlBackend([ArangoSource(ref, shared) for ref in refs])
    for ref in refs:
        asked.load_subgraph(ref, LoadRequest())
    assert list(dict.fromkeys(seen)) == ["acme", "demo"]

    client = httpx.Client(base_url="http://source", headers={"X-Tenant-Id": "demo"})
    for ref in (refs[0], REF):
        with pytest.raises(ValueError, match="another tenant"):
            ArangoSource(ref, SparqlService(client))


def test_the_time_for_the_ontology_counts() -> None:
    given: list[float] = []

    def answer(request: httpx.Request) -> httpx.Response:
        given.append(request.extensions["timeout"]["read"])
        if request.url.path == "/schema/owl":
            time.sleep(0.05)
            return httpx.Response(200, json={"status": "ready", "turtle": TURTLE["lpg"]})
        return nothing(request)

    backend(answer, None).execute_query(REF, "sparql", "SELECT", {}, timeout_ms=1000)
    assert given[0] == 1.0 and given[1] <= 0.95


def test_a_class_that_cannot_be_counted_does_not_stop_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The refused class has a batch to itself.
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.BATCH", 3)

    def answer(request: httpx.Request) -> httpx.Response:
        text = json.loads(request.content)["sparql"]
        if "SavingsAccount" in text:
            return httpx.Response(400, text="collection not found")
        return httpx.Response(200, json={"bindings": [{f"n{i}": 5} for i in range(3)]})

    view = backend(answer).load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
    states = {n.label: n.attribute_state for n in view.nodes}
    assert states["Savings account"] == {"instanceCount": "partial"}
    assert not states["Customer"]


SUMMARY = LoadRequest(abstractionLevel="classSummary")


def link_counts(view: Any) -> dict[str | None, int | None]:
    return {
        e.label: (e.attributes or {}).get("instanceCount")
        for e in view.edges
        if e.label != "Subclass of"
    }


def test_a_summary_counts_the_links_as_well() -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(json.loads(request.content)["sparql"])
        return httpx.Response(200, json={"bindings": [{f"n{i}": 7} for i in range(4)]})

    view = backend(answer).load_subgraph(REF, SUMMARY)
    assert link_counts(view) == {"Has customer": 7, "transfersTo": 7}
    # From neither end: the relationship is from this class alone, and with both ends the database
    # compares every link with every instance.
    links = "".join(text for text in asked if "COUNT(?e" in text)
    assert links.count("COUNT(") == 2
    assert " a <" not in links


# A class that is stored only as its two subclasses, and a relationship from it and from another.
SEVERAL = (
    PREFIXES
    + """
:Account a owl:Class ; owl:hasKey ( :accountId ) .
:Vendor a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "Vendor" .
:Buyer a owl:Class ; rdfs:subClassOf :Account ; phys:collectionName "Buyer" .
:Shop a owl:Class ; phys:collectionName "Shop" ; owl:hasKey ( :accountId ) .
:Bank a owl:Class ; phys:collectionName "Bank" ; owl:hasKey ( :accountId ) .
:accountId a owl:DatatypeProperty ; rdfs:domain :Account, :Shop, :Bank ; rdfs:range xsd:string .
:heldAt a owl:ObjectProperty ; rdfs:label "Held at" ; rdfs:domain :Account, :Shop ;
    rdfs:range :Bank ; phys:edgeCollectionName "heldAt" .
"""
)


def test_a_link_from_an_instance_of_two_classes_is_not_counted_twice() -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(json.loads(request.content)["sparql"])
        return httpx.Response(200, json={"bindings": [{f"n{i}": 7} for i in range(5)]})

    view = backend(answer, SEVERAL).load_subgraph(REF, SUMMARY)
    counts = {
        e.source: (e.attributes or {}).get("instanceCount")
        for e in view.edges
        if e.label != "Subclass of"
    }
    # A shop has one class to ask for. An account may be a vendor and a buyer.
    assert counts == {f"{NS}Shop": 7, f"{NS}Account": None}
    [links] = [text for text in asked if "heldAt" in text]
    assert links.count(" a <") == 1 and f"a <{NS}Shop>" in links


@pytest.mark.parametrize(("status", "last"), [(500, None), (504, 5)])
def test_the_counts_of_links_until_a_failure_are_kept(status: int, last: int | None) -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(json.loads(request.content)["sparql"])
        failed = "bank#second>" in asked[-1]
        rows = {"bindings": [{f"n{i}": 5} for i in range(4)]}
        return httpx.Response(status) if failed else httpx.Response(200, json=rows)

    more = "".join(
        f":{name} a owl:ObjectProperty ; rdfs:label '{name}' ; rdfs:domain :Account ;\n"
        f'    rdfs:range :Customer ; phys:edgeCollectionName "{name}" .\n'
        for name in ("first", "second", "third")
    )
    view = backend(answer, TURTLE["lpg"] + more).load_subgraph(REF, SUMMARY)
    # Each has a request to itself. One that is too slow is left out, a source that fails is not
    # asked again.
    counts = link_counts(view)
    assert [counts[name] for name in ("first", "second", "third")] == [5, None, last]


def test_the_links_are_counted_by_the_inverse_that_is_stored() -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(json.loads(request.content)["sparql"])
        return httpx.Response(200, json={"bindings": [{f"n{i}": 7} for i in range(4)]})

    inverse = """:customerOf a owl:ObjectProperty ; rdfs:label "Customer of" ;
    owl:inverseOf :hasCustomer ; rdfs:domain :Customer ; rdfs:range :Account .
"""
    view = backend(answer, TURTLE["lpg"] + inverse).load_subgraph(REF, SUMMARY)
    assert link_counts(view) == {"Customer of": 7, "transfersTo": 7}
    assert "hasCustomer>" in "".join(asked) and "customerOf>" not in "".join(asked)


@pytest.mark.parametrize("status", [400, 500, 504])
def test_the_classes_are_shown_when_the_links_cannot_be_counted(status: int) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if "transfersTo" in json.loads(request.content)["sparql"]:
            return httpx.Response(status)
        return httpx.Response(200, json={"bindings": [{f"n{i}": 5} for i in range(4)]})

    view = backend(answer).load_subgraph(REF, SUMMARY)
    assert {(n.attributes or {}).get("instanceCount") for n in view.nodes} == {5}
    # One does not take along the others that were counted.
    assert link_counts(view) == {"Has customer": 5, "transfersTo": None}


def test_a_refusal_of_every_class_is_not_an_empty_summary() -> None:
    asked = backend(lambda _: httpx.Response(400))
    request = LoadRequest(abstractionLevel="classSummary")
    assert refusal(lambda: asked.load_subgraph(REF, request)).code == "SOURCE_REFUSED"


# Which nodes come back.

PARTIES = (
    PREFIXES
    + """
:Account a owl:Class ; phys:collectionName "Account" ; owl:hasKey ( :accountId ) .
:Party a owl:Class ; phys:mappingStyle "UNION" .
:Company a owl:Class ; rdfs:subClassOf :Party ; phys:collectionName "Company" ;
    owl:hasKey ( :vat ) .
:accountId a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:string .
:vat a owl:DatatypeProperty ; rdfs:domain :Company ; rdfs:range xsd:string .
:ownedBy a owl:ObjectProperty ; rdfs:domain :Account ; rdfs:range :Party ;
    phys:edgeCollectionName "ownedBy" .
"""
)
# Which company owns each account.
OWNERS = {"A-0": 1, "A-1": 1, "A-2": 2}


def parties(text: str, names: list[str]) -> Rows:
    limit = int(text.rsplit(" ", 1)[1])
    wanted = re.search(r"IN \((.*?)\)", text)
    if p("ownedBy") in text:
        held = json.loads(f"[{wanted[1]}]") if wanted else list(OWNERS)
        far = next(n for n in names[1:] if "e" in n)
        rows = [
            {names[0]: f"a/{k}", names[1]: k, far: f"c/{OWNERS[k]}"}
            | ({names[-1]: f"T-{OWNERS[k]}"} if names[-1] != far else {})
            for k in held
            if k in OWNERS
        ]
        return rows[:limit]
    if a("Account") in text:
        held = json.loads(f"[{wanted[1]}]") if wanted else list(OWNERS)
        return [{names[0]: f"a/{k}", names[1]: k} for k in held if k in OWNERS]
    if a("Party") in text:
        return [{names[0]: f"c/{i}"} for i in range(5)]
    held = json.loads(f"[{wanted[1]}]") if wanted else [f"T-{i}" for i in range(4, -1, -1)]
    return [{names[0]: f"c/{k[2:]}", names[1]: k} for k in held]


def account(key: str) -> EntityLocator:
    return EntityLocator(classIri=NS + "Account", keys={NS + "accountId": key})


@pytest.mark.parametrize("limit", [3, 5, 8])
def test_a_bounded_load_fills_its_limit_with_nodes_it_knows(limit: int) -> None:
    view = backend(Source(parties), PARTIES).load_subgraph(REF, LoadRequest(limit=limit))
    assert len(view.nodes) == limit
    assert {n.identity_kind for n in view.nodes} == {"canonical"}


def test_a_neighbour_behind_a_parent_without_a_key_is_the_loaded_node() -> None:
    asked = backend(Source(parties), PARTIES)
    whole = {n.id: n for n in asked.load_subgraph(REF, LoadRequest()).nodes}
    view = asked.expand_nodes(REF, ExpandRequest(seeds=[account("A-0")]))
    assert sorted(n.label for n in view.nodes) == ["A-0", "T-1"]
    # Not in what the queries of each found of it.
    but = {"provenance"}
    assert all(whole[n.id].model_dump(exclude=but) == n.model_dump(exclude=but) for n in view.nodes)


def test_a_shared_neighbour_does_not_crowd_out_another() -> None:
    seeds = [account(key) for key in OWNERS]
    view = backend(Source(parties), PARTIES).expand_nodes(REF, ExpandRequest(seeds=seeds, limit=2))
    assert sorted(n.label for n in view.nodes) == ["A-0", "A-1", "A-2", "T-1", "T-2"]
    assert len(view.edges) == 3
    assert view.meta is not None and view.meta.truncated is None


def test_a_node_that_is_gone_is_not_an_empty_answer() -> None:
    asked = backend(Source(parties), PARTIES)
    gone = ExpandRequest(seeds=[account("A-9")])
    assert refusal(lambda: asked.expand_nodes(REF, gone)).code == "NODE_NOT_FOUND"
    view = asked.expand_nodes(REF, ExpandRequest(seeds=[account("A-0"), account("A-9")]))
    assert view.meta is not None and view.meta.partial is True


def test_an_answer_that_the_graph_run_does_not_hold_is_refused() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if not json.loads(request.content)["graph"]:
            return httpx.Response(200, json={"bindings": [{"id": "A-99999"}]})
        body = {"bindings": [{"a": "x1", "id": "A-1"}], "truncated": True}
        return httpx.Response(200, json=body | {"graph": {"patterns": [], "widened": True}})

    query = "SELECT ?id WHERE { ?a ?b ?id } ORDER BY DESC(?id) LIMIT 1"
    view = backend(answer).execute_query(REF, "sparql", query, {})
    assert view.nodes == [] and view.meta is not None and view.meta.refusal is not None
    assert view.meta.refusal.code == "TOO_MANY_ROWS"


def test_an_answer_that_the_graph_run_lacks_is_asked_for_by_its_values() -> None:
    texts: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        texts.append(body["sparql"])
        if not body["graph"]:
            return httpx.Response(200, json={"bindings": [{"a": "x9", "id": "A-9"}]})
        pattern = {
            "subject": {"var": "a"},
            "predicate": {"iri": NS + "accountId"},
            "object": {"var": "id"},
            "kind": "property",
        }
        shape = {"patterns": [pattern], "widened": True}
        narrow = "FILTER" in body["sparql"]
        rows = [{"a": "x9", "id": "A-9"}] if narrow else [{"a": "x1", "id": "A-1"}]
        answered = {"bindings": rows, "truncated": not narrow, "graph": shape}
        return httpx.Response(200, json=answered)

    query = f"SELECT ?a ?id WHERE {{ ?a <{NS}accountId> ?id }} ORDER BY DESC(?id) LIMIT 1"
    view = backend(answer).execute_query(REF, "sparql", query, {})
    assert [node.label for node in view.nodes] == ["A-9"]
    assert view.meta is None or view.meta.refusal is None
    assert len(texts) == 3 and '?id IN ("A-9")' in texts[2]


def test_which_value_tells_rows_apart() -> None:
    def pattern(name: str, kind: str = "property", subject: str = "a") -> dict[str, Any]:
        predicate, found = {"iri": f"u:{name}"}, {"var": name}
        return {
            "subject": {"var": subject},
            "predicate": predicate,
            "object": found,
            "kind": kind,
        }

    patterns = [pattern("same"), pattern("id"), pattern("maybe"), pattern("b", "relationship")]
    rows = [
        {"a": "x1", "b": "y1", "same": "s", "id": 'A"1', "maybe": "m"},
        {"a": "x2", "b": "y2", "same": "s", "id": "A2"},
    ]
    query = "SELECT * { ?a ?p ?id } LIMIT 2"
    fewer = only_rows(query, rows, patterns, {})
    assert fewer == 'SELECT * { ?a ?p ?id  FILTER(?id IN ("A2", "A\\"1")) } LIMIT 2'
    # An entity is bound to an id of the store's own, which says nothing in a query.
    assert only_rows(query, rows, [pattern("b", "relationship")], {}) is None
    assert only_rows(query, rows * 300, patterns, {}) is None
    assert only_rows(query + " # the first two", rows, patterns, {}) is None


def test_two_tenants_of_one_source_are_kept_apart() -> None:
    seen: list[str | None] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("X-Tenant-Id"))
        return nothing(request)

    refs = [REF.model_copy(update={"tenant_id": tenant}) for tenant in ("acme", "demo")]
    sources = [ArangoSource(ref, service(answer)) for ref in refs]
    asked = ArangoSparqlBackend(sources)
    assert asked.list_sources() == refs
    asked.load_subgraph(refs[0], LoadRequest())
    assert set(seen) == {"acme"}
    assert refusal(lambda: asked.load_subgraph(REF, LoadRequest())).code == "UNKNOWN_SOURCE"
    with pytest.raises(ValueError, match="same tenant"):
        ArangoSparqlBackend([sources[0], sources[0]])
    with pytest.raises(ValueError, match="ASCII"):
        ArangoSource(REF.model_copy(update={"tenant_id": "caf\u00e9"}), service(answer))


def test_other_spellings_of_the_mapping() -> None:
    turtle = (
        PREFIXES
        + """
:Person a owl:Class ; phys:mappingStyle "RPT" .
:knows a owl:ObjectProperty ; rdfs:domain :Person ; rdfs:range :Person .
:tag a owl:DatatypeProperty ; phys:multiValued 1 .
:nick a owl:DatatypeProperty ; phys:multiValued "yes" .
"""
    )
    _, storage = read_turtle(turtle, ONTOLOGY_REF)
    assert storage.not_edges == set()
    assert storage.one_to_a_row == {NS + "tag", NS + "nick"}
