"""IRIs and values as SPARQL text."""

from __future__ import annotations

import json
import re
from typing import Any

from cgv_backend.errors import BackendError

XSD = "http://www.w3.org/2001/XMLSchema#"
NUMBERS = {
    XSD + name
    for name in (
        "integer", "int", "long", "short", "byte", "decimal", "double", "float",
        "nonNegativeInteger", "positiveInteger", "nonPositiveInteger", "negativeInteger",
        "unsignedLong", "unsignedInt", "unsignedShort", "unsignedByte",
    )
}  # fmt: skip
_PLAIN = {XSD + "string", *NUMBERS}


def iri(text: str) -> str:
    if re.search(r'[\x00-\x20<>"{}|^`\\]', text) or ":" not in text:
        raise BackendError("BAD_IRI", "The ontology or the request holds an IRI that is not valid.")
    return f"<{text}>"


def literal(value: Any, datatype: str | None = None) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return json.dumps(value, allow_nan=False)
    if not isinstance(value, str):
        raise BackendError("BAD_KEY", "A key is not a text, a number or a boolean.")
    # JSON's escapes are SPARQL's too. But SPARQL reads \uXXXX before all else, so that a backslash
    # that is followed by such a text must itself be written that way.
    text = json.dumps(value, ensure_ascii=False).replace("\\\\", "\\u005C" * 2)
    typed = datatype is not None and datatype.startswith(XSD) and datatype not in _PLAIN
    return f"{text}^^{iri(datatype)}" if typed and datatype else text


def fits(value: Any, datatype: str | None) -> bool:
    """Whether a value is of the kind that its property declares. The service finds no other when
    it compares them."""
    if datatype is None or not datatype.startswith(XSD):
        return True
    if isinstance(value, bool):
        return datatype == XSD + "boolean"
    if isinstance(value, (int, float)):
        return datatype in NUMBERS
    return datatype not in NUMBERS and datatype != XSD + "boolean"


def large_number(value: Any, datatype: str | None) -> int | float | None:
    """The number that a key given as text may stand for. Large ones come as text, since a browser
    would change them."""
    if not isinstance(value, str) or not re.fullmatch(
        r"-?[0-9][0-9.e+]{15,}|-?[0-9.]+e\+[0-9]+", value
    ):
        return None
    try:
        number = json.loads(value)
    except ValueError:
        return None
    large = abs(number) >= 2**53 and json.dumps(number) == value
    return number if large and fits(number, datatype) else None


# What may stand before the kind of query: space, comments and declarations.
_PROLOGUE = re.compile(
    r"(?:\s+|#[^\n\r]*|BASE\s*<[^>]*>|PREFIX\s*[^\s:#<]*:\s*<[^>]*>)", re.IGNORECASE
)


def selects(query: str) -> bool:
    """Whether this is a SELECT, or something that cannot be read: that is for the service to say."""
    at = 0
    while found := _PROLOGUE.match(query, at):
        at = found.end()
    return re.match(r"(?:ASK|CONSTRUCT|DESCRIBE)\b", query[at:], re.IGNORECASE) is None
