"""Isolated approval lab. Run from apps/gravity-saas with a new SQLite path."""

import argparse
import json
from pathlib import Path
import secrets

from company.app import create_app, DEMO_ACCOUNTS
from company.approvals.bindings import Scope
from company.approvals.policy import Gate
from company.identity import LocalIdentity
from company.store import Database, create_company, new_id

ACCOUNTS = {**DEMO_ACCOUNTS, "iris@alder.example": "alder-reviewer"}
TEAM = {
    "owner@alder.example": "owner", "owen@alder.example": "operator",
    "iris@alder.example": "operator", "vera@alder.example": "viewer",
}


def settings(name):
    return {
        "workspace": "Alder", "name": name, "campaign": "", "kind": "code",
        "aliases": [{"id": 1, "name": "Source"}],
        "machines": [{"id": 1, "name": "Juniper 01"}, {"id": 2, "name": "Juniper 02"}],
        "repositories": [{"id": 1, "name": "Client", "alias": 1, "ref": "demo"}],
        "bindings": [{"machine": i, "alias": 1, "path": f"/fictional/{i}"} for i in (1, 2)],
        "pools": [{"id": 1, "name": "Studio", "slots": 2}],
        "destinations": [
            {"id": 1, "name": "Build shelf", "kind": "review"},
            {"id": 2, "name": "Release vault", "kind": "archive"},
        ],
        "environments": [
            {"id": i, "name": label, "machine": i, "pool": 1, "destination": 1,
             "overridePool": None, "overrideDestination": 2 if i == 2 else None, "overrideRef": ""}
            for i, label in ((1, "Sandbox"), (2, "Staging"))
        ],
    }


def seed(query, company, project, name):
    query("INSERT INTO product_settings(company,id,revision,settings) VALUES (?,?,1,?)",
          (company, project, json.dumps(settings(name))))


def fixture_table(query):
    query("""CREATE TABLE IF NOT EXISTS product_settings(
             company TEXT NOT NULL REFERENCES companies(id), id TEXT NOT NULL,
             revision INTEGER NOT NULL, settings TEXT NOT NULL, PRIMARY KEY(company,id))""")


def demo(path, port):
    with path.open("xb"):
        pass
    db = Database(path, local=True)
    db.migrate()
    company = create_company(db, "Alder Works", "owner@alder.example")
    first, second = sorted((new_id(), new_id()))
    with db.transaction() as query:
        fixture_table(query)
        query("DELETE FROM invitations WHERE company=?", (company,))
        for email, role in TEAM.items():
            query("INSERT INTO members(company,subject,email,role) VALUES (?,?,?,?)",
                  (company, ACCOUNTS[email], email, role))
        seed(query, company, first, "Northstar")
        seed(query, company, second, "Meridian")
        for env, action, stages in ((1, "build", "none"), (2, "release", "operator-owner")):
            gate = Gate(query, db, Scope(company, first, env, action))
            saved = gate.submit(ACCOUNTS["owner@alder.example"], {
                "command": "save", "version": "0", "role": "both", "worker": "bound",
                "account": "new", "stages": stages, "minutes": "15", "setup": gate.binding["setup"],
            })
            if not saved.ok:
                raise RuntimeError(saved.message)
    app = create_app(db, LocalIdentity(ACCOUNTS), f"http://127.0.0.1:{port}",
                     secrets.token_hex(32), local=True)
    app.config["APPROVAL_NAMES"] = {
        ACCOUNTS[f"{name}@alder.example"]: name.capitalize()
        for name in ("owen", "iris", "owner", "vera")
    }
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--port", type=int, default=18767)
    args = parser.parse_args()
    if not args.db.is_absolute() or args.db.exists() or not args.db.parent.is_dir():
        parser.error("Choose a fresh absolute path in an existing scratch folder.")
    demo(args.db, args.port).run(host="127.0.0.1", port=args.port)
