"""FastAPI endpoint and Python spec validator parity tests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from cgv_backend.app import app

client = TestClient(app)

ONTOLOGY_PAYLOAD = {
    "ref": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "classes": [
        {"iri": "Account", "label": "Account"},
        {"iri": "CustomerAccount", "label": "Customer Account"},
        {"iri": "VendorAccount", "label": "Vendor Account"},
    ],
    "subClassEdges": [
        {"subClass": "CustomerAccount", "superClass": "Account", "confidence": 1.0},
        {"subClass": "VendorAccount", "superClass": "Account", "confidence": 1.0},
    ],
    "properties": [
        {
            "iri": "riskScore",
            "label": "Risk Score",
            "kind": "datatype",
            "domain": ["Account"],
            "range": ["number"],
            "nullable": True,
        },
        {
            "iri": "tier",
            "label": "Tier",
            "kind": "datatype",
            "domain": ["CustomerAccount"],
            "range": ["string"],
            "nullable": False,
        },
    ],
}

VALID_SPEC = {
    "specVersion": "1.0",
    "id": "spec-1",
    "label": "Account Spec",
    "ontologyRef": {"system": "aoe", "ontology_id": "account-taxonomy", "version": "v1.0.0"},
    "styles": {
        "classes": {
            "Account": {"color": "#4e79a7", "shape": "circle", "icon": "bank"},
        },
        "rules": [
            {
                "id": "r1",
                "label": "High Risk",
                "scope": "node",
                "class": "Account",
                "when": {
                    "property": "riskScore",
                    "op": ">=",
                    "value": 0.8,
                    "missing": {"policy": "notEvaluated"},
                },
                "apply": {"borderColor": "semantic.bad"},
            }
        ],
    },
}


def test_health_and_schema_endpoints() -> None:
    r_health = client.get("/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    r_schema = client.get("/api/v1/spec/schema")
    assert r_schema.status_code == 200
    assert r_schema.json()["title"] == "Conceptual Graph Visualizer Display Specification v1.0"


def test_validate_accepts_valid_spec() -> None:
    r = client.post(
        "/api/v1/spec/validate",
        json={"spec": VALID_SPEC, "ontology": ONTOLOGY_PAYLOAD},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["valid"] is True
    assert body["errors"] == []


def test_validate_rejects_physical_leakage_and_silent_failures() -> None:
    bad_spec = {
        **VALID_SPEC,
        "collection": "accounts",
        "styles": {
            "classes": {
                "CustomerAccont": {"color": "#ff0000", "icon": "fa6-solid:user"},
            },
            "rules": [
                {
                    "id": "bad-op",
                    "label": "Bad Operator",
                    "scope": "node",
                    "class": "VendorAccount",
                    "when": {
                        "property": "tier",
                        "op": "==",
                        "value": {"$ref": "#/controls/t"},
                    },
                    "apply": {"color": "#00ff00"},
                },
                {
                    "id": "cross-scope",
                    "label": "Cross Scope",
                    "scope": "edge",
                    "when": {"property": "source.riskScore", "op": ">", "value": 0.5},
                    "apply": {"color": "#ff0000"},
                },
            ],
        },
    }
    r = client.post(
        "/api/v1/spec/validate",
        json={"spec": bad_spec, "ontology": ONTOLOGY_PAYLOAD},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["valid"] is False
    codes = {e["code"] for e in body["errors"]}
    assert "PHYSICAL_LEAKAGE" in codes
    assert "INVALID_ICON_PREFIX" in codes
    assert "UNKNOWN_CLASS" in codes
    assert "NON_CANONICAL_CONTROL_REF" in codes
    assert "INVALID_OPERATOR" in codes
    assert "DOMAIN_MISMATCH" in codes
    assert "DEFERRED_CROSS_SCOPE_QUALIFIER" in codes
    unknown_cls = next(e for e in body["errors"] if e["code"] == "UNKNOWN_CLASS")
    assert "CustomerAccount" in unknown_cls["suggestion"]
