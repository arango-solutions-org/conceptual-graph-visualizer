"""How an ontology says that its classes and relationships look, from Turtle to the core."""

from __future__ import annotations

import json
from pathlib import Path
from time import perf_counter
from typing import Any

import cgv_core_rs
import pytest

from cgv_backend.adapters.arangodb.turtle import read_turtle
from cgv_backend.protocol import OntologyModel, OntologyRef

NS = "https://example.org/bank#"
REF = OntologyRef(system="external", ontology_id="bank", version="1")
BANK = """
@prefix : <https://example.org/bank#> .
@prefix cgv: <https://arango.ai/ns/conceptual-graph-visualizer#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
:Account a owl:Class . :Bank a owl:Class . :Saving a owl:Class ; rdfs:subClassOf :Account .
:score a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:decimal .
:opened a owl:DatatypeProperty ; rdfs:domain :Account ; rdfs:range xsd:date .
:amount a owl:DatatypeProperty ; rdfs:range xsd:decimal .
:paid a owl:ObjectProperty ; rdfs:domain :Account ; rdfs:range :Account .
"""


def read(turtle: str) -> dict[str, Any] | None:
    return read_turtle(BANK + turtle, REF)[0].styles


def look(turtle: str) -> dict[str, Any]:
    ontology = read_turtle(BANK + turtle, REF)[0].model_dump(by_alias=True, exclude_none=True)
    answer = json.loads(cgv_core_rs.call("ontologyLook", json.dumps({"ontology": ontology})))
    return answer["ok"]


def test_an_ontology_without_styles_has_none() -> None:
    assert read("") is None
    assert "styles" not in read_turtle(BANK, REF)[0].model_dump(exclude_none=True)


def test_styles_and_rules_have_the_names_of_a_display_spec() -> None:
    turtle = """
:Account cgv:color "#336699" ; cgv:icon "wallet" ; cgv:size 12 ; cgv:opacity 0.5 ;
    cgv:hoverInfoAttributes ( :score :opened ) ; cgv:rule :risky , :old .
:paid cgv:lineStyle "dashed" ; cgv:rule :large .
:risky a cgv:Rule ; rdfs:label "High risk" ; cgv:priority 20 ; cgv:enabled false ;
    cgv:when [ cgv:property :score ; cgv:op ">=" ; cgv:value 0.8 ;
               cgv:missing [ cgv:policy "notEvaluated" ; cgv:report true ] ] ;
    cgv:apply [ cgv:color "semantic.bad" ; cgv:size 20 ] .
:old cgv:when [ cgv:property :opened ; cgv:op "in" ; cgv:value ( "2020-01-01"^^xsd:date ) ] ;
    cgv:apply [ cgv:opacity 1e-1 ] .
:large rdfs:label "Large" ; cgv:when [ cgv:property :amount ; cgv:op "notNull" ] ;
    cgv:apply [ cgv:width 4 ] .
"""
    styles = {
        "classes": {
            NS + "Account": {
                "color": "#336699",
                "hoverInfoAttributes": [NS + "score", NS + "opened"],
                "icon": "wallet",
                "opacity": 0.5,
                "size": 12,
            }
        },
        "relationships": {NS + "paid": {"lineStyle": "dashed"}},
        "rules": [
            {
                "apply": {"opacity": 0.1},
                "class": NS + "Account",
                "id": NS + "old",
                "label": "old",
                "scope": "node",
                "when": {"op": "in", "property": NS + "opened", "value": ["2020-01-01"]},
            },
            {
                "apply": {"color": "semantic.bad", "size": 20},
                "class": NS + "Account",
                "enabled": False,
                "id": NS + "risky",
                "label": "High risk",
                "priority": 20,
                "scope": "node",
                "when": {
                    "missing": {"policy": "notEvaluated", "report": True},
                    "op": ">=",
                    "property": NS + "score",
                    "value": 0.8,
                },
            },
            {
                "apply": {"width": 4},
                "class": NS + "paid",
                "id": NS + "large",
                "label": "Large",
                "scope": "edge",
                "when": {"op": "notNull", "property": NS + "amount"},
            },
        ],
    }
    found = read(turtle)
    assert found is not None
    found["rules"].sort(key=lambda rule: (rule["scope"] == "edge", rule["id"]))
    assert found == styles
    seen = look(turtle)
    assert seen["setAside"] == []
    assert {rule["id"] for rule in seen["layer"]["styles"]["rules"]} == {
        NS + name for name in ("risky", "old", "large")
    }


RULE = 'cgv:when [ cgv:property :score ; cgv:op "notNull" ] ; cgv:apply [ cgv:size 20 ]'


@pytest.mark.parametrize(
    ("turtle", "message"),
    [
        (':Account cgv:color "#111111" , "#222222" .', '"#222222"] is not of type "string"'),
        (':Account cgv:colour "#111111" .', "colour"),
        (':Gone cgv:color "#111111" .', 'Class "https://example.org/bank#Gone"'),
        (f":Account cgv:rule [ {RULE} ] .", 'Required property "id" is missing'),
        (f":Account cgv:rule :r . :Bank cgv:rule :r . :r {RULE} .", 'is not of type "string"'),
        (f":r a cgv:Rule ; {RULE} .", 'is not of type "string"'),
        (f':Account cgv:rule :r . :r cgv:label "R" ; {RULE} .', "cgv:label"),
        (":Account cgv:rule :r . _:a cgv:apply _:a . :r cgv:when _:a .", "apply"),
        (":Account cgv:size 1e400 .", "size"),
        (f":Account cgv:size 1{'0' * 400} .", "size"),
        (
            ':Account cgv:rule :r . :r cgv:when [ cgv:property :opened ; cgv:op ">=" ; cgv:value "2020-01-01"^^xsd:date ] ; cgv:apply [ cgv:size 20 ] .',
            "compares numbers only",
        ),
        (
            ':Account cgv:rule :r . :r cgv:when [ cgv:property :score ; cgv:op "!=" ; cgv:value 1 , 2 ] ; cgv:apply [ cgv:size 20 ] .',
            '"!=" compares with one value',
        ),
        (":Account cgv:hoverInfoAttributes _:l . _:l <http://www.w3.org/1999/02/22-rdf-syntax-ns#first> :score ; <http://www.w3.org/1999/02/22-rdf-syntax-ns#rest> _:l .", "hoverInfoAttributes"),
    ],
)  # fmt: skip
def test_what_cannot_be_used_is_reported_and_the_rest_is_used(turtle: str, message: str) -> None:
    seen = look(turtle + "\n:Saving cgv:size 9 .")
    found = [f"{each['path']} {each['message']}" for each in seen["setAside"]]
    assert any(message in each for each in found), found
    assert seen["layer"]["styles"]["classes"] == {NS + "Saving": {"size": 9}}
    assert not seen["layer"]["styles"].get("rules")


def test_the_same_ontology_reads_the_same_each_time() -> None:
    turtle = f':Account cgv:rule [ {RULE} ; rdfs:label "B" ] , [ {RULE} ; rdfs:label "A" ] .'
    assert all(read(turtle) == read(turtle) for _ in range(5))


def test_nodes_that_refer_to_each_other_do_not_take_long() -> None:
    names = [f"_:n{i}" for i in range(40)]
    tangle = " ".join(f"{name} cgv:when {' , '.join(names)} ." for name in names)
    started = perf_counter()
    seen = look(f":Account cgv:when _:n0 ; cgv:size 3 . :Bank cgv:size 4 . {tangle}")
    assert perf_counter() - started < 5
    assert seen["layer"]["styles"]["classes"] == {NS + "Bank": {"size": 4}}
    assert [each["path"].rsplit("/")[-1] for each in seen["setAside"]] == ["tooMuch"]


@pytest.mark.parametrize("time", ["2020-01-01T00:00:00Z", "2020-01-01T00:00:00.000Z"])
def test_a_time_is_compared_as_it_is_written(time: str) -> None:
    found = read(
        f':Account cgv:rule :r . :r cgv:when [ cgv:property :opened ; cgv:op "=" ; '
        f'cgv:value "{time}"^^xsd:dateTime ] ; cgv:apply [ cgv:size 20 ] .'
    )
    assert found and found["rules"][0]["when"]["value"] == time


def test_the_demo_ontology_carries_a_look() -> None:
    turtle = (Path(__file__).parents[1] / "demo" / "bank.ttl").read_text()
    ontology: OntologyModel = read_turtle(turtle, REF)[0]
    asked = {"ontology": ontology.model_dump(by_alias=True, exclude_none=True)}
    seen = json.loads(cgv_core_rs.call("ontologyLook", json.dumps(asked)))["ok"]
    assert seen["setAside"] == []
    assert [rule["label"] for rule in seen["layer"]["styles"]["rules"]] == ["High risk"]
