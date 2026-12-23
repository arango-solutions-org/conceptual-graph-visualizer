"""The calls to a running `arango-sparql-py` service."""

from __future__ import annotations

import copy
import logging
from collections.abc import Mapping
from typing import Any

import httpx

from cgv_backend.errors import BackendError

_log = logging.getLogger(__name__)

TENANT = "X-Tenant-Id"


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
            answer = self._client.request(
                method, path, json=body, headers=self._headers, timeout=timeout_ms / 1000
            )
        except httpx.TimeoutException as error:
            raise BackendError(
                "TIMEOUT", f"The source gave no answer within {timeout_ms / 1000:g} seconds."
            ) from error
        except httpx.HTTPError as error:
            raise BackendError(
                "SOURCE_UNREACHABLE", "The source could not be reached.", detail=str(error)
            ) from error
        if answer.status_code == 401:
            raise BackendError("SESSION_EXPIRED", "The session with the source has ended.")
        if answer.status_code == 429:
            raise BackendError(
                "RATE_LIMITED", "The source has had too many queries. Try again in a minute."
            )
        if answer.status_code == 504:
            raise BackendError("TIMEOUT", "The source stopped the query, because it took too long.")
        if answer.status_code >= 400:
            if "ANALYZER_NOT_INSTALLED" in answer.text:
                raise BackendError(
                    "ANALYZER_NOT_INSTALLED",
                    "The source has no schema analyzer, so it cannot say what it holds.",
                    detail=answer.text,
                )
            _log.warning("%s was refused (%s): %s", path, answer.status_code, answer.text)
            if answer.status_code >= 500:
                raise BackendError("SOURCE_FAILED", "The source has failed.", detail=answer.text)
            raise BackendError(
                "SOURCE_REFUSED", "The source refused the query.", detail=answer.text
            )
        try:
            out = answer.json()
        except ValueError as error:
            raise BackendError(
                "SOURCE_UNREADABLE", "The source's answer could not be read."
            ) from error
        if not isinstance(out, dict):
            raise BackendError("SOURCE_UNREADABLE", "The source's answer could not be read.")
        return out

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
        return self._send("POST", "/execute", timeout_ms, body)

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
