"""The calls to a running `arango-sparql-py` service."""

from __future__ import annotations

import copy
import re
from collections.abc import Mapping
from typing import Any

import httpx

from cgv_backend.adapters.http import said, send
from cgv_backend.errors import BackendError

TENANT = "X-Tenant-Id"

# What is wrong with a query, by the code that the service refuses it with. Its own words can name
# collections, or say what it runs.
_WRONG = {
    "E_SCHEMA_RESOLVE": "The query names something that is not in the ontology.",
    "E_SPARQL_UNSUPPORTED": "The query has something in it that this source cannot answer.",
    "E_SPARQL_PATH_DEPTH": "The query follows a path that is too long.",
}
_UNREAD = "E_SPARQL_PARSE"
_AT = re.compile(r"\s*\(at char \d+\), \(line:(\d+), col:(\d+)\)")


def _stored(value: Any) -> Any:
    """A value as the database holds it. It keeps a number that 64 bits do not hold as a float, and
    writes some of those in digits, which read as an integer look exact to the last one."""
    if isinstance(value, dict):
        return {key: _stored(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_stored(item) for item in value]
    if isinstance(value, int) and not -(2**63) <= value < 2**64:
        return float(value)
    return value


class SparqlService:
    """One database, through a client that already carries its session.

    `client` has the service's base URL and the headers that open the database, such as the
    `X-Arango-Session` token from the service's `/connect`. The tenant comes from the source.
    """

    def __init__(self, client: httpx.Client, *, turtle: str | None = None) -> None:
        self._client = client
        self._turtle = turtle
        self._headers: dict[str, str] = {}

    def for_tenant(self, tenant_id: str | None) -> SparqlService:
        """The same service, asked for one tenant's records only."""
        if tenant_id is not None and not (tenant_id.isascii() and tenant_id.isprintable()):
            raise ValueError("a tenant id that is not plain ASCII cannot be sent to the service")
        already = self._client.headers.get(TENANT)
        if already is not None and already != tenant_id:
            raise ValueError("the client is set to another tenant than the source")
        out = copy.copy(self)
        out._headers = {TENANT: tenant_id} if tenant_id else {}
        return out

    def _send(
        self, method: str, path: str, timeout_ms: int, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        try:
            return send(self._client, method, path, timeout_ms, body, self._headers)
        except BackendError as error:
            if "ANALYZER_NOT_INSTALLED" in (error.detail or ""):
                raise BackendError(
                    "ANALYZER_NOT_INSTALLED",
                    "The source has no schema analyzer, so it cannot say what it holds.",
                    detail=error.detail,
                ) from error
            raise

    def execute(
        self,
        sparql: str,
        timeout_ms: int,
        *,
        graph: bool = False,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"sparql": sparql, "graph": graph}
        if self._turtle is not None:
            body["ontology_ttl"] = self._turtle
        if params:
            body["params"] = dict(params)
        out = self._send("POST", "/execute", timeout_ms, body)
        return out | {"bindings": _stored(out.get("bindings"))}

    @staticmethod
    def wrong(error: BackendError) -> BackendError:
        """The error of a query that a person wrote, which says what to change if that is known."""
        detail = said(error)
        code = detail.get("code") if isinstance(detail, dict) else None
        message = _WRONG.get(code) if isinstance(code, str) else None
        if code == _UNREAD:
            # Only this one quotes the query and nothing else.
            reason = str(detail.get("error", "")).partition("SPARQL: ")[2].strip()
            where = _AT.sub(r" (line \1, column \2)", reason)
            message = f"The query cannot be read. {where}".strip()
        if error.code != "SOURCE_REFUSED" or message is None:
            return error
        return BackendError("BAD_QUERY", message, detail=error.detail)

    def turtle(self, timeout_ms: int) -> str:
        """The ontology that queries are asked in: the host's, or the one the service has found."""
        if self._turtle is None:
            answer = self._send("GET", "/schema/owl", timeout_ms)
            found = answer.get("turtle")
            if answer.get("status") == "pending":
                raise BackendError(
                    "SCHEMA_PENDING", "The source is still being analyzed. Try again shortly."
                )
            if not isinstance(found, str) or not found.strip():
                raise BackendError("NO_ONTOLOGY", "The source has no ontology.")
            # Sent with every query from now on, so that both sides keep to the same one.
            self._turtle = found
        return self._turtle
