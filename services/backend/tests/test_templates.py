"""Saved queries: written, read and filled by the library, and run over a made-up backend."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from ontology_query_templates import QueryTemplate, check_template, load_templates
from rdflib import Graph, URIRef
from rdflib.namespace import RDF, SH
from test_graph_api import REF, MadeUp, client

from cgv_backend import templates
from cgv_backend.adapters.arangodb.queries import one_node
from cgv_backend.adapters.arangodb.turtle import read_turtle
from cgv_backend.projector import SparqlProjection, widen_fabric_query
from cgv_backend.protocol import EntityLocator, GraphView, OntologyModel, SourceRef
from cgv_backend.styles import CGV

XSD = "http://www.w3.org/2001/XMLSchema#"
RISKY = """PREFIX c: <https://example.org/bank#>
SELECT ?a WHERE {
  ?a a c:Account ; c:riskScore ?r ; c:holder $holder .
  FILTER(?r > $least) FILTER(!BOUND($most) || ?r < $most)
}"""
QUERY = {
    "iri": "urn:cgv:query:1",
    "label": 'Risky "accounts" ü',
    "description": "Accounts of a customer above a risk.",
    "sparql": RISKY,
    "inputs": [
        {"name": "most", "datatype": XSD + "decimal", "optional": True},
        {"name": "holder", "classIri": "https://example.org/bank#Customer"},
        {"name": "least", "datatype": XSD + "decimal"},
    ],
    "examples": ["Which accounts of Ada are risky?"],
}
PLAIN = {"iri": "urn:cgv:query:2", "label": "Plain", "sparql": "SELECT ?a WHERE { ?a a <urn:A> }"}


def write(**parts: Any) -> Any:
    return client(MadeUp([REF])).post("/api/v1/templates/write", json=parts)


def read(*templates: str) -> Any:
    return client(MadeUp([REF])).post("/api/v1/templates/read", json={"templates": templates})


def run(turtle: str, **inputs: Any) -> tuple[Any, MadeUp]:
    backend = MadeUp([REF])
    body = {"template": turtle, "inputs": inputs}
    return client(backend).post("/api/v1/sources/bank/query", json=body), backend


def test_a_query_is_written_as_a_template_that_the_library_reads() -> None:
    written = write(**QUERY).json()
    assert "problem" not in written
    turtle = written["template"]["turtle"]
    [template] = load_templates(Graph().parse(data=turtle, format="turtle")).templates
    assert isinstance(template, QueryTemplate)
    check_template(template)
    assert (template.select, template.description) == (RISKY, QUERY["description"])
    # In the order of the query, whatever order they were given in.
    names = [each["name"] for each in written["template"]["inputs"]]
    assert names == ["holder", "least", "most"]
    for name in ("iri", "label", "description", "sparql", "examples"):
        assert written["template"][name] == QUERY[name]
    assert read(turtle).json() == [written]


def test_values_are_written_as_the_types_that_the_inputs_have() -> None:
    turtle = write(**QUERY).json()["template"]["turtle"]
    answer, backend = run(turtle, holder="urn:ada", least="0.5")
    assert answer.status_code == 200
    [(_, language, text, _, _)] = backend.asked
    assert language == "sparql" and "c:holder <urn:ada> ." in text
    assert f'?r > "0.5"^^<{XSD}decimal>' in text and "BOUND(?most)" in text


@pytest.mark.parametrize(
    ("inputs", "message"),
    [
        ({"holder": "urn:ada"}, "Missing required input 'least'."),
        (
            {"holder": "urn:ada", "least": "high"},
            "least wants a literal of decimal; 'high' is not a valid decimal.",
        ),
        ({"holder": "urn:ada", "least": 1, "zz": 1}, "Unknown input 'zz'."),
    ],
)
def test_a_value_that_does_not_fit_is_refused(inputs: dict[str, Any], message: str) -> None:
    answer, backend = run(write(**QUERY).json()["template"]["turtle"], **inputs)
    assert (answer.status_code, answer.json()) == (400, {"code": "BAD_INPUT", "message": message})
    assert backend.asked == []


def test_a_value_cannot_change_the_query() -> None:
    sparql = "SELECT ?a WHERE { ?a <urn:name> $name }"
    parts = PLAIN | {"sparql": sparql, "inputs": [{"name": "name", "datatype": XSD + "string"}]}
    answer, backend = run(write(**parts).json()["template"]["turtle"], name='x" } #\\u0022')
    assert answer.status_code == 200
    assert backend.asked[0][2].count("}") == 2 and '"x\\" } #' in backend.asked[0][2]


def test_a_query_that_the_library_refuses_is_plain_and_runs_as_it_is() -> None:
    sparql = "SELECT ?a WHERE { ?a a <urn:A> MINUS { ?a a <urn:B> } }"
    written = write(**PLAIN | {"sparql": sparql}).json()
    assert written["problem"] == "MINUS is not allowed in a template."
    assert written["template"]["sparql"] == sparql
    answer, backend = run(written["template"]["turtle"])
    assert answer.status_code == 200 and backend.asked[0][2] == sparql
    # With inputs only the library can fill it.
    inputs = [{"name": "b", "classIri": "urn:K"}]
    asks = write(**PLAIN | {"sparql": sparql.replace("<urn:B>", "$b"), "inputs": inputs}).json()
    refused, backend = run(asks["template"]["turtle"], b="urn:B")
    assert (refused.status_code, refused.json()["code"], backend.asked) == (400, "BAD_INPUT", [])


def test_one_that_cannot_be_read_does_not_take_the_others_with_it() -> None:
    good = write(**PLAIN).json()["template"]["turtle"]
    two = good + good.split("\n\n", 1)[1].replace("query:2", "query:3")
    relative = "<x> a <https://arango.ai/ns/ontology-query-templates#QueryTemplate> ."
    texts = [each.get("problem") for each in read("no", good, two, relative).json()]
    assert texts == [
        "The saved query is not Turtle.",
        None,
        "A saved query is one query template.",
        "The saved query is not a query template.",
    ]
    long = write(**PLAIN | {"description": "short"}).json()["template"]["turtle"]
    texts = [each.get("problem") for each in read(long.replace("short", "x" * 3000), good).json()]
    assert texts == ["The saved query holds more than can be read here.", None]
    texts = [each.get("problem") for each in read("", "#" * 50_000, good).json()]
    assert texts == [
        "A saved query is one query template.",
        "The saved query holds more than can be read here.",
        None,
    ]


def test_a_template_of_an_ontology_with_a_hash_in_its_names() -> None:
    inputs = [{"name": "k", "classIri": "urn:K"}]
    sparql = "SELECT ?a WHERE { ?a a $k }"
    parts = PLAIN | {"iri": "https://e.org/o#mine", "sparql": sparql, "inputs": inputs}
    turtle = write(**parts).json()["template"]["turtle"]
    assert read(turtle).json()[0]["template"]["iri"] == "https://e.org/o#mine"
    assert run(turtle, k="urn:B")[1].asked[0][2].count("<urn:B>") == 1
    assert run("no")[0].json()["code"] == "BAD_TEMPLATE"


def test_names_that_are_not_whole_do_not_show_where_the_service_runs() -> None:
    turtle = write(**PLAIN).json()["template"]["turtle"].replace("urn:cgv:query:2", "mine")
    [reading] = read(turtle).json()
    assert reading["template"]["iri"] == "https://relative.invalid/mine"
    assert os.getcwd() not in str(reading)


def test_a_query_that_could_not_be_read_again_is_not_written() -> None:
    answer = write(**PLAIN | {"sparql": "\\" * 20_000, "description": "\\" * 2000})
    assert answer.json() == {
        "code": "BAD_TEMPLATE",
        "message": "The query is too long to be saved.",
    }


def test_a_change_keeps_what_an_author_wrote_beside_it() -> None:
    turtle = """
@prefix c: <https://e.org/o#> . @prefix tq: <https://arango.ai/ns/ontology-query-templates#> .
@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
<https://e.org/o> sh:declare [ sh:prefix "c" ; sh:namespace "https://e.org/o#"^^xsd:anyURI ] .
c:Account tq:template c:byName .
c:byName a tq:QueryTemplate ; sh:description "By name." ; sh:prefixes <https://e.org/o> ;
    sh:parameter [ sh:path c:name ; sh:datatype xsd:string ] ;
    tq:returns [ tq:var "a" ; sh:class c:Account ] ;
    sh:select "SELECT ?a WHERE { ?a c:name $name }" ."""
    [reading] = read(turtle).json()
    named = write(**reading["template"] | {"label": "Named"}).json()
    again = write(**named["template"]).json()
    assert "problem" not in named and again["template"]["sparql"] == named["template"]["sparql"]
    [template] = load_templates(Graph().parse(data=again["template"]["turtle"])).templates
    assert [each.var for each in template.returns] == ["a"]
    assert str(template.parameters[0].path) == "https://e.org/o#name"
    assert str(template.for_class) == "https://e.org/o#Account"
    # It no longer has the column, so it cannot say that it returns it.
    sparql = named["template"]["sparql"].replace("?a", "?b")
    other = write(**named["template"] | {"sparql": sparql}).json()
    assert "problem" not in other and "tq:returns" not in other["template"]["turtle"]
    assert write(**PLAIN | {"turtle": turtle}).json()["code"] == "BAD_TEMPLATE"


BANK = "https://example.org/bank#"
ACTION = {
    "iri": "urn:cgv:query:3",
    "label": "Banks of an account",
    "sparql": f"""PREFIX c: <{BANK}>
SELECT ?bank WHERE {{ $account a c:Account ; c:heldAt ?bank . ?bank c:since ?year FILTER(?year > $since) }}""",
    "inputs": [
        {"name": "account", "classIri": BANK + "Account"},
        {"name": "since", "datatype": XSD + "integer"},
    ],
    "offeredOn": [BANK + "Account"],
}


def test_a_query_is_offered_on_classes() -> None:
    template = write(**ACTION).json()["template"]
    assert template["offeredOn"] == [BANK + "Account"]
    [loaded] = load_templates(Graph().parse(data=template["turtle"])).templates
    assert str(loaded.for_class) == BANK + "Account"
    more = write(**template | {"offeredOn": [BANK + "Bank", BANK + "Account"]}).json()["template"]
    assert more["offeredOn"] == [BANK + "Account", BANK + "Bank"]
    # A change that does not speak of it leaves it.
    silent = {name: value for name, value in more.items() if name != "offeredOn"}
    assert write(**silent).json()["template"]["offeredOn"] == more["offeredOn"]
    none = write(**more | {"offeredOn": []}).json()["template"]
    assert none["offeredOn"] == [] and "tq:template" not in none["turtle"]


class Banked(MadeUp):
    """With an ontology that says what an account and a bank are known by."""

    def get_ontology(self, source: SourceRef) -> OntologyModel:
        ids = [("Account", "accountId", "string"), ("Account", "branch", "integer")]
        ids += [("Bank", "partyId", "string"), ("Bank", "since", "integer")]
        properties = [
            {"iri": BANK + name, "label": name, "kind": "datatype", "domain": [BANK + of]}
            | {"range": [XSD + kind]}
            for of, name, kind in ids
        ]
        held = {"iri": BANK + "heldAt", "label": "Held at", "kind": "object"}
        properties.append(held | {"domain": [BANK + "Account"], "range": [BANK + "Bank"]})
        keys = {"Account": ["accountId", "branch"], "Bank": ["partyId"], "Note": []}
        classes = [
            {"iri": BANK + name, "label": name, "keyFields": [BANK + key for key in fields]}
            for name, fields in keys.items()
        ]
        made = {"ref": source.ontology_ref, "classes": classes, "properties": properties}
        return OntologyModel.model_validate(made)

    def node_pattern(
        self, source: SourceRef, locator: EntityLocator, class_iri: str, *, timeout_ms: int = 0
    ) -> str:
        self.time_left = timeout_ms
        ranges = {p.iri: p.range[0] for p in self.get_ontology(source).properties}
        return one_node(class_iri, locator.keys, ranges)

    def with_keys(self, source: SourceRef, query: str, nodes: list[str]) -> str:
        return widen_fabric_query(self.get_ontology(source), query, nodes=nodes).sparql


def act(
    keys: dict[str, Any],
    inputs: dict[str, Any] | None = None,
    sparql: str = str(ACTION["sparql"]),
    **more: Any,
) -> tuple[Any, str]:
    backend = Banked([REF])
    turtle = write(**ACTION | {"sparql": sparql}).json()["template"]["turtle"]
    locator = {"classIri": BANK + "Account", "keys": {BANK + k: v for k, v in keys.items()}} | more
    body = {"template": turtle, "inputs": inputs or {"since": 1990}, "nodes": {"account": locator}}
    answer = client(backend).post("/api/v1/sources/bank/query", json=body)
    return answer, backend.asked[0][2] if backend.asked else ""


def test_a_node_goes_into_an_input_by_its_keys() -> None:
    answer, text = act({"accountId": 'A"1', "branch": 7}, sourceId="bank")
    assert answer.status_code == 200, answer.json()
    # One group, since a data fabric takes no query within a query.
    assert text.count("SELECT") == 1 and "$" not in text
    assert f"<{BANK}accountId>" in text and '= "A\\"1")' in text and "= 7)" in text
    # The keys of the node and of what is found are selected, so that both can be drawn.
    head = text[text.index("SELECT") : text.index("WHERE")]
    assert "?bank_partyId" in head and head.count("?") == 4


def test_an_action_that_starts_from_nothing_also_selects_keys() -> None:
    sparql = f"SELECT ?bank WHERE {{ ?a a <{BANK}Account> ; <{BANK}heldAt> ?bank . ?bank a <{BANK}Bank> }}"
    turtle = write(**PLAIN | {"sparql": sparql}).json()["template"]["turtle"]

    def asked(**more: Any) -> str:
        backend = Banked([REF])
        body = {"template": turtle} | more
        answer = client(backend).post("/api/v1/sources/bank/query", json=body)
        assert answer.status_code == 200, answer.json()
        return str(backend.asked[0][2])

    assert "partyId" in asked(nodes={}) and "$" not in asked(nodes={})
    # The Ask box runs a query as it is written.
    assert "partyId" not in asked()
    # One of inputs only has nothing to name in the place of its star.
    inputs = [{"name": name, "classIri": BANK + "Account"} for name in ("a", "b")]
    star = {"sparql": f"SELECT * {{ $a <{BANK}near> $b }}", "inputs": inputs}
    turtle = write(**ACTION | star).json()["template"]["turtle"]
    text = asked(nodes={}, inputs={"a": "urn:v", "b": "urn:w"})
    assert text.split() == ["SELECT", "*", "{", "<urn:v>", f"<{BANK}near>", "<urn:w>", "}"]
    turtle = write(**PLAIN | {"sparql": sparql}).json()["template"]["turtle"]
    # A source that knows no nodes runs it too.
    assert run(turtle)[0].status_code == 200
    body = {"template": turtle, "nodes": {}}
    assert client(MadeUp([REF])).post("/api/v1/sources/bank/query", json=body).status_code == 200


def test_a_key_that_is_not_of_its_kind_is_compared_as_text() -> None:
    assert "STR(" in act({"accountId": 12, "branch": 7})[1]
    large = act({"accountId": "a", "branch": "90071992547409931"})[1]
    assert "= 90071992547409931)" in large


@pytest.mark.parametrize(
    ("keys", "more", "message"),
    [
        ({}, {}, "The node for account has no key to find it by."),
        ({"accountId": "a", "branch": None}, {}, "The node for account has no key to find it by."),
        ({"accountId": "a", "branch": 1}, {"inputs": {"since": "long ago"}}, "since wants"),
    ],
)
def test_a_node_that_cannot_be_found(keys: Any, more: Any, message: str) -> None:
    answer, text = act(keys, **more)
    assert answer.status_code == 400 and message in answer.json()["message"] and text == ""


ONE = {"accountId": "a", "branch": 1}


def test_what_has_no_key_is_still_found_from_a_node() -> None:
    text = act(ONE)[1]
    assert f"OPTIONAL {{ ?bank <{BANK}partyId> ?bank_partyId . }}" in text


def test_so_many_distinct_things_are_not_told_apart_by_what_led_to_them() -> None:
    asked = f"""PREFIX c: <{BANK}> SELECT DISTINCT ?bank WHERE {{
  $account c:near ?other . ?other a c:Account ; c:heldAt ?bank . ?bank c:since ?y FILTER(?y > $since)
}} LIMIT 5"""
    head = act(ONE, sparql=asked)[1].split("WHERE")[0]
    assert "DISTINCT ?bank ?bank_partyId" in head and "other" not in head


def test_every_column_can_be_asked_for_from_a_node() -> None:
    asked = f"PREFIX c: <{BANK}> SELECT * {{ $account c:heldAt ?bank ; c:since ?y FILTER(?y > $since) }}"
    answer, text = act(ONE, sparql=asked)
    assert answer.status_code == 200, answer.json()
    head = text[text.index("SELECT") : text.index("{")]
    assert "?bank" in head and "?y" in head and "*" not in head and "account " not in head


def test_a_query_that_gets_no_keys_still_runs_from_a_node() -> None:
    either = f"{{ $account <{BANK}heldAt> ?bank }} UNION {{ $account <{BANK}since> $since ; <{BANK}by> ?bank }}"
    answer, text = act(ONE, sparql=f"SELECT ?bank {{ {either} }}")
    assert answer.status_code == 200 and "UNION" in text


def starting(sparql: str, *names: str, **more: Any) -> tuple[Any, str]:
    """A query from the same node in each of these inputs."""
    inputs = [{"name": name, "classIri": BANK + "Account"} for name in names]
    turtle = write(**ACTION | {"sparql": sparql, "inputs": inputs}).json()["template"]["turtle"]
    node = {"classIri": BANK + "Account", "keys": {BANK + k: v for k, v in ONE.items()}}
    backend = Banked([REF])
    body = {"template": turtle, "nodes": dict.fromkeys(names, node)} | more
    answer = client(backend).post("/api/v1/sources/bank/query", json=body)
    return answer, backend.asked[0][2] if backend.asked else ""


def test_a_variable_that_looks_like_a_node_is_none() -> None:
    asked = f"""PREFIX c: <{BANK}> SELECT DISTINCT ?bank WHERE {{
  $account c:near ?NAME . ?NAME a c:Account ; c:heldAt ?bank . ?bank a c:Bank
}} LIMIT 5"""
    for name in ("other", "my_node", "oqt1_node", "oqt7_node"):
        answer, text = starting(asked.replace("NAME", name), "account")
        assert answer.status_code == 200 and f"{name}_accountId" not in text


def test_the_class_of_a_node_is_said_once() -> None:
    # A database can plan for longer than it has to answer when each is said twice.
    def said(where: str, tail: str = "") -> int:
        asked = f"PREFIX c: <{BANK}> SELECT DISTINCT ?bank WHERE {{ {where} }} {tail}"
        answer, text = starting(asked, "account")
        assert answer.status_code == 200, answer.json()
        return len(re.findall(rf"_node (?:a|<{RDF.type}>) (?:c:|<{BANK}>?)Account", text))

    assert said("$account a c:Account ; c:heldAt ?bank") == 1
    assert said("$account c:heldAt ?bank") == 1
    whole = (
        "?bank c:since ?y . { $account a c:Account } OPTIONAL { ?bank c:near ?b } FILTER(?y > 1)"
    )
    assert said(whole.replace("{ $account a c:Account }", "$account a c:Account .")) == 1
    # Not in the same group, so what finds the node says it too.
    assert said(whole, "ORDER BY ?bank LIMIT 5") == 2
    # What the query says only of some rows does not find the node.
    assert said("$account c:heldAt ?bank OPTIONAL { $account a c:Account ; c:near ?b }") == 2
    # Another class than the one that finds it.
    assert said("$account a c:Bank ; c:heldAt ?bank") == 1


def test_a_query_that_finds_the_node_for_a_count_says_its_class() -> None:
    # The library puts that into a query of its own, where nothing else says it.
    asked = f"""PREFIX c: <{BANK}> SELECT ?bank (COUNT(*) AS ?n) WHERE {{
  $account a c:Account ; c:heldAt ?bank }} GROUP BY ?bank"""
    answer, text = starting(asked, "account")
    assert answer.status_code == 200, answer.json()
    assert f"SELECT ?node WHERE {{ ?node a <{BANK}Account> . ?node <" in text


def test_a_query_of_nodes_only_selects_them() -> None:
    answer, text = starting(f"SELECT * {{ $a <{BANK}near> $b }}", "a", "b")
    assert answer.status_code == 200, answer.json()
    head = text[text.index("SELECT") : text.index("{")]
    assert len(re.findall(r"\?oqt[0-9]+_node ", head)) == 2 and "cgv" not in text


def test_a_comment_can_stand_before_the_star() -> None:
    asked = f"SELECT # all\n DISTINCT # of them\n* {{ $account <{BANK}heldAt> ?bank }}"
    answer, text = starting(asked, "account")
    assert answer.status_code == 200 and "?bank" in text[: text.index("{")]


# Only the first texts of a process can break the parser, so this has one of its own.
AT_ONCE = """
import sys, threading
from cgv_backend.templates import fill_template, read_templates
sys.setswitchinterval(1e-5)
turtle, failed, start = sys.stdin.read(), [], threading.Barrier(4)
def work(how):
    start.wait()
    try:
        how()
    except Exception as error:
        failed.append(repr(error))
read, fill = lambda: read_templates([turtle]), lambda: fill_template(turtle, {"least": 1})
threads = [threading.Thread(target=work, args=[how]) for how in (read, fill, read, fill)]
[each.start() for each in threads]
[each.join() for each in threads]
sys.exit("; ".join(failed) or 0)
"""


def test_the_first_queries_can_come_at_once() -> None:
    sparql = "SELECT ?a WHERE { ?a a <urn:A> ; <urn:r> ?r . FILTER(?r > $least) }"
    inputs = [{"name": "least", "datatype": XSD + "integer"}]
    turtle = write(**PLAIN | {"sparql": sparql, "inputs": inputs}).json()["template"]["turtle"]
    done = subprocess.run(
        [sys.executable, "-c", AT_ONCE], input=turtle, capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr


PREFIXES = f"""
@prefix b: <{BANK}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix tq: <https://arango.ai/ns/ontology-query-templates#> .
"""
ONTOLOGY = (
    PREFIXES
    + """
b:Account tq:template b:near , [ a tq:QueryTemplate ] , b:nowhere . b:Bank tq:template b:near .
b:near a tq:QueryTemplate ; rdfs:label "Near"@en , "Nah"@de ; sh:prefixes <urn:bank> ;
    sh:parameter [ sh:path b:account ; sh:class b:Account ] ;
    sh:select "SELECT ?to { $account a c:Account ; c:near ?to }" .
b:all a tq:QueryTemplate ; sh:select "SELECT ?a { ?a a <https://example.org/bank#Account> }" .
b:wrong a tq:QueryTemplate ; rdfs:label "Wrong" .
<urn:bank> owl:imports <urn:names> . <urn:names> sh:declare [ sh:prefix "c" ; sh:namespace "https://example.org/bank#" ] .
"""
)


def test_a_saved_query_is_cited_with_what_it_is_for() -> None:
    class Citing(Banked):
        def execute_query(self, *args: Any, **kwargs: Any) -> GraphView:
            view = super().execute_query(*args, **kwargs)
            other = {"sourceId": "bank", "sparql": "SELECT ?other"}
            cited = [{"sourceId": "bank", "sparql": args[2]}, other]
            none = {"unidentified": [], "ambiguous": [], "physicalKeys": []}
            report = {"rows": 0, "unreadEntities": 0, "unreadClasses": 0, **none}
            return SparqlProjection(**dict(view), report=report, citations=cited)

    turtle = write(**ACTION | {"description": "Finds a\nbank."}).json()["template"]["turtle"]
    node = {"classIri": BANK + "Account", "keys": {BANK + "accountId": "A", BANK + "branch": 7}}
    backend = Citing([REF])
    body = {"template": turtle, "inputs": {"since": 1990}, "nodes": {"account": node}}
    answer = client(backend).post("/api/v1/sources/bank/query", json=body)
    ran = backend.asked[0][2]
    ours, other = (each["sparql"] for each in answer.json()["citations"])
    assert other == "SELECT ?other"
    label, about, rest = ours.split("\n", 2)
    assert (label, about) == (f"# {ACTION['label']}.", "# Finds a bank.")
    # It asks for the same, with the node under the name of its input.
    assert "oqt" in ran and "oqt" not in rest and "?account " in rest
    names = dict(zip(re.findall(r"\?\w+", ran), re.findall(r"\?\w+", rest), strict=True))
    assert len(set(names.values())) == len(names)
    assert re.sub(r"\?\w+", lambda each: names[each[0]], ran) == rest

    # One that another program made can say more than this service would keep.
    longer = turtle.replace("bank.", "bank. " + "It is long. " * 200)
    assert len(longer) > len(turtle) + 2000
    answer = client(backend).post("/api/v1/sources/bank/query", json=body | {"template": longer})
    assert answer.status_code == 200
    assert "It is long. It is long." in answer.json()["citations"][0]["sparql"]


def test_the_templates_of_an_ontology_are_saved_queries_each_by_itself() -> None:
    model = read_turtle(ONTOLOGY, REF.ontology_ref)[0]
    assert model.queries is not None
    said = dict(
        zip(
            [each.iri.removeprefix(BANK) for each in model.queries],
            templates.read_templates(each.turtle for each in model.queries),
            strict=True,
        )
    )
    assert list(said) == ["", "all", "near", "nowhere", "wrong"]
    near = said["near"].template
    assert near is not None and said["near"].problem is None
    assert (near.label, near.offered_on) == ("Nah", [BANK + "Account", BANK + "Bank"])
    assert "PREFIX c: <https://example.org/bank#>" in near.sparql
    assert said["all"].template is not None and said["all"].template.offered_on == []
    assert said[""].problem == "A query of an ontology needs an IRI."
    for name in ("", "nowhere", "wrong"):
        assert said[name].template is None and said[name].problem


def test_the_demo_ontology_carries_actions() -> None:
    turtle = (Path(__file__).parents[1] / "demo" / "bank.ttl").read_text()
    carried = read_turtle(turtle, REF.ontology_ref)[0].queries or []
    said = templates.read_templates(each.turtle for each in carried)
    assert all(each.template and each.problem is None for each in said)
    held = {each.template.label: each.template for each in said if each.template}
    canvas = CGV + "Canvas"
    assert {name: each.offered_on for name, each in held.items()} == {
        "Passed through": [BANK + "transfersTo"],
        "Risky accounts": [canvas],
        "Risky accounts here": [BANK + "Bank"],
        "Risky receivers": [BANK + "Account"],
        "Riskier receivers": [BANK + "Account"],
        "Senders": [BANK + "Account"],
    }
    ends = [(each.name, each.end) for each in held["Passed through"].inputs]
    assert ends == [("sourceNode", "source"), ("targetNode", "target")]
    assert [each.name for each in held["Risky receivers"].inputs] == ["account", "leastRisk"]
    own = [(each.name, each.property) for each in held["Riskier receivers"].inputs]
    assert own == [("account", None), ("riskScore", BANK + "riskScore")]


NEAR = "SELECT ?to { $account a <https://example.org/bank#Account> ; <urn:near> ?to }"
TAKES = "sh:path b:account ; sh:class b:Account"


def carried(says: str) -> tuple[str, Any]:
    text = PREFIXES + f'b:near a tq:QueryTemplate ; sh:select "{NEAR}" ; {says}'
    [stored] = read_turtle(text, REF.ontology_ref)[0].queries or []
    return stored.turtle, templates.read_templates([stored.turtle])[0]


def test_what_cannot_be_written_of_a_template_does_not_stop_the_ontology() -> None:
    _, near = carried(f"rdfs:seeAlso <http://x/{{id}}> ; sh:parameter [ {TAKES} ] .")
    assert near.problem is None and near.template.inputs[0].class_iri == BANK + "Account"
    _, wrong = carried("sh:parameter [ sh:path b:account ; sh:class <http://x/{id}> ] .")
    assert wrong.problem is not None
    odd = '"NaN"^^<http://www.w3.org/2001/XMLSchema#decimal>'
    turtle, odd_one = carried(f"sh:order {odd} , 1 ; sh:parameter [ {TAKES} ] .")
    assert (turtle, odd_one.problem) == ("", "A saved query is one query template.")


def test_a_template_can_declare_prefixes_on_itself() -> None:
    text = (
        PREFIXES
        + """
    b:near a tq:QueryTemplate ; sh:prefixes b:near ; owl:imports b:names ;
        sh:select "SELECT ?a { ?a a c:Account }" .
    b:names owl:imports b:near ; sh:declare [ sh:prefix "c" ; sh:namespace "urn:c#" ] ."""
    )
    [stored] = read_turtle(text, REF.ontology_ref)[0].queries or []
    assert templates.read_templates([stored.turtle])[0].problem is None


def test_an_input_and_a_column_can_have_an_iri() -> None:
    turtle, near = carried(
        f'sh:parameter b:in ; tq:returns b:out . b:in {TAKES} . b:out tq:var "to" ; sh:class b:Bank .'
    )
    assert near.problem is None and near.template.inputs[0].class_iri == BANK + "Account"
    changed = near.template.model_copy(update={"label": "New"})
    again = templates.write_template(changed)
    assert again.problem is None and again.template is not None
    assert [each.name for each in again.template.inputs] == ["account"]
    assert "b:Bank" in turtle or BANK + "Bank" in turtle


def test_the_folder_of_the_service_is_not_told() -> None:
    turtle, near = carried(
        f"""sh:prefixes <> ; rdfs:isDefinedBy <> ; sh:parameter [ {TAKES} ] .
        <> a owl:Ontology ; sh:declare [ sh:prefix "c" ; sh:namespace "urn:c#" ] ."""
    )
    assert near.problem is None and "file:" not in turtle


def test_the_inputs_for_the_ends_of_an_edge_are_marked_by_their_path() -> None:
    inputs = [{"name": name, "classIri": BANK + "Account"} for name in ("sourceNode", "targetNode")]
    sparql = f"SELECT ?x {{ $sourceNode <{BANK}near> ?x . ?x <{BANK}near> $targetNode }}"
    made = write(**PLAIN | {"sparql": sparql, "inputs": inputs}).json()["template"]
    assert [each["end"] for each in made["inputs"]] == ["source", "target"]
    assert write(**made).json()["template"]["inputs"] == made["inputs"]
    # Neither a value nor a property of that name is an end.
    text = [{"name": "sourceNode", "datatype": XSD + "string"}]
    plain = write(**PLAIN | {"sparql": "SELECT ?x { ?x <urn:n> $sourceNode }", "inputs": text})
    assert "end" not in plain.json()["template"]["inputs"][0]
    own = """sh:parameter [ sh:path b:sourceNode ; sh:class b:Account ] ."""
    turtle, _ = carried(own)
    turtle = turtle.replace("$account", "$sourceNode")
    named = read(turtle).json()[0]["template"]
    assert "end" not in named["inputs"][0]
    assert "end" not in write(**named).json()["template"]["inputs"][0]


def test_an_input_for_a_value_can_stand_for_a_property() -> None:
    sparql = "SELECT ?x { ?x <urn:n> $riskScore ; <urn:m> $most }"
    [risk, most] = [{"name": name, "datatype": XSD + "decimal"} for name in ("riskScore", "most")]
    risk["property"] = BANK + "riskScore"
    made = write(**PLAIN | {"sparql": sparql, "inputs": [risk, most]}).json()["template"]
    assert made["inputs"] == [risk | {"optional": False}, most | {"optional": False}]
    assert f"sh:path <{BANK}riskScore>" in made["turtle"]
    # A change that does not say it leaves it as it is.
    changed = {
        "inputs": [{"name": each["name"], "datatype": XSD + "double"} for each in (risk, most)]
    }
    assert write(**made | changed).json()["template"]["inputs"][0]["property"] == risk["property"]
    # One that says another has that one.
    moved = made | {"inputs": [risk | {"property": "urn:x/riskScore"}, most]}
    assert write(**moved).json()["template"]["inputs"][0]["property"] == "urn:x/riskScore"
    wrong = write(**made | {"inputs": [risk | {"property": BANK + "tier"}, most]})
    assert wrong.json()["code"] == "BAD_TEMPLATE"
    # The library takes the name of an input from its property.
    other = write(
        **PLAIN | {"sparql": sparql, "inputs": [risk, most | {"property": BANK + "tier"}]}
    )
    assert other.json()["message"] == "The input most does not have the name of its property."
    # What is too long to be said is not. The query can still be used, and keeps it.
    long = f"urn:{'x' * 600}/riskScore"
    odd = made["turtle"].replace(BANK + "riskScore", long)
    held = read(odd).json()[0]["template"]
    assert "property" not in held["inputs"][0]
    assert long in write(**held).json()["template"]["turtle"]
    # One that takes a node stands for none.
    turtle, _ = carried("sh:parameter [ sh:path b:account ; sh:class b:Account ] .")
    assert "property" not in read(turtle).json()[0]["template"]["inputs"][0]


def test_the_name_of_an_ontology_is_told() -> None:
    def name(text: str) -> str | None:
        return read_turtle(PREFIXES + text, REF.ontology_ref)[0].iri

    assert name("<urn:bank> a owl:Ontology .") == "urn:bank"
    assert name("<urn:bank> a owl:Ontology . <urn:other> a owl:Ontology .") is None
    assert name("b:Account a owl:Class .") is None


def test_an_ontology_without_templates_has_none() -> None:
    model = read_turtle(PREFIXES + "b:Account a owl:Class .", REF.ontology_ref)[0]
    assert model.queries is None and "queries" not in model.model_dump(exclude_none=True)


def test_a_change_to_a_query_of_the_ontology_keeps_what_else_it_says() -> None:
    model = read_turtle(ONTOLOGY, REF.ontology_ref)[0]
    [stored] = [each for each in model.queries or [] if each.iri == BANK + "near"]
    [held] = templates.read_templates([stored.turtle])
    assert held.template is not None
    out = templates.write_template(held.template.model_copy(update={"offered_on": []})).template
    assert out is not None and (out.iri, out.offered_on) == (BANK + "near", [])
    graph = Graph().parse(data=out.turtle, format="turtle")
    assert URIRef(BANK + "account") in set(graph.objects(None, SH.path))


def test_the_same_query_is_written_the_same_each_time() -> None:
    names = [f"n{i}" for i in range(12)]
    asked = " ".join(f"?b <urn:of> ${name} ." for name in names)
    parts = {"sparql": f"SELECT ?b {{ {asked} }}", "inputs": [{"name": name} for name in names]}
    written = write(**ACTION | parts).json()
    turtle = written["template"]["turtle"]
    assert re.findall(r"input#(n[0-9]+)>", turtle) == sorted(names)
    assert write(**written["template"]).json() == written


def test_an_input_that_no_node_can_take_is_told() -> None:
    either = (
        "{ ?b <urn:near> ?a FILTER(?a = $account) } UNION { ?b <urn:far> ?a FILTER(?a = $account) }"
    )
    parts = {"sparql": f"SELECT ?b {{ ?b <urn:of> $other . {either} }}"}
    inputs = [{"name": name, "classIri": BANK + "Account"} for name in ("account", "other")]
    reading = write(**ACTION | parts | {"inputs": inputs}).json()
    assert "problem" not in reading
    told = {each["name"]: each.get("noNode") for each in reading["template"]["inputs"]}
    assert told == {"account": True, "other": None}
    # It is read, and not written.
    assert write(**reading["template"]).json() == reading
    answer, _ = starting(parts["sparql"], "account", "other")
    assert answer.json()["message"] == "The query uses account where a node cannot go."


def test_finding_a_node_keeps_to_the_time_of_the_request() -> None:
    backend = Banked([REF])
    turtle = write(**ACTION).json()["template"]["turtle"]
    node = {"classIri": BANK + "Account", "keys": {BANK + k: v for k, v in ONE.items()}}
    body = {"template": turtle, "inputs": {"since": 1}, "nodes": {"account": node}}
    client(backend).post("/api/v1/sources/bank/query", json=body | {"timeoutMs": 40_000})
    assert backend.time_left == 40_000


def test_a_backend_can_be_without_nodes() -> None:
    turtle = write(**ACTION).json()["template"]["turtle"]
    locator = {"classIri": BANK + "Account", "keys": {BANK + "accountId": "a"}}
    body = {"template": turtle, "inputs": {"since": 1}, "nodes": {"account": locator}}
    answer = client(MadeUp([REF])).post("/api/v1/sources/bank/query", json=body)
    assert answer.status_code == 400 and answer.json()["code"] == "NO_NODES"


def test_a_query_on_many_classes_can_be_read() -> None:
    many = write(**ACTION | {"offeredOn": [f"{BANK}C{i}" for i in range(60)]}).json()["template"]
    assert len(read(many["turtle"]).json()[0]["template"]["offeredOn"]) == 60


def test_a_node_only_goes_into_an_input_for_a_class() -> None:
    turtle = write(**ACTION).json()["template"]["turtle"]
    locator = {"classIri": BANK + "Account", "keys": {BANK + "accountId": "a", BANK + "branch": 1}}

    def said(**body: Any) -> tuple[int, str]:
        answer = client(Banked([REF])).post("/api/v1/sources/bank/query", json=body)
        return answer.status_code, str(answer.json())

    status, message = said(template=turtle, nodes={"since": locator, "account": locator})
    assert status == 400 and "The input since does not take a node." in message
    status, message = said(template=turtle, nodes={"bank": locator}, inputs={"since": 1})
    assert status == 400 and "The query has no input bank." in message
    both = {"account": "urn:a", "since": 1}
    assert said(template=turtle, nodes={"account": locator}, inputs=both)[0] == 422
    assert said(query="SELECT ?a", nodes={"account": locator})[0] == 422


def test_a_query_that_takes_too_long_to_check_is_refused() -> None:
    inputs = [{"name": f"p{i}", "datatype": XSD + "integer"} for i in range(50)]
    tests = " ".join(f"FILTER(?r > $p{i})" for i in range(50))
    parts = PLAIN | {
        "sparql": f"SELECT ?a WHERE {{ ?a <urn:{'r' * 300}> ?r . {tests} }}",
        "inputs": inputs,
    }
    written = write(**parts).json()
    assert written["problem"] == "The query is too long for so many inputs."
    answer, _ = run(written["template"]["turtle"], **{f"p{i}": 1 for i in range(50)})
    assert answer.json()["message"] == written["problem"]


def test_after_many_long_ones_the_rest_is_only_read(monkeypatch: pytest.MonkeyPatch) -> None:
    refused = write(**PLAIN | {"sparql": "SELECT ?a { ?a a ?b MINUS { ?a a <urn:B> } }"}).json()
    monkeypatch.setattr(templates, "_MOST_WORK", len(refused["template"]["sparql"]))
    readings = read(*[refused["template"]["turtle"]] * 9).json()
    assert all("template" in each for each in readings)
    assert [("problem" in each) for each in readings] == [True] * 4 + [False] * 5


def test_an_input_can_have_any_name_that_sparql_has() -> None:
    name = "gro\u0308\u00dfe\u00b71"
    parts = {"sparql": f"SELECT ?a {{ ?a <urn:p> ${name} }}"}
    inputs = [{"name": name, "datatype": XSD + "string"}]
    turtle = write(**PLAIN | parts | {"inputs": inputs}).json()["template"]["turtle"]
    assert run(turtle, **{name: "x"})[1].asked[0][2].strip().endswith('<urn:p> "x" }')


def test_what_does_not_fit_the_request() -> None:
    for wrong in ({"iri": "no iri"}, {"label": ""}, {"sparql": ""}):
        assert write(**PLAIN | wrong).status_code == 422
    unpaired = client(MadeUp([REF])).post(
        "/api/v1/templates/write",
        content='{"iri": "urn:a", "label": "\\ud800", "sparql": "SELECT"}',
        headers={"Content-Type": "application/json"},
    )
    assert unpaired.status_code in (400, 422)
    api, path = client(MadeUp([REF])), "/api/v1/sources/bank/query"
    turtle = write(**PLAIN).json()["template"]["turtle"]
    for body in ({"query": "SELECT", "template": turtle}, {"query": "SELECT", "inputs": {"a": 1}}):
        assert api.post(path, json=body).status_code == 422
    other = api.post(path, json={"template": turtle, "language": "aql"})
    assert other.json()["code"] == "UNSUPPORTED_LANGUAGE"
