"""The calls to a running data fabric."""

from __future__ import annotations

from typing import Any

import httpx

from cgv_backend.adapters.http import said, send
from cgv_backend.errors import BackendError


class FabricService:
    """One fabric as one caller sees it, through a client that already says who is asking.

    `client` has the fabric's base URL and, if it needs one, the caller's bearer token. What that
    caller may not see, the fabric leaves out of its catalog and its answers.
    """

    def __init__(self, client: httpx.Client) -> None:
        self._client = client

    def catalog(self, timeout_ms: int) -> dict[str, Any]:
        try:
            return send(self._client, "GET", "/catalog/manifest", timeout_ms)
        except BackendError as error:
            if error.code != "SOURCE_REFUSED":
                raise
            raise BackendError(
                "NO_ONTOLOGY", "The source does not say what it holds.", detail=error.detail
            ) from error

    def federate(self, sparql: str, timeout_ms: int) -> dict[str, Any]:
        """The answer's envelope. If a source fails and the rest still answers, that is told in it."""
        body = {"sparql": sparql, "allow_partial": True}
        return send(self._client, "POST", "/federate", timeout_ms, body)

    @staticmethod
    def wrong(error: BackendError) -> BackendError:
        """The error of a query that a person wrote, with the fabric's reason. It writes that for
        whoever asks, without what they may not see. Any other status is not about the query."""
        reason = said(error)
        if error.status != 422 or not isinstance(reason, str) or not reason.strip():
            return error
        message = f"The source cannot answer this query: {reason.strip()}"
        return BackendError("BAD_QUERY", message, detail=error.detail)

    def translate(self, question: str, timeout_ms: int) -> str:
        """The SPARQL that the fabric makes of a question, which is not run yet."""
        out = send(self._client, "POST", "/nl-preview", timeout_ms, {"question": question})
        sparql = out.get("sparql")
        if isinstance(sparql, str) and sparql.strip():
            return sparql
        why = out.get("error")
        # The fabric writes this for whoever asks, without what they may not see.
        message = why if isinstance(why, str) and why else "The source does not understand this."
        raise BackendError("NOT_UNDERSTOOD", message)
