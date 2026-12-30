"""The graph endpoints, over a made-up backend, and the session with the SPARQL service."""

from __future__ import annotations

import json
import socket
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from bank import NS, TURTLE
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient

from cgv_backend.adapters.arangodb import SparqlService, connect
from cgv_backend.adapters.arangodb.server import from_environment
from cgv_backend.adapters.fabric import server as fabric_server
from cgv_backend.app import create_app
from cgv_backend.errors import BackendError
from cgv_backend.identity import mint_conceptual_id
from cgv_backend.protocol import (
    ClassDef,
    EntityLocator,
    ExpandRequest,
    GraphNode,
    GraphView,
    GraphViewMeta,
    LoadRequest,
    OntologyModel,
    OntologyRef,
    SourceRef,
    TranslatedQuestion,
)

REF = SourceRef(
    backendKind="made-up",
    sourceId="bank",
    displayName="Bank",
    tenantId="acme",
    ontologyRef=OntologyRef(system="external", ontology_id="bank", version="1"),
)


class Reported(GraphView):
    report: dict[str, int]


class MadeUp:
    """As much of a backend as the endpoints use."""

    def __init__(self, refs: list[SourceRef], error: BackendError | None = None) -> None:
        self.refs = refs
        self.error = error
        self.asked: list[Any] = []

    def supported_query_languages(self) -> list[str]:
        return ["sparql"]

    def list_sources(self) -> list[SourceRef]:
        return self.refs

    def get_ontology(self, source: SourceRef) -> OntologyModel:
        return OntologyModel(ref=source.ontology_ref, classes=[ClassDef(iri="A", label="A")])

    def load_subgraph(self, source: SourceRef, request: LoadRequest) -> GraphView:
        self.asked.append((source, request))
        if self.error is not None:
            raise self.error
        node = GraphNode(id="a", label="A", attributes={"risk": None})
        return Reported(
            nodes=[node], edges=[], meta=GraphViewMeta(partial=True), report={"rows": 1}
        )

    def expand_nodes(self, source: SourceRef, request: ExpandRequest) -> GraphView:
        self.asked.append((source, request))
        keys = {"small": 7, "large": 2**53 + 1, "float": 1e16}
        locator = EntityLocator(classIri="A", keys=keys)
        found = GraphNode(id="b", label="B", attributes=keys, locator=locator)
        return GraphView(nodes=[found, GraphNode(id="c", label="C", review=None, locator=None)])

    def execute_query(
        self, source: SourceRef, language: str, query: str, params: dict[str, Any], **limits: int
    ) -> GraphView:
        self.asked.append((source, language, query, params, limits))
        if self.error is not None:
            raise self.error
        return GraphView(nodes=[GraphNode(id="q", label="Q")])


class InWords(MadeUp):
    def translate_question(
        self, source: SourceRef, question: str, *, timeout_ms: int
    ) -> TranslatedQuestion:
        self.asked.append((source, question, timeout_ms))
        return TranslatedQuestion(query="SELECT")


def client(backend: Any) -> TestClient:
    return TestClient(create_app(backend_for=lambda: backend))


def test_without_a_backend_there_are_no_graph_endpoints() -> None:
    assert TestClient(create_app()).get("/api/v1/sources").status_code == 404


def test_sources_and_their_ontology() -> None:
    api = client(MadeUp([REF]))
    [source] = api.get("/api/v1/sources").json()
    assert (source["sourceId"], source["displayName"]) == ("bank", "Bank")
    ontology = api.get("/api/v1/sources/bank/ontology").json()
    assert ontology["classes"] == [{"iri": "A", "label": "A"}]


def test_a_large_number_in_a_rule_is_sent_as_in_a_view() -> None:
    class Styled(MadeUp):
        def get_ontology(self, source: SourceRef) -> OntologyModel:
            when = {"property": "p", "op": "in", "value": [2**53 + 1, 7]}
            plain = super().get_ontology(source)
            return plain.model_copy(update={"styles": {"rules": [{"when": when}]}})

    [rule] = client(Styled([REF])).get("/api/v1/sources/bank/ontology").json()["styles"]["rules"]
    assert rule["when"]["value"] == ["9007199254740993", 7]


def test_loading_says_all_that_the_backend_says() -> None:
    backend = MadeUp([REF])
    body = client(backend).post("/api/v1/sources/bank/load", json={"limit": 5}).json()
    assert body == {
        "nodes": [{"id": "a", "label": "A", "attributes": {"risk": None}}],
        "edges": [],
        "meta": {"abstractionLevel": "instance", "partial": True},
        "report": {"rows": 1},
    }
    [(source, request)] = backend.asked
    assert source == REF and request.limit == 5


def test_expanding() -> None:
    backend = MadeUp([REF])
    seed = {"classIri": "A", "keys": {"k": 1}, "sourceId": "bank"}
    answer = client(backend).post("/api/v1/sources/bank/expand", json={"seeds": [seed]})
    [node, bare] = answer.json()["nodes"]
    assert node["id"] == "b" and answer.json()["edges"] == []
    # A browser would read the large one as another number.
    keys = {"small": 7, "large": "9007199254740993", "float": "1e+16"}
    assert node["locator"]["keys"] == keys
    ids = [mint_conceptual_id("A", list(keys), k) for k in (keys, {**keys, "float": 1e16})]
    assert ids[0] == ids[1]
    # What a backend leaves empty is absent, as the types in @cgv/core say.
    assert bare == {"id": "c", "label": "C"}
    assert node["attributes"]["large"] == "9007199254740993"
    assert backend.asked[0][1].seeds[0].keys == {"k": 1}
    assert client(backend).post("/api/v1/sources/bank/expand", json={}).status_code == 422


def test_a_query_that_someone_wrote() -> None:
    backend = MadeUp([REF])
    api = client(backend)
    path = "/api/v1/sources/bank/query"
    given = {"query": "SELECT ?a", "limit": 7, "timeoutMs": 900}
    assert api.post(path, json=given).json()["nodes"] == [{"id": "q", "label": "Q"}]
    assert backend.asked == [(REF, "sparql", "SELECT ?a", {}, {"limit": 7, "timeout_ms": 900})]
    other = api.post(path, json={"query": "FOR a IN b RETURN a", "language": "aql"})
    assert (other.status_code, other.json()["code"]) == (400, "UNSUPPORTED_LANGUAGE")
    for wrong in ({}, {"query": ""}, {"query": "x" * 20_001}, {"query": "x", "limit": 0}):
        assert api.post(path, json=wrong).status_code == 422
    assert len(backend.asked) == 1


def test_a_question_in_words_becomes_a_query_that_is_not_run() -> None:
    backend = InWords([REF])
    path = "/api/v1/sources/bank/translate"
    answer = client(backend).post(path, json={"question": "Which accounts?"})
    assert answer.json() == {"language": "sparql", "query": "SELECT", "unmatched": []}
    assert backend.asked == [(REF, "Which accounts?", 15_000)]
    none = client(MadeUp([REF])).post(path, json={"question": "Which accounts?"})
    assert (none.status_code, none.json()["code"]) == (400, "NO_QUESTIONS")


def test_a_source_says_how_it_is_asked() -> None:
    for backend, words in ((MadeUp([REF]), False), (InWords([REF]), True)):
        [source] = client(backend).get("/api/v1/sources").json()
        assert (source["queryLanguages"], source["takesQuestions"]) == (["sparql"], words)


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("UNKNOWN_CLASS", 400),
        ("NODE_NOT_FOUND", 404),
        ("RATE_LIMITED", 429),
        ("SOURCE_REFUSED", 502),
        ("TIMEOUT", 504),
    ],
)
def test_an_error_has_a_status_and_a_code_and_keeps_its_detail(code: str, status: int) -> None:
    error = BackendError(code, "Something for the reader.", detail="secret_collection")
    answer = client(MadeUp([REF], error)).post("/api/v1/sources/bank/load", json={})
    assert answer.status_code == status
    assert answer.json() == {"code": code, "message": "Something for the reader."}


def test_a_caller_does_not_choose_between_tenants() -> None:
    other = REF.model_copy(update={"tenant_id": "demo"})
    api = client(MadeUp([REF, other]))
    answer = api.post("/api/v1/sources/bank/load", json={})
    assert (answer.status_code, answer.json()["code"]) == (404, "UNKNOWN_SOURCE")


def test_a_source_id_can_hold_a_slash() -> None:
    api = client(MadeUp([REF.model_copy(update={"source_id": "bank/1"})]))
    assert api.get("/api/v1/sources/bank%2F1/ontology").status_code == 200
    assert api.post("/api/v1/sources/bank%2F1/load", json={}).status_code == 200
    seed = {"classIri": "A", "keys": {"k": 1}}
    assert api.post("/api/v1/sources/bank%2F1/expand", json={"seeds": [seed]}).status_code == 200


def test_the_host_decides_what_a_caller_reaches() -> None:
    def backend_for(request: Request) -> Any:
        who = request.headers.get("X-User")
        if who is None:
            raise HTTPException(401)
        return MadeUp([REF] if who == "ada" else [])

    api = TestClient(create_app(backend_for=backend_for))
    assert api.get("/api/v1/sources").status_code == 401
    assert api.get("/api/v1/sources", headers={"X-User": "bob"}).json() == []
    path = "/api/v1/sources/bank/ontology"
    assert api.get(path, headers={"X-User": "bob"}).status_code == 404
    assert api.get(path, headers={"X-User": "ada"}).status_code == 200


# The session.


class Service:
    """Signs in, and ends every session after some requests."""

    def __init__(self, lasts: int = 100, status: int = 200) -> None:
        self.lasts = lasts
        self.status = status
        self.sign_ins: list[dict[str, str]] = []
        self.left = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/connect"):
            self.sign_ins.append(json.loads(request.content))
            self.left = self.lasts
            assert request.extensions["timeout"]["read"] == 1.0
            return httpx.Response(self.status, json={"token": f"t{len(self.sign_ins)}"})
        if request.headers["X-Arango-Session"] != f"t{len(self.sign_ins)}" or self.left == 0:
            return httpx.Response(401)
        self.left -= 1
        assert json.loads(request.content)["sparql"] == "SELECT"
        return httpx.Response(200, json={"bindings": []})


def signed_in(service: Service) -> SparqlService:
    login = {"url": "http://db", "database": "bank", "user": "u", "password": "p"}
    made = connect("http://sparql/root/", **login, transport=httpx.MockTransport(service))
    return SparqlService(made, turtle="")


def test_it_signs_in_once_and_again_when_the_session_has_ended() -> None:
    source = Service(lasts=2)
    asked = signed_in(source)
    for _ in range(3):
        asked.execute("SELECT", 1000)
    assert len(source.sign_ins) == 2
    login = {"url": "http://db", "database": "bank", "username": "u", "password": "p"}
    assert source.sign_ins[0] == login


def test_a_refused_sign_in_is_an_error_of_its_own() -> None:
    asked = signed_in(Service(status=400))
    with pytest.raises(BackendError) as raised:
        asked.execute("SELECT", 1000)
    assert raised.value.code == "SIGN_IN_REFUSED"
    lost = signed_in(Service(lasts=0))
    with pytest.raises(BackendError) as raised:
        lost.execute("SELECT", 1000)
    assert raised.value.code == "SESSION_EXPIRED"


def test_the_server_from_the_environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    for name in ("ARANGO_URL", "ARANGO_DB"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(SystemExit, match="ARANGO_URL and ARANGO_DB"):
        from_environment()
    ontology = tmp_path / "bank.ttl"
    ontology.write_text(TURTLE["pg"], encoding="utf-8")
    monkeypatch.setenv("ARANGO_URL", "http://127.0.0.1:1")
    monkeypatch.setenv("ARANGO_DB", "bank")
    monkeypatch.setenv("CGV_ONTOLOGY", str(ontology))
    api = TestClient(from_environment(), base_url="http://localhost:5190")
    classes = api.get("/api/v1/sources/bank/ontology").json()["classes"]
    assert NS + "Customer" in [c["iri"] for c in classes]
    # A page elsewhere that has its own name point here is not answered.
    elsewhere = api.get("/api/v1/sources", headers={"Host": "evil.example"})
    assert elsewhere.status_code == 400


def test_a_refused_sign_in_does_not_log_the_password(caplog: pytest.LogCaptureFixture) -> None:
    def repeats(request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"detail": [{"input": json.loads(request.content)}]})

    service = connect(
        "http://service",
        url="http://db",
        database="bank",
        user="root",
        password="hunter2",
        transport=httpx.MockTransport(repeats),
    )
    with pytest.raises(BackendError) as refused:
        SparqlService(service).execute("SELECT * {}", 1000)
    answer = client(MadeUp([REF], refused.value)).post("/api/v1/sources/bank/load", json={})
    assert answer.json()["code"] == "SIGN_IN_REFUSED"
    assert "SIGN_IN_REFUSED: status 422" in caplog.text
    assert "hunter2" not in caplog.text + answer.text


@pytest.mark.parametrize("given", ["hunter2\n", " hunter2\r\n", "hunter2"])
def test_space_around_the_token_is_dropped(given: str, monkeypatch: pytest.MonkeyPatch) -> None:
    sent: list[Any] = []

    def made(**options: Any) -> httpx.Client:
        sent.append(options)
        return httpx.Client()

    monkeypatch.setenv("CGV_FABRIC_URL", "http://fabric")
    monkeypatch.setenv("CGV_FABRIC_TOKEN", given)
    monkeypatch.delenv("CGV_ONTOLOGY", raising=False)
    monkeypatch.setattr(fabric_server, "httpx", SimpleNamespace(Client=made))
    fabric_server.from_environment()
    assert sent[0]["headers"] == {"Authorization": "Bearer hunter2"}


def test_a_token_that_cannot_be_sent_is_not_logged(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("CGV_FABRIC_TOKEN", "hunter2\nhunter3")
    monkeypatch.delenv("CGV_ONTOLOGY", raising=False)
    # The headers are looked at only once there is a connection.
    with socket.create_server(("127.0.0.1", 0)) as listening:
        monkeypatch.setenv("CGV_FABRIC_URL", f"http://127.0.0.1:{listening.getsockname()[1]}")
        api = TestClient(fabric_server.from_environment(), base_url="http://localhost")
        answer = api.get("/api/v1/sources/fabric/ontology")
    assert answer.json()["code"] == "SOURCE_UNREACHABLE"
    assert "Check the token" in caplog.text
    assert "hunter" not in caplog.text + answer.text
