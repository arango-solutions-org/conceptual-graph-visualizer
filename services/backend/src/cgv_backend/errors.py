"""What a backend raises when it cannot answer."""

from __future__ import annotations


class BackendError(Exception):
    """A request that a backend did not answer, with a stable code and a message for the reader.

    `detail` is what the store said. It can name collections and hold queries, so it is for logs
    and never for a reader. `status` is the HTTP status that the store answered with, if it did.
    """

    def __init__(
        self, code: str, message: str, *, detail: str | None = None, status: int | None = None
    ) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.detail = detail
        self.status = status
