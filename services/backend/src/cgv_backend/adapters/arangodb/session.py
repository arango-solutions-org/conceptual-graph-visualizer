"""Signs in to an `arango-sparql-py` service, and again when its session has ended."""

from __future__ import annotations

from collections.abc import Generator

import httpx

from cgv_backend.errors import BackendError

SESSION = "X-Arango-Session"


class _Session(httpx.Auth):
    def __init__(self, connect: httpx.URL, login: dict[str, str]) -> None:
        self._connect = connect
        self._login = login
        self._token: str | None = None

    def _sign_in(self, request: httpx.Request) -> Generator[httpx.Request, httpx.Response, str]:
        # The time limit of the request that needs the session holds for this one too.
        answer = yield httpx.Request(
            "POST", self._connect, json=self._login, extensions=request.extensions
        )
        answer.read()
        token = None
        if answer.status_code == 200:
            try:
                token = answer.json().get("token")
            except (ValueError, AttributeError):
                token = None
        if not isinstance(token, str) or not token:
            raise BackendError(
                "SIGN_IN_REFUSED",
                "The source did not accept the sign-in.",
                # Details are logged, and what a service says of a sign-in can repeat the password.
                detail=f"status {answer.status_code}",
            )
        self._token = token
        return token

    def sync_auth_flow(
        self, request: httpx.Request
    ) -> Generator[httpx.Request, httpx.Response, None]:
        token = self._token or (yield from self._sign_in(request))
        request.headers[SESSION] = token
        answer = yield request
        if answer.status_code == 401:
            # Another thread may have signed in again already.
            current = self._token
            if current is None or current == token:
                current = yield from self._sign_in(request)
            request.headers[SESSION] = current
            yield request


def connect(
    service_url: str,
    *,
    url: str,
    database: str,
    user: str,
    password: str,
    transport: httpx.BaseTransport | None = None,
) -> httpx.Client:
    """A client for `SparqlService`. It signs in with its first request."""
    base = httpx.URL(service_url.rstrip("/") + "/")
    login = {"url": url, "database": database, "username": user, "password": password}
    return httpx.Client(
        base_url=base, auth=_Session(base.join("connect"), login), transport=transport
    )
