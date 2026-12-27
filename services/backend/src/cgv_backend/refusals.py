"""How the service says no: every error it answers is `{"code", "message"}`, and a body over the
limit that `/health` gives is refused.

`message` is for the reader and `code` is stable. Of a request that does not fit, the message names
the fields and not what was in them, since an answer can end up in a log.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from cgv_backend.errors import BackendError
from cgv_backend.protocol import PERFORMANCE_BUDGETS

_log = logging.getLogger(__name__)

INVALID = "INVALID_REQUEST"

# The statuses of a `BackendError`. The rest are requests that cannot be answered as they are: 400.
STATUS = {
    "UNKNOWN_SOURCE": 404,
    "NODE_NOT_FOUND": 404,
    "RATE_LIMITED": 429,
    "SCHEMA_PENDING": 503,
    "TIMEOUT": 504,
    # The caller did nothing wrong: what is behind this service did not do its part.
    "ANALYZER_NOT_INSTALLED": 502,
    "BAD_ONTOLOGY": 502,
    "NO_ONTOLOGY": 502,
    "SESSION_EXPIRED": 502,
    "SIGN_IN_REFUSED": 502,
    "SOURCE_FAILED": 502,
    "SOURCE_REFUSED": 502,
    "SOURCE_UNREACHABLE": 502,
    "SOURCE_UNREADABLE": 502,
}

# The codes of an `HTTPException`. Python's own names for some of these change between its versions.
_CODES = {
    400: INVALID,
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    413: "TOO_LARGE",
    415: INVALID,
    422: INVALID,
    429: "RATE_LIMITED",
}

# As many faults of one request as its message lists, and as much of a field's name.
_LISTED = 3
_NAMED = 80


def _fault(error: Mapping[str, Any]) -> str:
    if error["type"] == "json_invalid":
        return "The body is not JSON."
    where = ".".join(str(part) for part in error["loc"] if part != "body")
    # A name can be anything that JSON can hold, also what cannot be written as UTF-8.
    where = where[:_NAMED].encode("utf-8", "replace").decode("utf-8") or "The body"
    if error["type"] == "extra_forbidden":
        return f"{where}: There is no such field."
    return f"{where}: {str(error['msg']).removeprefix('Value error, ')}."


def _faults(errors: Sequence[Mapping[str, Any]]) -> str:
    more = len(errors) - _LISTED
    said = [_fault(error) for error in errors[:_LISTED]]
    return " ".join(said + ([f"And {more} more."] if more > 0 else []))


async def _unanswered(request: Request, error: Exception) -> Response:
    assert isinstance(error, BackendError)
    if error.detail is not None:
        _log.warning("%s: %s: %s", request.url.path, error.code, error.detail)
    return JSONResponse(
        {"code": error.code, "message": error.message}, status_code=STATUS.get(error.code, 400)
    )


async def _invalid(request: Request, error: Exception) -> Response:
    assert isinstance(error, RequestValidationError)
    return JSONResponse({"code": INVALID, "message": _faults(error.errors())}, status_code=422)


async def _refused(request: Request, error: Exception) -> Response:
    """Also what a host raises, such as a 401. Its `detail` is the message, or both."""
    assert isinstance(error, HTTPException)
    if error.status_code < 400:
        return await http_exception_handler(request, error)
    said: Any = error.detail
    if not isinstance(said, Mapping):
        said = {"message": said}
    code, message = said.get("code"), said.get("message")
    if not isinstance(code, str):
        code = _CODES.get(error.status_code, "REFUSED" if error.status_code < 500 else "FAILED")
    if not isinstance(message, str):
        message = "The request was refused."
    return JSONResponse(
        {"code": code, "message": message}, status_code=error.status_code, headers=error.headers
    )


async def _failed(request: Request, error: Exception) -> Response:
    # The error itself goes on to the server, which logs it.
    return JSONResponse({"code": "FAILED", "message": "The service has failed."}, status_code=500)


class BodyLimit:
    """Refuses a body of more than `most` bytes, before it is read if its length is given.

    FastAPI has a limit too, but answers it in plain text, and only its later versions have it.
    """

    def __init__(self, app: ASGIApp, most: int) -> None:
        self.app = app
        self.most = most

    def _refusal(self) -> HTTPException:
        most = f"{self.most / 1024 / 1024:g} MB"
        return HTTPException(413, f"The request is larger than {most}, the most that is read.")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = dict(scope["headers"]).get(b"content-length", b"")
        if length.isdigit() and int(length) > self.most:
            answer = await _refused(Request(scope), self._refusal())
            await answer(scope, receive, send)
            return
        read = 0

        async def counted() -> Message:
            nonlocal read
            message = await receive()
            read += len(message.get("body", b""))
            if read > self.most:
                raise self._refusal()
            return message

        await self.app(scope, counted, send)


def add_refusals(app: FastAPI) -> None:
    app.add_exception_handler(BackendError, _unanswered)
    app.add_exception_handler(RequestValidationError, _invalid)
    app.add_exception_handler(HTTPException, _refused)
    app.add_exception_handler(Exception, _failed)
    app.add_middleware(BodyLimit, most=PERFORMANCE_BUDGETS["max_payload_bytes"])
