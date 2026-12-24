"""The arena page over a real ArangoDB, all of it on this machine:

    uv run --extra dev python demo/run.py

Starts a throwaway database in Docker with a made-up bank in it, the `arango-sparql-py` service,
this backend, and the page. Ctrl+C stops all of them and removes the database.
"""

from __future__ import annotations

import os
import random
import secrets
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
from arango import ArangoClient

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PAGE = int(os.environ.get("CGV_DEMO_PORT", "5190"))
PASSWORD = secrets.token_urlsafe(16)

BANKS = ["Northgate Savings", "Harbor Mutual", "Kestrel Bank", "Elm Street Credit Union"]
FIRST = [
    "Amara",
    "Bastian",
    "Chiara",
    "Dmitri",
    "Elif",
    "Farah",
    "Gustavo",
    "Hana",
    "Ivo",
    "Jelena",
    "Kofi",
    "Leila",
    "Mateus",
]
LAST = [
    "Okafor",
    "Lindqvist",
    "Moretti",
    "Volkov",
    "Demir",
    "Haddad",
    "Ferreira",
    "Sato",
    "Novak",
    "Petrovic",
    "Mensah",
]
PEOPLE, ACCOUNTS, TRANSFERS = 400, 1200, 1500


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def wait_for(what: str, url: str, process: subprocess.Popen[bytes] | None = None) -> None:
    for _ in range(240):
        if process is not None and process.poll() is not None:
            raise SystemExit(f"{what} stopped before it was ready.")
        try:
            # Any answer will do, a refusal to sign in as well.
            if httpx.get(url, timeout=2).status_code < 500:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.25)
    raise SystemExit(f"{what} did not start.")


def store_bank(url: str) -> None:
    client = ArangoClient(hosts=url)
    client.db("_system", username="root", password=PASSWORD).create_database("bank")
    db = client.db("bank", username="root", password=PASSWORD)
    draw = random.Random(11)

    def add(collection: str, rows: list[dict[str, Any]]) -> None:
        db.create_collection(collection, edge="_from" in rows[0])
        db.collection(collection).import_bulk(rows, halt_on_error=True)

    def account(i: int) -> dict[str, Any]:
        kind = "vendor" if i % 5 == 4 else "customer"
        row = {"_key": f"a{i}", "accountId": f"A-{i:05}", "name": f"Account {10000 + i}"}
        # Some have never been scored.
        scored = {"riskScore": round(draw.random() ** 2, 2)} if draw.random() < 0.8 else {}
        return {**row, "kind": kind, **scored}

    def near(i: int) -> int:
        """Mostly an account close by, so that there are neighbourhoods to find."""
        return (
            (i + draw.randint(1, 12)) % ACCOUNTS
            if draw.random() < 0.9
            else draw.randrange(ACCOUNTS)
        )

    def link(source: int, collection: str, target: int) -> dict[str, str]:
        return {"_from": f"accounts/a{source}", "_to": f"{collection}/{collection[0]}{target}"}

    add("banks", [{"_key": f"b{i}", "partyId": f"B-{i}", "name": n} for i, n in enumerate(BANKS)])
    people = (f"{FIRST[i % len(FIRST)]} {LAST[i % len(LAST)]}" for i in range(PEOPLE))
    add(
        "people",
        [{"_key": f"p{i}", "partyId": f"P-{i:04}", "name": n} for i, n in enumerate(people)],
    )
    add("accounts", [account(i) for i in range(ACCOUNTS)])
    add("ownedBy", [link(i, "people", i * PEOPLE // ACCOUNTS) for i in range(ACCOUNTS)])
    add("heldAt", [link(i, "banks", draw.randrange(len(BANKS))) for i in range(ACCOUNTS)])
    sources = [draw.randrange(ACCOUNTS) for _ in range(TRANSFERS)]
    add("transfersTo", [link(i, "accounts", near(i)) for i in sources])
    client.close()


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    database, sparql, api = free_port(), free_port(), free_port()
    url = f"http://127.0.0.1:{database}"
    running: list[subprocess.Popen[bytes]] = []
    container = f"cgv-demo-{database}"

    def start(command: list[str], cwd: Path = REPO, **env: str) -> subprocess.Popen[bytes]:
        # In a group of its own, so that what it starts ends with it.
        process = subprocess.Popen(
            command, cwd=cwd, env={**os.environ, **env}, start_new_session=True
        )
        running.append(process)
        return process

    def serve(app: str, port: int, *more: str, **env: str) -> subprocess.Popen[bytes]:
        command = [sys.executable, "-m", "uvicorn", app, "--port", str(port), *more]
        return start([*command, "--log-level", "warning"], HERE.parent, **env)

    try:
        # The page needs it. The first time this compiles the Rust core, which can take minutes.
        print("Building @cgv/core", flush=True)
        build = ["npm", "run", "build", "--prefix", "packages/core"]
        subprocess.run(build, cwd=REPO, stdout=subprocess.DEVNULL, check=True)
        print("Starting ArangoDB", flush=True)
        # The password goes in the environment, where a list of processes does not show it.
        subprocess.run(
            ["docker", "run", "-d", "--rm", "--name", container, "-e", "ARANGO_ROOT_PASSWORD"]
            + ["-p", f"127.0.0.1:{database}:8529", "arangodb:3.12"],
            env={**os.environ, "ARANGO_ROOT_PASSWORD": PASSWORD},
            stdout=subprocess.DEVNULL,
            check=True,
        )
        wait_for("ArangoDB", f"{url}/_api/version")
        store_bank(url)
        print("Starting the services", flush=True)
        login = {
            "ARANGO_URL": url,
            "ARANGO_DB": "bank",
            "ARANGO_USER": "root",
            "ARANGO_PASSWORD": PASSWORD,
        }
        # The ontology goes along with every query, so there is nothing to analyze. Browsing by
        # hand asks more often than the service's default allows.
        service = serve(
            "arango_sparql.service.app:app",
            sparql,
            SCHEMA_ANALYZER_REQUIRED="false",
            COMPUTE_RATE_LIMIT_PER_MINUTE="1000",
            ARANGO_SPARQL_LOG_LEVEL="WARNING",
            **login,
        )
        backend = serve(
            "cgv_backend.adapters.arangodb.server:from_environment",
            api,
            "--factory",
            CGV_SPARQL_URL=f"http://127.0.0.1:{sparql}",
            CGV_ONTOLOGY=str(HERE / "bank.ttl"),
            CGV_SOURCE_LABEL="Bank in ArangoDB",
            **login,
        )
        wait_for("The SPARQL service", f"http://127.0.0.1:{sparql}/health", service)
        wait_for("The backend", f"http://127.0.0.1:{api}/health", backend)
        page = start(
            ["npm", "run", "harness", "--workspace", "@cgv/react", "--"]
            + ["--port", str(PAGE), "--strictPort"],
            CGV_API_URL=f"http://127.0.0.1:{api}",
        )
        wait_for("The page", f"http://localhost:{PAGE}/arena.html", page)
        print(f"\nOpen http://localhost:{PAGE}/arena.html (Ctrl+C stops everything)", flush=True)
        while all(process.poll() is None for process in running):
            time.sleep(0.5)
        raise SystemExit("One of the services has stopped.")
    except KeyboardInterrupt:
        print("\nStopping", flush=True)
    finally:
        # A second Ctrl+C must not leave anything running, nor stop `docker rm`, which inherits this.
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        try:
            for process in reversed(running):
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGTERM)
            for process in running:
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
        finally:
            remove = ["docker", "rm", "-f", "-v", container]
            subprocess.run(remove, capture_output=True, check=False)


if __name__ == "__main__":
    main()
