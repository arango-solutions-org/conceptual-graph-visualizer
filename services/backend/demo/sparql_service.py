"""The SPARQL service as the demo runs it: one query is parsed at a time.

rdflib's parser works out how to call each part of its grammar when a query first uses it. If two
queries do so at the same moment, that part fails for every query until the service is started
again. The page asks several things at once, so the demo would run into it.
"""

from threading import Lock
from typing import Any

from rdflib.plugins.sparql import parser

_parse = parser.parseQuery
_one_at_a_time = Lock()


def _parse_alone(*args: Any, **kwargs: Any) -> Any:
    with _one_at_a_time:
        return _parse(*args, **kwargs)


# Before the service is imported, which takes the function from there.
parser.parseQuery = _parse_alone

from arango_sparql.service.app import app

__all__ = ["app"]
