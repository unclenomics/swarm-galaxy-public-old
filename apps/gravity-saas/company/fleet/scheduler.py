"""Single-company transactions over durable test inventory. No work is executed here."""

import json
import re

from company.store import new_id, now
from .model import Conflict, LEASE_MINUTES, blocked, capacity, choose, machine_settings, number, work_spec


def identifier(value):
    if not re.fullmatch("[0-9a-f]{32}", value or ""):
        raise ValueError("Reopen the form and try again.")
    return value


class Fleet:
    def __init__(self, query, company, *, local):
        self.company = company
        self.query = query
        # SQLite already holds BEGIN IMMEDIATE. Serialize the whole placement decision
        # per company on Postgres, including RAM/disk checks across different slots.
        if not local:
            self.sql("SELECT id FROM companies WHERE id=? FOR UPDATE").fetchone()
        self.time = now()

    def sql(self, statement, *params):
        return self.query(statement, (self.company, *params))

    def machines(self):
        rows = self.sql("SELECT id,revision,settings FROM fleet_machines WHERE company=? ORDER BY name_key")
        return [dict(json.loads(row["settings"]), id=row["id"], revision=row["revision"]) for row in rows]

    def machine(self, key):
        row = self.sql("SELECT revision,settings FROM fleet_machines WHERE company=? AND id=?",
                       identifier(key)).fetchone()
        if row is None:
            raise LookupError
        return dict(json.loads(row["settings"]), id=key, revision=row["revision"])

    def save(self, data):
        key = identifier(data.get("id"))
        settings = machine_settings(data)
        settings["off"] = []
        revision = number(data.get("revision"), "Revision", 0, 2_147_483_646)
        if revision:
            current = self.machine(key)
            settings["off"] = [slot for slot in current["off"] if slot <= settings["slots"]]
            if self.sql("""SELECT 1 FROM fleet_leases WHERE company=? AND machine=? AND slot>?
                           AND outcome IS NULL""", key, settings["slots"]).fetchone():
                raise Conflict("A removed slot still has a lease. Turn it off until the work finishes.")
        self.write(key, revision, settings)

    def switch(self, data):
        key = data.get("id")
        settings = self.machine(key)
        revision = number(data.get("revision"), "Revision", maximum=2_147_483_646)
        settings.pop("id")
        settings.pop("revision")
        field = data.get("field")
        if field == "slot":
            slot = number(data.get("slot"), "Slot", maximum=settings["slots"])
            settings["off"] = sorted(set(settings["off"]) ^ {slot})
        elif field in ("online", "low_memory", "reserved"):
            settings[field] = not settings[field]
        else:
            raise ValueError("Choose a slot or availability setting.")
        self.write(key, revision, settings)

    def write(self, key, revision, settings):
        name = settings["name"].casefold()
        if self.sql("SELECT 1 FROM fleet_machines WHERE company=? AND name_key=? AND id<>?",
                    name, key).fetchone():
            raise Conflict("Choose a different machine name. This one is already in use.")
        encoded = json.dumps(settings)
        if revision:
            changed = self.query(
                """UPDATE fleet_machines SET revision=revision+1, name_key=?, settings=?
                   WHERE company=? AND id=? AND revision=?""",
                (name, encoded, self.company, key, revision),
            )
        else:
            changed = self.sql(
                """INSERT INTO fleet_machines (company,id,name_key,revision,settings)
                   VALUES (?,?,?,1,?) ON CONFLICT DO NOTHING""", key, name, encoded,
            )
        if not changed.rowcount:
            raise Conflict("This machine has changed. Reopen its settings before editing.")

    def submit(self, data):
        key = identifier(data.get("id"))
        spec = work_spec(data)
        existing = self.sql("SELECT spec FROM fleet_requests WHERE company=? AND id=?", key).fetchone()
        if existing:
            if json.loads(existing["spec"]) != spec:
                raise Conflict("That request was already used. Open a new test request.")
            return
        position = self.sql(
            "SELECT COALESCE(MAX(position),0)+1 AS n FROM fleet_requests WHERE company=?"
        ).fetchone()["n"]
        self.sql("INSERT INTO fleet_requests(company,id,position,spec) VALUES (?,?,?,?)",
                 key, position, json.dumps(spec))

    def cancel(self, key):
        cancelled = self.sql(
            """UPDATE fleet_requests SET closed='cancelled' WHERE company=? AND id=? AND closed IS NULL
               AND NOT EXISTS (SELECT 1 FROM fleet_leases WHERE company=fleet_requests.company
                               AND request_id=fleet_requests.id AND outcome IS NULL)""", identifier(key),
        )
        if not cancelled.rowcount:
            raise Conflict("That request is no longer waiting. Check its current lease.")

    def claim_action(self, action, data):
        token = identifier(data.get("token"))
        row = self.sql(
            "SELECT request_id,expires,outcome FROM fleet_leases WHERE company=? AND token=?", token,
        ).fetchone()
        if not row:
            raise LookupError
        if row["outcome"] or row["expires"] <= self.time:
            return "That lease has ended. Any replacement lease is unchanged."
        if action == "finish":
            self.query(
                "UPDATE fleet_leases SET outcome='finished',ended=? WHERE company=? AND token=?",
                (self.time, self.company, token),
            )
            self.sql("UPDATE fleet_requests SET closed='finished' WHERE company=? AND id=?", row["request_id"])
            return "Work finished. The slot is released."
        if action == "extend":
            if data.get("expires") != str(row["expires"]):
                return "The lease was already extended. Check its new expiry."
            self.query(
                "UPDATE fleet_leases SET expires=? WHERE company=? AND token=?",
                (row["expires"] + LEASE_MINUTES * 60, self.company, token),
            )
            return f"Lease extended by {LEASE_MINUTES} minutes."
        if action == "expire":
            self.query("UPDATE fleet_leases SET expires=? WHERE company=? AND token=?",
                       (self.time, self.company, token))
            return "Simulated a missed renewal."
        raise ValueError("Choose a lease action.")

    def snapshot(self):
        machines = {m["id"]: dict(m, active=[]) for m in self.machines()}
        rows = self.sql(
            """SELECT r.id,r.spec,r.position,l.machine,l.slot,l.token,l.expires,l.placement
               FROM fleet_requests r LEFT JOIN fleet_leases l
               ON l.company=r.company AND l.request_id=r.id AND l.outcome IS NULL
               WHERE r.company=? AND r.closed IS NULL ORDER BY r.position"""
        )
        active, waiting = [], []
        for row in rows:
            job = dict(row)
            job.update(json.loads(job.pop("spec")))
            if job["token"]:
                job["due"] = job["expires"] <= self.time
                machine = machines[job["machine"]]
                job["on"] = machine["name"]
                machine["active"].append(job)
                active.append(job)
            else:
                waiting.append(job)
        for machine in machines.values():
            machine.update(capacity(machine, machine["active"]))
        return list(machines.values()), active, waiting

    def reconcile(self):
        recovered = self.query(
            """UPDATE fleet_leases SET outcome='expired',ended=?
               WHERE company=? AND outcome IS NULL AND expires<=?""",
            (self.time, self.company, self.time),
        ).rowcount
        machines, _, waiting = self.snapshot()
        placed = 0
        for job in waiting:
            # Oldest eligible request first. Recompute the winner's headroom before
            # considering the next request, even if it belongs to another pool.
            machine, reason = choose(machines, job)
            if machine:
                slot = machine["next_slot"]
                self.sql(
                    """INSERT INTO fleet_leases
                       (company,token,request_id,machine,machine_name,placement,slot,camera,expires)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    new_id(), job["id"], machine["id"], machine["name"], reason,
                    slot, int(job["camera"]), self.time + LEASE_MINUTES * 60,
                )
                machine["active"].append(dict(job, slot=slot))
                machine.update(capacity(machine, machine["active"]))
                placed += 1
        return recovered, placed

    def overview(self):
        machines, active, waiting = self.snapshot()
        for job in waiting:
            job["reasons"] = [(m["name"], blocked(m, job) or "Ready for placement") for m in machines]
        history = self.sql(
            """SELECT r.spec,l.machine_name,l.slot,l.ended,l.outcome FROM fleet_leases l
               JOIN fleet_requests r ON r.company=l.company AND r.id=l.request_id
               WHERE l.company=? AND l.outcome IS NOT NULL ORDER BY l.ended DESC,l.token LIMIT 8"""
        )
        return {
            "machines": machines, "active": active, "waiting": waiting,
            "ready": sum(m["ready"] for m in machines),
            "due": sum(job["due"] for job in active),
            "history": [dict(name=json.loads(row["spec"])["name"],
                             machine=row["machine_name"], slot=row["slot"],
                             outcome=row["outcome"], ended=row["ended"]) for row in history],
        }
