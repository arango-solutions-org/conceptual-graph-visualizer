"""A made-up company in a stand-in for a data fabric: two sources, a catalog, and a service that
evaluates SPARQL over them and refuses what a fabric refuses."""

from __future__ import annotations

import json
import re
import threading
from decimal import Decimal
from typing import Any

import httpx
from rdflib import RDF, Graph, Literal, URIRef

NS = "urn:example:crm#"
XSD = "http://www.w3.org/2001/XMLSchema#"
CRM, DOCS = "postgresql:crm", "arango:documents"


def concept(name: str, properties: dict[str, str | None], joined: str | None) -> dict[str, Any]:
    held = [
        {"name": p, "iri": NS + p, "datatype": t and XSD + t, "joinKey": p == joined}
        for p, t in properties.items()
    ]
    return {"name": name, "iri": NS + name, "mapping": {"properties": held}}


def link(name: str, from_: str, from_property: str, to: str, to_property: str) -> dict[str, str]:
    ends = {"from": from_, "fromProperty": from_property, "to": to, "toProperty": to_property}
    return {"relationship": name, "iri": NS + name, **ends}


CATALOG: dict[str, Any] = {
    "conceptBase": NS,
    "contentHash": "one",
    "sources": [
        {
            "sourceId": CRM,
            "kind": "postgresql",
            "joinKeys": ["accountId"],
            "uniqueConstraints": {"Account": [["accountId"]]},
            "concepts": [
                concept(
                    "Account",
                    {"accountId": "string", "name": "string", "parentId": "string"},
                    "accountId",
                ),
                concept("Contact", {"accountId": "string", "fullName": "string"}, "accountId"),
            ],
        },
        {
            "sourceId": DOCS,
            "kind": "arango",
            "joinKeys": ["accountId"],
            "uniqueConstraints": {"Document": [["number"]]},
            # Nothing says what kinds of values this source has.
            "concepts": [
                concept("Document", {"number": None, "title": None, "accountId": None}, None)
            ],
        },
    ],
    "parents": [
        {
            "name": "Party",
            "iri": NS + "Party",
            "contributors": [
                {"concept": "Account", "sourceId": CRM},
                {"concept": "Contact", "sourceId": CRM},
            ],
        }
    ],
    "links": [
        link("parent", "Account", "parentId", "Account", "accountId"),
        link("about", "Document", "accountId", "Account", "accountId"),
    ],
}

ACCOUNTS = [f"A-{i}" for i in range(8)]
# Each account's parent is the one of half its number.
PARENTS = {f"A-{i}": f"A-{i // 2}" for i in range(1, 8)}
# The last one belongs to no account.
CONTACTS: list[tuple[str, str | None]] = [
    ("c0", "A-0"), ("c1", "A-0"), ("c2", "A-1"), ("c3", "A-7"), ("c4", None),
]  # fmt: skip
DOCUMENTS = [(n, f"A-{n % 4}") for n in range(12)]


def add(graph: Graph, kind: str, record: str, **values: Any) -> None:
    one = URIRef(f"http://crm.example/{kind}/{record}")
    graph.add((one, RDF.type, URIRef(NS + kind)))
    for name, value in values.items():
        if value is not None:
            graph.add((one, URIRef(NS + name), Literal(value)))


def _records() -> Graph:
    graph = Graph()
    for key in ACCOUNTS:
        add(graph, "Account", key, accountId=key, name=f"Company {key}", parentId=PARENTS.get(key))
    for key, account in CONTACTS:
        add(graph, "Contact", key, accountId=account, fullName=f"Contact {key}")
    for number, account in DOCUMENTS:
        note = f"Note {number}"
        add(graph, "Document", str(number), number=number, title=note, accountId=account)
    return graph


def _value(term: Any) -> Any:
    value = term.toPython() if isinstance(term, Literal) else str(term)
    if isinstance(value, Decimal):
        return float(value)
    return value if isinstance(value, (str, int, float)) else str(term)


class Fabric:
    """What it was asked is in `asked`. `answers` has other answers, by a text in the question."""

    def __init__(self, catalog: dict[str, Any] = CATALOG, records: Graph | None = None) -> None:
        self.catalog = catalog
        self.records = _records() if records is None else records
        self.asked: list[str] = []
        self.catalogs = 0
        self.answers: dict[str, httpx.Response | dict[str, Any]] = {}
        self.sparql: str | None = None
        self.unmatched: Any = []
        self.error = "This cannot be answered."
        # When each request said to stop, and whether such a request is refused.
        self.deadlines: list[str | None] = []
        self.takes_deadlines = True
        # Whether its answers say what each source ran.
        self.cites = False
        # What its answers say besides, such as when they were made.
        self.headers: dict[str, str] = {}
        # rdflib reads one query at a time.
        self._lock = threading.Lock()

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self), base_url="http://fabric")

    def __call__(self, request: httpx.Request) -> httpx.Response:
        answer = self._answer(request)
        answer.headers.update(self.headers)
        return answer

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.deadlines.append(request.headers.get("X-CDF-Deadline"))
        if self.deadlines[-1] is not None and not self.takes_deadlines:
            return httpx.Response(400, json={"detail": "deadline exceeds the configured maximum"})
        if request.url.path == "/catalog/manifest":
            self.catalogs += 1
            return httpx.Response(200, json=self.catalog)
        body = json.loads(request.content)
        if request.url.path == "/nl-preview":
            error = None if self.sparql else self.error
            return httpx.Response(
                200, json={"sparql": self.sparql, "error": error, "unmatched_terms": self.unmatched}
            )
        assert request.url.path == "/federate" and body.keys() == {"sparql", "allow_partial"}
        sparql = body["sparql"]
        self.asked.append(sparql)
        for text, answer in self.answers.items():
            if text in sparql:
                if isinstance(answer, httpx.Response):
                    return answer
                return httpx.Response(200, json=self._envelope(sparql, []) | answer)
        reason = self._refused(sparql)
        if reason:
            return httpx.Response(422, json={"detail": f"unsupported query construct: {reason}"})
        with self._lock:
            found: Any = self.records.query(sparql)
        rows = [
            {str(name): _value(row[name]) for name in found.vars if row[name] is not None}
            for row in found
        ]
        return httpx.Response(200, json=self._envelope(sparql, rows))

    def _envelope(self, sparql: str, rows: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "status": "grounded",
            "bindings": rows,
            "conceptual_sparql": sparql,
            "citations": [
                {
                    "source_id": source["sourceId"],
                    "kind": source["sourceId"].partition(":")[0],
                    "native_query": f"{source['sourceId']} for {sparql}",
                }
                for source in self.catalog["sources"]
                if self.cites and any(f"<{one['iri']}>" in sparql for one in source["concepts"])
            ],
            "catalog_version": {"generation": 1, "content_hash": self.catalog["contentHash"]},
        }

    def _refused(self, sparql: str) -> str | None:
        for word in ("UNION", "VALUES", "BIND", "||", " IN ", "GROUP BY"):
            if word in sparql:
                return word
        for optional in re.findall(r"OPTIONAL \{([^}]*)\}", sparql):
            if "FILTER" in optional:
                return "FILTER in OPTIONAL"
        required = re.sub(r"OPTIONAL \{[^}]*\}", "", sparql)
        for name in re.findall(r"\?(\w+)", " ".join(re.findall(r"FILTER\((.*)\)", sparql))):
            if f" ?{name} ." not in required:
                return f"FILTER on unbound variable ?{name}"
        types = {
            (concept["iri"], prop["iri"]): (prop["datatype"] or "").removeprefix(XSD)
            for source in self.catalog["sources"]
            for concept in source["concepts"]
            for prop in concept["mapping"]["properties"]
        }
        class_of = dict(re.findall(r"\?(\w+) a <([^>]*)>", sparql))
        order = re.search(r"ORDER BY \?(\w+)", sparql)
        for entity, prop, name in re.findall(r"\?(\w+) <([^>]*)> \?(\w+) \.", sparql):
            if entity not in class_of:  # Of a question that was written by hand, with prefixes.
                continue
            datatype = types.get((class_of[entity], prop))
            if datatype is None:
                return f"unmapped property {prop}"
            if order and order[1] == name and datatype not in ("string", "integer", "date"):
                return "ORDER BY"
            text = re.search(rf'FILTER\(.*\?{name} [<=]+ "[^"]*"(\^\^)?', sparql)
            if text and datatype == "date" and not text[1]:
                return "a date compared with a text"
        return None
