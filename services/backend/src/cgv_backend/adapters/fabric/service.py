"""The calls to a running data fabric."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from cgv_backend.adapters.http import said, send
from cgv_backend.errors import BackendError
from cgv_backend.protocol import TranslatedQuestion

# Until when the fabric may work on a request. Without it, it stops at a time of its own.
DEADLINE = "X-CDF-Deadline"
# Only a longer wait than this is told. For a shorter one the fabric's own limit is long enough.
LONG_MS = 30_000
# The fabric is to stop this much earlier than the wait for it ends, so that what it did find
# still arrives. It can stop a source up to a second late.
SPARE_MS = 2000
# After a refusal it is not told for this long. The cause can be one that passes.
UNTOLD_S = 600
# An answer can be dated when it was asked for, and not when it was made. So only one that came
# this soon says what time it is there.
QUICK = timedelta(seconds=2)
# Such a date is in whole seconds and took some time to arrive. Less than this is no difference
# between the clocks.
SAME_CLOCK = timedelta(seconds=5)


class FabricService:
    """One fabric as one caller sees it, through a client that already says who is asking.

    `client` has the fabric's base URL and, if it needs one, the caller's bearer token. What that
    caller may not see, the fabric leaves out of its catalog and its answers.
    """

    def __init__(self, client: httpx.Client) -> None:
        self._client = client
        self._told_from = 0.0
        # How far the fabric's clock is ahead of this one.
        self._ahead = timedelta()

    def _send(
        self,
        method: str,
        path: str,
        timeout_ms: int,
        body: dict[str, Any] | None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        asked = datetime.now(UTC)
        return send(
            self._client,
            method,
            path,
            timeout_ms,
            body,
            headers,
            lambda answer: self._heard(answer, asked),
        )

    def _heard(self, answer: httpx.Response, asked: datetime) -> None:
        now = datetime.now(UTC)
        # With an age it is not from the fabric, but kept by something in between.
        if "age" in answer.headers or now - asked > QUICK:
            return
        try:
            ahead = parsedate_to_datetime(answer.headers["date"]) - now
        except (KeyError, TypeError, ValueError):
            return
        self._ahead = ahead if abs(ahead) > SAME_CLOCK else timedelta()

    def _ask(
        self, method: str, path: str, timeout_ms: int, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        started = time.monotonic()
        if timeout_ms <= LONG_MS or started < self._told_from:
            return self._send(method, path, timeout_ms, body)
        until = datetime.now(UTC) + self._ahead + timedelta(milliseconds=timeout_ms - SPARE_MS)
        told = {DEADLINE: until.isoformat()}
        try:
            return self._send(method, path, timeout_ms, body, told)
        except BackendError as error:
            if error.status != 400:
                raise
        left = timeout_ms - int((time.monotonic() - started) * 1000)
        out = self._send(method, path, max(left, 1), body)
        # It was the time that it refused: it allows less, or its clock is not ours.
        self._told_from = time.monotonic() + UNTOLD_S
        return out

    def catalog(self, timeout_ms: int) -> dict[str, Any]:
        try:
            return self._ask("GET", "/catalog/manifest", timeout_ms)
        except BackendError as error:
            if error.code != "SOURCE_REFUSED":
                raise
            raise BackendError(
                "NO_ONTOLOGY", "The source does not say what it holds.", detail=error.detail
            ) from error

    def federate(self, sparql: str, timeout_ms: int) -> dict[str, Any]:
        """The answer's envelope. If a source fails and the rest still answers, that is told in it."""
        body = {"sparql": sparql, "allow_partial": True}
        return self._ask("POST", "/federate", timeout_ms, body)

    @staticmethod
    def wrong(error: BackendError) -> BackendError:
        """The error of a query that a person wrote, with the fabric's reason. It writes that for
        whoever asks, without what they may not see. Any other status is not about the query."""
        reason = said(error)
        if error.status != 422 or not isinstance(reason, str) or not reason.strip():
            return error
        message = f"The source cannot answer this query: {reason.strip()}"
        return BackendError("BAD_QUERY", message, detail=error.detail)

    def translate(self, question: str, timeout_ms: int) -> TranslatedQuestion:
        """The SPARQL that the fabric makes of a question, which is not run yet."""
        out = self._ask("POST", "/nl-preview", timeout_ms, {"question": question})
        sparql = out.get("sparql")
        if isinstance(sparql, str) and sparql.strip():
            words = out.get("unmatched_terms")
            unmatched = [w for w in words if isinstance(w, str)] if isinstance(words, list) else []
            return TranslatedQuestion(language="sparql", query=sparql, unmatched=unmatched)
        why = out.get("error")
        if isinstance(why, str) and DEADLINE in why:
            # It asks for a later one, which is not for whoever asked the question to give.
            message = "The source had too little time to turn this into a query."
            raise BackendError("TIMEOUT", message)
        # The fabric writes this for whoever asks, without what they may not see.
        message = why if isinstance(why, str) and why else "The source does not understand this."
        raise BackendError("NOT_UNDERSTOOD", message)
