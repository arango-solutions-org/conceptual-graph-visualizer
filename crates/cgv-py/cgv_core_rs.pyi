"""The Rust contract core (`crates/cgv-core`) as a Python extension."""

def call(op: str, input: str) -> str:
    """Runs one core operation on JSON text and returns its JSON answer as text.

    The answer is `{"ok": ...}` or `{"error": "..."}`; nothing is raised for a bad input.
    The interpreter lock is released while the core runs.
    """

__version__: str
