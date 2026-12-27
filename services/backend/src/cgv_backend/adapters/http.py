"""One JSON call to a service behind an adapter, with its failures as `BackendError`s."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Mapping
from typing import Any

import httpx

from cgv_backend.errors import BackendError

_log = logging.getLogger(__name__)


def send(
    client: httpx.Client,
    method: str,
    path: str,
    timeout_ms: int,
    body: Mapping[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
    heard: Callable[[httpx.Response], None] | None = None,
) -> dict[str, Any]:
    """`heard` is given any answer that comes, a refusal as well."""
    try:
        answer = client.request(method, path, json=body, headers=headers, timeout=timeout_ms / 1000)
    except httpx.TimeoutException as error:
        raise BackendError(
            "TIMEOUT", f"The source gave no answer within {timeout_ms / 1000:g} seconds."
        ) from error
    except httpx.LocalProtocolError:
        # The request could not be written. The message quotes what was wrong with it, which can
        # be the header that holds the token, and details are logged.
        raise BackendError(
            "SOURCE_UNREACHABLE",
            "The source could not be reached.",
            detail="The request could not be written. Check the token for stray characters.",
        ) from None
    except httpx.HTTPError as error:
        raise BackendError(
            "SOURCE_UNREACHABLE", "The source could not be reached.", detail=str(error)
        ) from error
    if heard is not None:
        heard(answer)
    if answer.status_code == 401:
        raise BackendError("SESSION_EXPIRED", "The session with the source has ended.")
    if answer.status_code == 429:
        raise BackendError(
            "RATE_LIMITED", "The source has had too many queries. Try again in a minute."
        )
    if answer.status_code == 504:
        raise BackendError("TIMEOUT", "The source stopped the query, because it took too long.")
    if answer.status_code >= 400:
        _log.warning("%s was refused (%s): %s", path, answer.status_code, answer.text)
        if answer.status_code >= 500:
            raise BackendError("SOURCE_FAILED", "The source has failed.", detail=answer.text)
        raise BackendError(
            "SOURCE_REFUSED",
            "The source refused the query.",
            detail=answer.text,
            status=answer.status_code,
        )
    try:
        out = answer.json()
    except ValueError as error:
        raise BackendError("SOURCE_UNREADABLE", "The source's answer could not be read.") from error
    if not isinstance(out, dict):
        raise BackendError("SOURCE_UNREADABLE", "The source's answer could not be read.")
    return out


def said(error: BackendError) -> Any:
    """What the service said of a request that it refused: the `detail` of its answer."""
    try:
        answer = json.loads(error.detail or "")
    except ValueError:
        return None
    return answer.get("detail") if isinstance(answer, dict) else None
