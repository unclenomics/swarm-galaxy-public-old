"""Resolve GE-126 settings without exposing checkout paths, source refs or provider data."""

from dataclasses import dataclass
from hashlib import sha256
import json
import re


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return sha256(encode(value).encode()).hexdigest()


@dataclass(frozen=True)
class Scope:
    company: str
    project: str
    environment: int
    action: str

    def key(self):
        return self.company, self.project, self.environment, self.action


def _index(rows):
    result = {}
    for row in rows:
        key = row["id"]
        if type(key) is not int or key < 1 or key in result:
            raise ValueError
        result[key] = row
    return result


def _bindings(row, schema):
    settings = json.loads(row["settings"])
    if schema:
        settings = schema.normalize(settings)
        if schema.readiness(settings):
            return []
    if settings["kind"] != "code" or not settings["repositories"]:
        return []
    machines = _index(settings["machines"])
    targets = _index(settings["destinations"])
    pools = _index(settings["pools"])
    paths = {(b["machine"], b["alias"]) for b in settings["bindings"] if b["path"]}
    result = []
    for key, env in _index(settings["environments"]).items():
        machine = machines[env["machine"]]
        pool = pools[env["overridePool"] or env["pool"]]
        target = targets[env["overrideDestination"] or env["destination"]]
        if target["kind"] not in ("review", "archive"):
            continue
        if not all(repo["ref"] and (machine["id"], repo["alias"]) in paths
                   for repo in settings["repositories"]):
            continue
        result.append({
            "project": row["id"], "name": settings["name"], "environment": key,
            "label": env["name"], "machine": machine["name"], "pool": pool["name"],
            "destination": target["name"], "revision": row["revision"],
            "binding": {
                "setup": digest([row["revision"], settings]), "revision": row["revision"],
                "worker": machine["id"], "pool": pool["id"], "target": target["id"],
                "kind": target["kind"],
            },
        })
    return result


def catalog(query, db, company, project=None):
    if db.local:
        if not query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_settings'").fetchone():
            return []
    elif not query("SELECT to_regclass('product_settings') AS relation").fetchone()["relation"]:
        return []
    try:
        from ..products import schema
    except ModuleNotFoundError as error:
        if error.name != "company.products":
            raise
        # Only the disposable SQLite demonstration supplies settings without GE-126.
        if not db.local:
            return []
        schema = None
    sql = "SELECT id,revision,settings FROM product_settings WHERE company=?"
    params = (company,)
    if project is not None:
        sql += " AND id=?"
        params += (project,)
    sql += " ORDER BY id"
    if not db.local:
        sql += " FOR SHARE"
    choices = []
    for row in query(sql, params).fetchall():
        if not re.fullmatch("[a-f0-9]{32}", row["id"]):
            continue
        try:
            choices.extend(_bindings(row, schema))
        except (ValueError, KeyError, TypeError, RecursionError):
            continue
    return choices
