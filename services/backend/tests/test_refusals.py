"""What the service answers when it does not do as asked."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from test_graph_api import REF, InWords

from cgv_backend.app import create_app
from cgv_backend.protocol import PERFORMANCE_BUDGETS, LoadRequest

SOURCE = "/api/v1/sources/bank/"
VALIDATE = "/api/v1/spec/validate"
JSON = {"Content-Type": "application/json"}
SEED = {"classIri": "A", "keys": {"k": 1}}
MOST = PERFORMANCE_BUDGETS["max_payload_bytes"]


def api(backend: Any = None) -> TestClient:
    app = create_app(backend_for=lambda: backend or InWords([REF]))
    return TestClient(app, raise_server_exceptions=False)


def refusal(answer: Any) -> tuple[int, str, str]:
    said = answer.json()
    assert set(said) == {"code", "message"}
    return answer.status_code, said["code"], said["message"]


@pytest.mark.parametrize(
    ("path", "body", "status", "message"),
    [
        ("load", '{"limit": 0}', 422, "limit: Input should be greater than or equal to 1."),
        ("load", '{"limit": NaN}', 422, "limit: Input should be a finite number."),
        ("load", "{", 422, "The body is not JSON."),
        ("load", "", 422, "The body: Field required."),
        ("load", b'"\xff"', 400, "There was an error parsing the body"),
        ("expand", "{}", 422, "The body: expansion needs at least one of seedIds and seeds."),
        ("expand", '{"seeds": [{"keys": {}}]}', 422, "seeds.0.classIri: Field required."),
    ],
)
def test_a_request_that_does_not_fit(
    path: str, body: str | bytes, status: int, message: str
) -> None:
    answer = api().post(SOURCE + path, content=body, headers=JSON)
    assert refusal(answer) == (status, "INVALID_REQUEST", message)


def test_a_refusal_lists_a_few_faults_and_repeats_no_value() -> None:
    wrong = {"limit": "hunter2", "timeoutMs": "hunter2", "classIris": ["A", *range(5)]}
    _, _, message = refusal(api().post(SOURCE + "load", json=wrong))
    assert message.endswith(" And 4 more.")
    assert "hunter2" not in message
    _, _, message = refusal(api().post(SOURCE + "load", json={"x" * 5000: 1}))
    assert len(message) < 200


@pytest.mark.parametrize(
    ("path", "body"),
    [
        (SOURCE + "load", {}),
        (SOURCE + "expand", {"seeds": [SEED]}),
        (SOURCE + "query", {"query": "SELECT"}),
        (SOURCE + "translate", {"question": "Which?"}),
        (VALIDATE, {"spec": {}}),
    ],
)
def test_a_field_that_is_not_known_is_refused(path: str, body: dict[str, Any]) -> None:
    backend = InWords([REF])
    given = api(backend)
    assert given.post(path, json=body).status_code == 200
    before = len(backend.asked)
    answer = given.post(path, json={**body, "clasIris": ["A"]})
    assert refusal(answer) == (422, "INVALID_REQUEST", "clasIris: There is no such field.")
    assert len(backend.asked) == before


def test_what_is_sent_back_or_comes_from_elsewhere_may_say_more() -> None:
    seed = {**SEED, "release": 3}
    assert api().post(SOURCE + "expand", json={"seeds": [seed]}).status_code == 200
    ref = {"system": "external", "ontology_id": "o", "version": "1", "more": 1}
    ontology = {"ref": ref, "classes": [{"iri": "A", "label": "A", "more": 1}], "more": 1}
    assert api().post(VALIDATE, json={"spec": {}, "ontology": ontology}).status_code == 200
    # Python callers may use either name.
    assert LoadRequest(class_iris=["A"]) == LoadRequest(classIris=["A"])


@pytest.mark.parametrize(
    ("spec", "cause"),
    [
        ("[" * 500 + "]" * 500, "nested too deep"),
        ('{"a": 1' + "0" * 400 + "}", "a number in it is too large"),
        ('{"a": "\\ud800"}', "a text in it is not Unicode"),
    ],
)
def test_a_spec_that_the_core_cannot_read(spec: str, cause: str) -> None:
    # Also without a backend.
    answer = TestClient(create_app()).post(VALIDATE, content=f'{{"spec": {spec}}}', headers=JSON)
    status, code, message = refusal(answer)
    assert (status, code) == (400, "INVALID_REQUEST")
    assert cause in message


def test_no_such_route_or_method() -> None:
    assert refusal(api().get("/api/v1/nothing"))[:2] == (404, "NOT_FOUND")
    answer = api().get(SOURCE + "load")
    assert refusal(answer)[:2] == (405, "METHOD_NOT_ALLOWED")
    assert answer.headers["Allow"] == "POST"


@pytest.mark.parametrize(
    ("raised", "said"),
    [
        (HTTPException(401), (401, "UNAUTHORIZED", "Unauthorized")),
        (HTTPException(403, "Not yours."), (403, "FORBIDDEN", "Not yours.")),
        (HTTPException(402, {"code": "PAY", "message": "Pay."}), (402, "PAY", "Pay.")),
        (HTTPException(409, ["?"]), (409, "REFUSED", "The request was refused.")),
        (HTTPException(503, "Later."), (503, "FAILED", "Later.")),
    ],
)
def test_what_a_host_refuses(raised: HTTPException, said: tuple[int, str, str]) -> None:
    def backend_for() -> Any:
        raise raised

    raised.headers = {"WWW-Authenticate": "Bearer"}
    answer = TestClient(create_app(backend_for=backend_for)).get("/api/v1/sources")
    assert refusal(answer) == said
    assert answer.headers["WWW-Authenticate"] == "Bearer"


def test_a_host_can_send_a_caller_elsewhere() -> None:
    def backend_for() -> Any:
        raise HTTPException(303, headers={"Location": "/sign-in"})

    given = TestClient(create_app(backend_for=backend_for), follow_redirects=False)
    answer = given.get("/api/v1/sources")
    assert (answer.status_code, answer.headers["Location"]) == (303, "/sign-in")


def test_a_fault_of_the_service_says_nothing_of_itself() -> None:
    class Broken(InWords):
        def load_subgraph(self, *_: Any) -> Any:
            raise RuntimeError("secret_collection")

    answer = api(Broken([REF])).post(SOURCE + "load", json={})
    assert refusal(answer) == (500, "FAILED", "The service has failed.")


def test_a_body_over_the_limit_is_not_read() -> None:
    def text(size: int) -> bytes:
        return b'{"spec": "' + b"x" * (size - 12) + b'"}'

    assert api().get("/health").json()["budgets"]["max_payload_bytes"] == MOST
    assert len(text(MOST)) == MOST
    assert api().post(VALIDATE, content=text(MOST), headers=JSON).status_code == 200
    message = "The request is larger than 15 MB, the most that is read."
    answer = api().post(VALIDATE, content=text(MOST + 1), headers=JSON)
    assert refusal(answer) == (413, "TOO_LARGE", message)

    # A body in chunks does not say how long it is.
    def chunks() -> Iterator[bytes]:
        yield text(MOST)
        yield b" "

    answer = api().post(VALIDATE, content=chunks(), headers=JSON)
    assert refusal(answer) == (413, "TOO_LARGE", message)


def test_the_limits_in_health_are_ones_that_are_kept() -> None:
    budgets = api().get("/health").json()["budgets"]
    assert "max_concurrent_queries_per_session" not in budgets
    for path, field, limit, body in (
        ("load", "limit", "admission_refusal_nodes", {}),
        ("query", "limit", "admission_refusal_nodes", {"query": "SELECT"}),
        ("expand", "limit", "max_expand_limit", {"seeds": [SEED]}),
        ("load", "timeoutMs", "max_query_timeout_ms", {}),
    ):
        for more, status in ((0, 200), (1, 422)):
            given = {**body, field: budgets[limit] + more}
            assert api().post(SOURCE + path, json=given).status_code == status


def test_the_api_description_gives_the_format() -> None:
    described = api().get("/openapi.json").json()
    assert "HTTPValidationError" not in described["components"]["schemas"]
    for path in (VALIDATE, "/api/v1/sources/{source_id}/load"):
        answers = described["paths"][path]["post"]["responses"]
        shape = answers["default"]["content"]["application/json"]["schema"]
        assert shape == {"$ref": "#/components/schemas/RefusalInfo"}
