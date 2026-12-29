"""Saved queries: written, read and filled by the library, and run over a made-up backend."""

from __future__ import annotations

import os
from typing import Any

import pytest
from ontology_query_templates import QueryTemplate, check_template, load_templates
from rdflib import Graph
from test_graph_api import REF, MadeUp, client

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
