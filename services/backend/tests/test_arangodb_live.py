"""The ArangoDB backend against a real database, through the real `arango-sparql-py` service.

The same bank in two layouts must be the same graph and the same picture (`CGV-FR-5`).
Set `CGV_TEST_ARANGO_URL` to a throwaway ArangoDB on this machine (user root, password in
`CGV_TEST_ARANGO_PASSWORD`). The tests replace the databases `cgv_test_lpg` and `cgv_test_pg`.
"""

from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterator
from functools import partial
from typing import Any
from urllib.parse import urlsplit

import pytest
from bank import NS, TURTLE, store

from cgv_backend._core import call
from cgv_backend.adapters.arangodb import ArangoSource, ArangoSparqlBackend, SparqlService
from cgv_backend.errors import BackendError
from cgv_backend.protocol import (
    ConceptualBackend,
    ExpandRequest,
    GraphNode,
    GraphView,
    LoadRequest,
    OntologyRef,
    SavedTemplate,
    SourceRef,
    TemplateInput,
)
from cgv_backend.templates import fill_from_nodes, write_template

URL = os.environ.get("CGV_TEST_ARANGO_URL", "")
PASSWORD = os.environ.get("CGV_TEST_ARANGO_PASSWORD", "")
pytestmark = pytest.mark.skipif(not URL, reason="CGV_TEST_ARANGO_URL is not set")

REF = SourceRef(
    backendKind="arangodb",
    sourceId="bank",
    displayName="Bank",
    ontologyRef=OntologyRef(system="external", ontology_id="bank", version="1"),
)
Backends = dict[str, ArangoSparqlBackend]
Stores = dict[str, Any]


@pytest.fixture(scope="module")
def backends() -> Iterator[Backends]:
    assert urlsplit(URL).hostname in ("localhost", "127.0.0.1"), "only a database on this machine"
    # The service reads these when it is imported. The ontology is always sent, so it needs no
    # schema analyzer.
    os.environ.update(
        ARANGO_URL=URL, ARANGO_USER="root", ARANGO_PASSWORD=PASSWORD, ARANGO_DB="_system"
    )
    os.environ["SCHEMA_ANALYZER_REQUIRED"] = "false"
    # The tests together ask more often than its default allows.
    os.environ["COMPUTE_RATE_LIMIT_PER_MINUTE"] = "10000"
    from arango import ArangoClient
    from arango_sparql.service.app import app
    from fastapi.testclient import TestClient

    arango = ArangoClient(hosts=URL)
    system = arango.db("_system", username="root", password=PASSWORD)
    made: Backends = {}
    for layout, turtle in TURTLE.items():
        name = f"cgv_test_{layout}"
        system.delete_database(name, ignore_missing=True)
        system.create_database(name)
        store(arango.db(name, username="root", password=PASSWORD), layout)
        client = TestClient(app)
        login = {"url": URL, "database": name, "username": "root", "password": PASSWORD}
        client.headers["X-Arango-Session"] = client.post("/connect", json=login).json()["token"]
        made[layout] = ArangoSparqlBackend(
            [ArangoSource(REF, SparqlService(client, turtle=turtle))]
        )
    yield made
    for layout in TURTLE:
        system.delete_database(f"cgv_test_{layout}", ignore_missing=True)
    arango.close()


@pytest.fixture
def stores(backends: Backends) -> Iterator[Stores]:
    """The databases themselves."""
    from arango import ArangoClient

    arango = ArangoClient(hosts=URL)
    yield {
        layout: arango.db(f"cgv_test_{layout}", username="root", password=PASSWORD)
        for layout in backends
    }
    arango.close()


def same(backends: Backends, ask: Any) -> GraphView:
    """What both layouts answer, which must not differ or give either of them away."""
    views: dict[str, GraphView] = {layout: ask(backend) for layout, backend in backends.items()}
    shown = {layout: view.model_dump_json(by_alias=True) for layout, view in views.items()}
    assert shown["lpg"] == shown["pg"]

    pictures = []
    for layout, backend in backends.items():
        ontology = backend.get_ontology(REF)
        spec = {
            "specVersion": "1.0",
            "id": "bank",
            "label": "Bank",
            "ontologyRef": ontology.ref.model_dump(),
            "palette": {"mode": "treeColors", "theme": "light", "seed": 42},
            "styles": {},
            "layout": {"algorithm": "forceAtlas2", "seed": 42},
        }
        given = {
            "spec": spec,
            "view": views[layout].model_dump(by_alias=True, exclude_none=True),
            "ontology": ontology.model_dump(by_alias=True, exclude_none=True),
        }
        pictures.append(call("resolveVisualState", given))
    assert pictures[0] == pictures[1]
    # The picture holds the seeded coordinates.
    assert all({"x", "y"} <= node.keys() for node in pictures[0]["nodes"].values())
    for text in (shown["lpg"], str(pictures[0])):
        for physical in (
            "accounts/",
            "customers/",
            "Account/",
            "Customer/",
            "_id",
            "_key",
            "_from",
        ):
            assert physical not in text
    return views["lpg"]


def load(**fields: Any) -> Any:
    return lambda backend: backend.load_subgraph(REF, LoadRequest(**fields))


def local(iri: str | None) -> str:
    return (iri or "").removeprefix(NS)


def links(view: GraphView) -> list[tuple[str, str, str]]:
    labels = {node.id: node.label for node in view.nodes}
    return sorted((labels[e.source], local(e.property), labels[e.target]) for e in view.edges)


def known(node: GraphNode) -> dict[str, Any]:
    """All of a node but its citations, which count in its own view only, and what each gave it."""
    return node.model_dump(exclude={"provenance": {"cites", "gave"}})


def test_it_is_a_conceptual_backend(backends: Backends) -> None:
    assert isinstance(backends["lpg"], ConceptualBackend)
    assert backends["lpg"].list_sources() == [REF]


def test_loading_everything(backends: Backends) -> None:
    view = same(backends, load())
    assert sorted(node.label for node in view.nodes) == [
        "A-0", "A-1", "A-2", "A-3", "DE, 7", "DE, 8", "FR, 7",
    ]  # fmt: skip
    assert links(view) == [
        ("A-0", "hasCustomer", "DE, 7"), ("A-0", "transfersTo", "A-1"),
        ("A-1", "hasCustomer", "DE, 7"), ("A-1", "transfersTo", "A-2"),
        ("A-2", "hasCustomer", "FR, 7"), ("A-2", "transfersTo", "A-3"),
        ("A-3", "hasCustomer", "DE, 8"), ("A-3", "transfersTo", "A-3"),
    ]  # fmt: skip
    assert view.meta is not None and view.meta.truncated is None
    account = next(node for node in view.nodes if node.label == "A-0")
    assert account.primary_class == NS + "CheckingAccount"
    assert account.attributes == {
        NS + "accountId": "A-0",
        NS + "name": "Household",
        NS + "riskScore": 0.92,
        NS + "tag": ["a", "b"],
    }
    customer = next(node for node in view.nodes if node.label == "FR, 7")
    assert (customer.attributes or {})[NS + "fullName"] == 'Grace "G\\H" Hopper'


@pytest.mark.parametrize("limit", [1, 2, 3, 5])
def test_a_bounded_load_says_so_and_knows_its_nodes_as_well(backends: Backends, limit: int) -> None:
    whole = {node.id: node for node in same(backends, load()).nodes}
    view = same(backends, load(limit=limit))
    assert len(view.nodes) == limit
    assert view.meta is not None and view.meta.truncated is not None
    assert (view.meta.truncated.shown, view.meta.truncated.total) == (limit, None)
    assert [node.id for node in view.nodes] == sorted(node.id for node in view.nodes)
    assert all(known(node) == known(whole[node.id]) for node in view.nodes)


def test_loading_one_class(backends: Backends) -> None:
    view = same(backends, load(classIris=[NS + "SavingsAccount"]))
    assert [node.label for node in view.nodes] == ["A-1", "A-3"]
    assert links(view) == [("A-3", "transfersTo", "A-3")]


def test_the_class_summary_counts(backends: Backends) -> None:
    view = same(backends, load(abstractionLevel="classSummary"))
    counts = {local(n.id): (n.attributes or {})["instanceCount"] for n in view.nodes}
    assert counts == {"Account": 4, "CheckingAccount": 2, "SavingsAccount": 2, "Customer": 3}
    assert [(local(e.source), e.label, local(e.target)) for e in view.edges] == [
        ("CheckingAccount", "Subclass of", "Account"),
        ("SavingsAccount", "Subclass of", "Account"),
        ("Account", "Has customer", "Customer"),
        ("Account", "transfersTo", "Account"),
    ]
    links = {e.label: (e.attributes or {}).get("instanceCount") for e in view.edges}
    assert links == {"Subclass of": None, "Has customer": 4, "transfersTo": 4}
    assert view.meta is not None and view.meta.abstraction_level == "classSummary"


def test_a_link_from_an_account_of_two_kinds_counts_once(
    backends: Backends, stores: Stores
) -> None:
    accounts = stores["lpg"].collection("accounts")
    [kept] = accounts.find({"accountId": "A-1"})
    accounts.update({"_key": kept["_key"], "type": ["savings", "checking"]})
    try:
        view = backends["lpg"].load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
        links = {e.label: (e.attributes or {}).get("instanceCount") for e in view.edges}
        assert links == {"Subclass of": None, "Has customer": 4, "transfersTo": 4}
    finally:
        accounts.update({"_key": kept["_key"], "type": kept["type"]})


def test_a_parent_stored_by_itself_is_counted_with_its_subclasses(
    backends: Backends, stores: Stores
) -> None:
    own = 'phys:collectionName "Account" ; phys:mappingStyle "COLLECTION"'
    turtle = TURTLE["pg"].replace(
        ':Account a owl:Class ; phys:mappingStyle "UNION"', f":Account a owl:Class ; {own}"
    )
    assert own in turtle
    [source] = backends["pg"]._sources.values()
    service = SparqlService(source.service._client, turtle=turtle)
    stores["pg"].create_collection("Account")
    try:
        asked = ArangoSparqlBackend([ArangoSource(REF, service)])
        view = asked.load_subgraph(REF, LoadRequest(abstractionLevel="classSummary"))
        counts = {local(n.id): (n.attributes or {}).get("instanceCount") for n in view.nodes}
        assert counts["Account"] == 4
        listed = asked.load_subgraph(REF, LoadRequest(classIris=[NS + "Account"]))
        assert len(listed.nodes) == 4
    finally:
        stores["pg"].delete_collection("Account")


def node(backends: Backends, label: str) -> GraphNode:
    return next(n for n in same(backends, load()).nodes if n.label == label)


def expand(backends: Backends, label: str, **fields: Any) -> GraphView:
    seed = node(backends, label)
    request = ExpandRequest(seedIds=[seed.id], seeds=[seed.locator], **fields)
    return same(backends, lambda backend: backend.expand_nodes(REF, request))


def test_expanding_finds_the_nodes_that_loading_finds(backends: Backends) -> None:
    whole = {n.id: n for n in same(backends, load()).nodes}
    view = expand(backends, "A-1")
    assert links(view) == [
        ("A-0", "transfersTo", "A-1"),
        ("A-1", "hasCustomer", "DE, 7"),
        ("A-1", "transfersTo", "A-2"),
    ]
    assert all(known(found) == known(whole[found.id]) for found in view.nodes)


def test_expanding_one_way_along_one_relationship(backends: Backends) -> None:
    out = expand(backends, "A-1", direction="out", propertyIris=[NS + "transfersTo"])
    assert links(out) == [("A-1", "transfersTo", "A-2")]
    into = expand(backends, "DE, 7", direction="in")
    assert links(into) == [("A-0", "hasCustomer", "DE, 7"), ("A-1", "hasCustomer", "DE, 7")]
    alone = expand(backends, "DE, 7", direction="out")
    assert [n.label for n in alone.nodes] == ["DE, 7"] and alone.edges == []


@pytest.mark.parametrize("number", ["9", "a\\u0041", 'x" \\ y'])
def test_a_key_of_another_kind_than_declared_is_still_found(
    backends: Backends, stores: Stores, number: str
) -> None:
    added = {"country": "XX", "customerNo": number, "fullName": "Text for a number"}
    places = [stores["lpg"].collection("customers"), stores["pg"].collection("Customer")]
    made = [place.insert(added) for place in places]
    try:
        view = expand(backends, f"XX, {number}")
        assert [n.label for n in view.nodes] == [f"XX, {number}"]
        assert (view.nodes[0].attributes or {})[NS + "fullName"] == "Text for a number"
    finally:
        for place, one in zip(places, made, strict=True):
            place.delete(one)


@pytest.mark.parametrize("number", [2**53 + 1, 1e16, 1.5e17, 2.0**65, 1e25])
def test_a_number_that_a_browser_would_change_is_found_by_its_text(
    backends: Backends, stores: Stores, number: float
) -> None:
    added = {"country": "XX", "customerNo": number, "fullName": "Large number"}
    places = [stores["lpg"].collection("customers"), stores["pg"].collection("Customer")]
    made = [place.insert(added) for place in places]
    try:
        whole = next(n for n in same(backends, load()).nodes if n.label.startswith("XX, "))
        assert whole.locator is not None
        held = whole.locator.keys[NS + "customerNo"]
        assert held == number
        keys = {**whole.locator.keys, NS + "customerNo": json.dumps(held)}
        seed = whole.locator.model_copy(update={"keys": keys})
        request = ExpandRequest(seedIds=[whole.id], seeds=[seed])
        view = same(backends, lambda backend: backend.expand_nodes(REF, request))
        assert [n.id for n in view.nodes] == [whole.id]
    finally:
        for place, one in zip(places, made, strict=True):
            place.delete(one)


def test_expanding_further(backends: Backends) -> None:
    along = {"direction": "out", "propertyIris": [NS + "transfersTo"]}
    two = expand(backends, "A-0", hops=2, **along)
    assert links(two) == [("A-0", "transfersTo", "A-1"), ("A-1", "transfersTo", "A-2")]
    three = expand(backends, "A-0", hops=3, **along)
    assert len(three.nodes) == 4


def test_many_seeds_are_asked_the_other_way_round(
    backends: Backends, monkeypatch: pytest.MonkeyPatch
) -> None:
    few = expand(backends, "DE, 7", direction="in", hops=2)
    monkeypatch.setattr("cgv_backend.adapters.arangodb.backend.MANY", 1)
    many = expand(backends, "DE, 7", direction="in", hops=2)
    assert links(few) == links(many) and len(few.edges) == 3
    assert few.nodes == many.nodes


def test_a_bounded_expansion_says_so(backends: Backends) -> None:
    view = expand(backends, "A-1", limit=1)
    assert len(view.nodes) == 2 and len(view.edges) == 1
    assert view.meta is not None and view.meta.truncated is not None


def test_a_query_finds_the_nodes_that_loading_finds(backends: Backends) -> None:
    query = f"""PREFIX : <{NS}>
        SELECT ?name WHERE {{
            ?a a :CheckingAccount ; :accountId ?id ; :name ?name ; :hasCustomer ?c .
            ?c a :Customer ; :country ?country ; :customerNo ?no .
        }}"""
    view = same(backends, lambda backend: backend.execute_query(REF, "sparql", query, {}))
    assert {n.id for n in view.nodes} <= {n.id for n in same(backends, load()).nodes}
    assert links(view) == [("A-0", "hasCustomer", "DE, 7"), ("A-2", "hasCustomer", "FR, 7")]


def acting(
    node: GraphNode, input_class: str, text: str, other: GraphNode | None = None
) -> Callable[[ArangoSparqlBackend], GraphView]:
    """Runs a saved query from a node, in the place of its input `$it`, and one in `$other`."""
    given = {"it": node} | ({"other": other} if other else {})
    saved = SavedTemplate(
        iri="urn:cgv:query:1",
        label="Linked",
        sparql=f"PREFIX : <{NS}>\n{text}",
        inputs=[TemplateInput(name=name, classIri=NS + input_class) for name in given],
    )
    reading = write_template(saved)
    assert reading.template is not None and reading.template.turtle and reading.problem is None
    turtle = reading.template.turtle
    nodes = {name: each.locator for name, each in given.items() if each.locator}

    def run(backend: ArangoSparqlBackend) -> GraphView:
        query, names = fill_from_nodes(turtle, {}, nodes, partial(backend.node_pattern, REF))
        return backend.execute_query(REF, "sparql", backend.with_keys(REF, query, names), {})

    return run


@pytest.mark.parametrize(
    ("label", "input_class", "where", "found"),
    [
        # A key of two parts.
        ("DE, 7", "Customer", "?a a :Account ; :hasCustomer $it .", {"A-0", "A-1"}),
        ("A-1", "Account", "?a a :Account ; :transfersTo $it .", {"A-0"}),
        # An input for the subclass that the node is of.
        ("A-1", "SavingsAccount", "?a a :Account ; :transfersTo $it .", {"A-0"}),
    ],
)
def test_an_action_finds_what_is_linked_to_its_node(
    backends: Backends, label: str, input_class: str, where: str, found: set[str]
) -> None:
    node = next(n for n in same(backends, load()).nodes if n.label == label)
    text = f"SELECT ?a WHERE {{ $it a :{input_class} . {where} }}"
    view = same(backends, acting(node, input_class, text))
    whole = same(backends, load())
    # The node itself, and an edge between it and all that was found, as loading has them.
    assert {n.id for n in view.nodes} <= {n.id for n in whole.nodes}
    ends = {link[0] if link[2] == label else link[2] for link in links(view)}
    assert ends == found and all(label in link for link in links(view))
    assert {n.label for n in view.nodes} == {label, *found}


@pytest.mark.parametrize(
    ("label", "input_class", "text", "found"),
    [
        (
            "A-1",
            "Account",
            "SELECT * WHERE { $it :transfersTo ?a . ?a a :Account }",
            {"A-1", "A-2"},
        ),
        (
            "A-0",
            "Account",
            (
                "SELECT ?a ?c WHERE { ?a a :Account ; :transfersTo ?b . ?b :transfersTo ?d "
                "OPTIONAL { $it :hasCustomer ?c . ?c a :Customer } } ORDER BY ?a LIMIT 1"
            ),
            {"A-0", "A-1", "A-2", "DE, 7"},
        ),
    ],
)
def test_an_action_of_any_form(
    backends: Backends, label: str, input_class: str, text: str, found: set[str]
) -> None:
    node = next(n for n in same(backends, load()).nodes if n.label == label)
    view = same(backends, acting(node, input_class, text))
    assert {n.label for n in view.nodes} == found


def test_an_action_from_both_ends_of_an_edge(backends: Backends) -> None:
    text = """SELECT ?a WHERE { $it a :Account ; :transfersTo ?a . ?a a :Account ;
  :transfersTo $other . $other a :Account }"""
    named = {n.label: n for n in same(backends, load()).nodes}
    view = same(backends, acting(named["A-0"], "Account", text, named["A-2"]))
    assert {n.label for n in view.nodes} == {"A-0", "A-1", "A-2"}


def test_an_action_that_wants_so_many_things_gets_them(backends: Backends) -> None:
    text = "SELECT DISTINCT ?c WHERE { ?x :hasCustomer $it ; :transfersTo ?y . ?y :hasCustomer ?c } LIMIT 2"
    node = next(n for n in same(backends, load()).nodes if n.label == "DE, 7")
    for backend in backends.values():
        # What the query passes through is drawn without a key, so the layouts differ in it.
        view = acting(node, "Customer", text)(backend)
        found = {n.label for n in view.nodes if n.primary_class == NS + "Customer"}
        assert found == {"DE, 7", "FR, 7"}


@pytest.mark.parametrize("cite_aql", [False, True])
def test_what_a_node_cites_finds_it(backends: Backends, cite_aql: bool) -> None:
    seed = next(n.locator for n in backends["lpg"].load_subgraph(REF, LoadRequest()).nodes)
    assert seed is not None
    for layout, backend in backends.items():
        service = backend._source(REF).service
        asked = ArangoSparqlBackend([ArangoSource(REF, service, cite_aql=cite_aql)])
        query = f"SELECT ?id ?name {{ ?a a <{NS}CheckingAccount> ; <{NS}accountId> ?id ; "
        query += f"<{NS}name> ?name }}"
        for view in (
            asked.load_subgraph(REF, LoadRequest()),
            asked.expand_nodes(REF, ExpandRequest(seeds=[seed], hops=2)),
            asked.execute_query(REF, "sparql", query, {}),
        ):
            told = view.model_dump()["citations"]
            assert view.nodes and told
            rows = [
                service.execute(one["sparql"], 15_000)["bindings"] if "sparql" in one else None
                for one in told
            ]
            for node in view.nodes:
                assert node.locator is not None and node.provenance is not None
                own = [rows[place] for place in node.provenance.cites or []]
                found = [each for each in own if each is not None]
                keys = set(node.locator.keys.values())
                # One about a relationship has the far end without its key.
                assert found and all(found)
                assert any(keys <= {*map(_plain, row.values())} for each in found for row in each)
            aql = "".join(one.get("nativeQuery", "") for one in told)
            assert bool(aql) == cite_aql
            if cite_aql:
                # What the setting is for, and why it is off.
                assert ("accounts" if layout == "lpg" else "CheckingAccount") in aql


def _plain(value: Any) -> Any:
    return None if isinstance(value, (list, dict)) else value


def test_a_query_that_would_write_is_refused(backends: Backends) -> None:
    iri = f"{NS}Customer"
    for text in (
        f'INSERT DATA {{ <u:a> a <{iri}> ; <{NS}accountId> "written" }}',
        f"DELETE WHERE {{ ?a a <{iri}> }}",
        f"SELECT ?a WHERE {{ ?a a <{iri}> }} ; INSERT DATA {{ <u:a> a <{iri}> }}",
    ):
        for backend in backends.values():
            before = backend.load_subgraph(REF, LoadRequest())
            with pytest.raises(BackendError) as raised:
                backend.execute_query(REF, "sparql", text, {})
            assert raised.value.code == "BAD_QUERY"
            assert backend.load_subgraph(REF, LoadRequest()) == before


def test_a_query_that_is_wrong_says_so(backends: Backends) -> None:
    wrong = {"SELECT ?a WHERE { ?a a <u:Nope> }": "ontology", "SELECT ?a WHERE {": "cannot be read"}
    for text, words in wrong.items():
        for backend in backends.values():
            with pytest.raises(BackendError) as raised:
                backend.execute_query(REF, "sparql", text, {})
            assert raised.value.code == "BAD_QUERY" and words in raised.value.message
