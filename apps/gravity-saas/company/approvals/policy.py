"""Company policy and simulation worker. Every operation runs in one company transaction."""

from dataclasses import dataclass
from hashlib import sha256
import json
import re

from ..store import new_id, now
from .bindings import Scope, catalog, digest, encode

ACTIONS = {"build": "Build", "release": "Release"}
ROLES = {"deny": "Nobody", "operator": "Operators", "owner": "Owners", "both": "Operators and owners"}
STAGES = {
    "none": (), "owner": ("owner",), "operator": ("operator",),
    "operator-owner": ("operator", "owner"), "owner-operator": ("owner", "operator"),
}
INPUTS = {"standard": "Standard", "diagnostic": "Diagnostics"}
ARTIFACTS = {"candidate": b"simulated candidate", "alternate": b"simulated alternate"}
TRIALS = {
    "exact": "Use the original request", "artifact": "Replace the file",
    "target": "Switch the destination", "inputs": "Change build settings",
    "project": "Use a worker from another project",
}
COMMANDS = {
    "save": {"version", "role", "worker", "account", "stages", "minutes", "setup"},
    "pause": {"version"}, "resume": {"version"}, "reset": {"version"},
    "preview": {"version", "setup", "artifact", "inputs", "nonce"},
    "approve": {"receipt", "fingerprint", "position"},
    "decline": {"receipt", "fingerprint", "position"},
    "revoke": {"receipt", "fingerprint"},
    "check": {"receipt", "fingerprint", "trial"},
}
DENY = {"role": "deny", "worker": None, "account": None, "stages": "operator-owner",
        "minutes": 15, "setup": None}
ID = re.compile("[a-f0-9]{32}")


class Denied(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Denied(reason)


def allowed(role, rule):
    return role in ("operator", "owner") and rule["role"] in (role, "both")


@dataclass(frozen=True)
class Result:
    ok: bool
    message: str
    receipt: str = ""


@dataclass(frozen=True)
class SimulationWorker:
    """Assigned by the simulator, never selected by a browser or inferred from a receipt."""

    company: str
    project: str
    machine: int

    def check(self, gate, receipt, candidate, artifact):
        lock_company(gate.query, gate.db, gate.scope.company)
        gate = Gate(gate.query, gate.db, gate.scope)

        def consume():
            require((self.company, self.project, self.machine) ==
                    (gate.scope.company, gate.scope.project, gate.binding.get("worker")),
                    "This worker is outside the approved project or machine assignment. Use the assigned worker.")
            item = gate.lookup(receipt)
            steps = gate.validate(item)
            payload = item["payload"]
            require(len(steps) == len(payload["steps"]), "Independent approval is still required.")
            require(type(artifact) is bytes and sha256(artifact).hexdigest() == payload["sha256"],
                    "File changed. Use the file you reviewed or start a new request.")
            require(type(candidate) is dict and candidate.get("target") == payload["target"],
                    "Destination changed. Only the original destination is allowed. Start a new request to change it.")
            require(candidate.get("inputs") == payload["inputs"], "Settings changed. Use the original build settings or start a new request.")
            try:
                matches = digest(candidate) == item["fingerprint"]
            except (TypeError, ValueError, RecursionError):
                matches = False
            require(matches, "The action or product settings changed. Start a new request.")
            require(payload["expires"] > now(), "Permission expired. Start a new request.")
            gate.finish(item, "used")
            return Result(True, "Worker check passed. The permission was used once. Nothing was sent.", receipt)

        return gate.record("worker", [self.company, self.project, self.machine], "worker", consume)


def lock_company(query, db, company):
    # SQLite transactions already use BEGIN IMMEDIATE. Serialize decisions and audit order on Postgres.
    if not db.local:
        query("SELECT id FROM companies WHERE id=? FOR UPDATE", (company,))


def audit(query, company, limit=None):
    sql = "SELECT entry FROM approval_audit WHERE company=? ORDER BY sequence DESC"
    if limit:
        sql += " LIMIT ?"
    return [json.loads(row["entry"]) for row in
            query(sql, (company, limit) if limit else (company,)).fetchall()]


class Gate:
    """Use inside Database.transaction after lock_company, including for background checks."""

    def __init__(self, query, db, scope: Scope):
        self.query, self.db, self.scope = query, db, scope
        self.setup = next((row for row in catalog(query, db, scope.company, scope.project)
                           if row["environment"] == scope.environment), None)
        self.binding = self.setup["binding"] if self.setup else {}
        self.protected = scope.action == "release" or self.binding.get("kind") == "archive"
        row = query("""SELECT version,paused,policy FROM approval_rules
                       WHERE company=? AND project=? AND environment=? AND action=?""", scope.key()).fetchone()
        self.version = row["version"] if row else 0
        self.paused = bool(row and row["paused"])
        self.rule = json.loads(row["policy"]) if row else DENY.copy()
        self.current = None

    def role(self, subject):
        sql = "SELECT role FROM members WHERE company=? AND subject=?"
        if not self.db.local:
            sql += " FOR SHARE"
        member = self.query(sql, (self.scope.company, subject)).fetchone()
        return member["role"] if member else None

    def record(self, command, actor, role, operation):
        self.current = None
        try:
            result = operation()
        except Denied as error:
            result = Result(False, str(error), self.current["id"] if self.current else "")
        company = self.scope.company
        seq = self.query("SELECT COALESCE(MAX(sequence),0)+1 AS n FROM approval_audit WHERE company=?",
                         (company,)).fetchone()["n"]
        entry = {
            "sequence": seq, "time": now(), "event": command, "ok": result.ok,
            "reason": result.message, "role": role, "actor": digest([company, actor])[:12],
            "project": digest([company, self.scope.project])[:12],
            "environment": self.scope.environment, "action": self.scope.action,
            "policy": self.version,
        }
        if command in ("save", "reset") and result.ok:
            entry.update(requesters=self.rule["role"], steps=list(STAGES[self.rule["stages"]]),
                         minutes=self.rule["minutes"], worker_enabled=bool(self.rule["worker"]),
                         reference_enabled=bool(self.rule["account"]))
        if self.current:
            data = self.current["payload"]
            entry.update(receipt=self.current["id"], fingerprint=self.current["fingerprint"],
                         expires=data["expires"], artifact_sha256=data["sha256"], target=data["target"],
                         setup_revision=data["revision"], approved_policy=data["policy"])
        self.query("INSERT INTO approval_audit(company,sequence,entry) VALUES (?,?,?)",
                   (company, seq, encode(entry)))
        return result

    def submit(self, subject, fields):
        role = self.role(subject)
        command = fields.get("command")
        if command not in COMMANDS:
            command = "invalid"

        def apply():
            require(self.setup and self.scope.action in ACTIONS, "Product or environment is unavailable.")
            require(command in COMMANDS and set(fields) == COMMANDS[command] | {"command"}
                    and all(type(value) is str for value in fields.values()),
                    "Unexpected or duplicate fields. Use the listed choices only.")
            require(role in ("operator", "owner"), "Your current role is read-only.")
            if "version" in fields:
                require(str(self.version) == fields["version"], "The rules changed. Check the current settings.")
            if "setup" in fields:
                require(self.setup and fields["setup"] == self.binding["setup"],
                        "Product setup changed or is incomplete. Review the current settings.")
            if command in ("save", "reset", "pause", "resume"):
                require(role == "owner", "Only owners can change this policy.")
                return self.configure(command, fields)
            if command == "preview":
                return self.preview(subject, role, fields)
            item = self.lookup(fields["receipt"])
            require(fields["fingerprint"] == item["fingerprint"], "Receipt fingerprint changed. Refresh the page.")
            if command == "revoke":
                require(role == "owner" or subject == item["requester"] or
                        any(step["subject"] == subject for step in self.steps(item)),
                        "Only the owner, requester or an approver can revoke this receipt.")
                self.finish(item, "revoked")
                return Result(True, "Permission revoked. This request can no longer be used.", item["id"])
            if command == "check":
                require(subject == item["requester"] or role == "owner",
                        "Only the requester or an owner can simulate the worker.")
                require(fields["trial"] in TRIALS, "Choose a listed worker test.")
                return self.simulate(item, fields["trial"])
            return self.review(item, subject, role, command, fields["position"])

        return self.record(command, subject, role, apply)

    def configure(self, command, fields):
        if command == "reset":
            self.rule = DENY.copy()
            message = "Access removed. An owner must allow new requests before anyone can continue."
        elif command in ("pause", "resume"):
            require(self.version and self.paused == (command == "resume"), "Someone already changed this rule. Refresh the page.")
            self.paused = command == "pause"
            message = ("Paused. Previous requests can no longer be used." if self.paused else
                       "Resumed. Start a new request to continue.")
        else:
            stages = fields["stages"]
            require(fields["role"] in ROLES and stages in STAGES and fields["minutes"] in ("5", "15", "30", "60")
                    and fields["worker"] in ("off", "bound") and fields["account"] in ("none", "keep", "new"),
                    "Use only the listed roles, references, steps and time limits.")
            require(not self.protected or len(STAGES[stages]) >= 2,
                    "Releases and archive destinations need two independent approval steps.")
            account = self.rule["account"] if fields["account"] == "keep" else None
            require(fields["account"] != "keep" or account and self.rule["setup"] == self.binding["setup"],
                    "Issue a new account reference for these settings.")
            self.rule = {
                "role": fields["role"], "stages": stages, "minutes": int(fields["minutes"]),
                "worker": self.binding["worker"] if fields["worker"] == "bound" else None,
                "account": new_id() if fields["account"] == "new" else account,
                "setup": self.binding["setup"],
            }
            message = "Rules saved. Earlier requests can no longer be used."
        self.version += 1
        self.query("""INSERT INTO approval_rules(company,project,environment,action,version,paused,policy)
                      VALUES (?,?,?,?,?,?,?) ON CONFLICT (company,project,environment,action)
                      DO UPDATE SET version=excluded.version,paused=excluded.paused,policy=excluded.policy""",
                   (*self.scope.key(), self.version, int(self.paused), encode(self.rule)))
        return Result(True, message)

    def available(self):
        require(self.setup and self.scope.action in ACTIONS, "Product or environment is unavailable.")
        require(not self.paused, "Requests are paused. An owner can resume them here.")
        require(self.rule["role"] != "deny", "Denied by default. An owner must choose who can make requests first.")
        require(self.rule["setup"] == self.binding["setup"], "Product setup changed. Save new rules.")
        require(self.rule["worker"] == self.binding["worker"], "Worker permission is off. An owner must allow the assigned machine.")
        require(self.rule["account"], "No account reference. An owner can issue one in Edit rules.")
        require(not self.protected or len(STAGES[self.rule["stages"]]) >= 2,
                "Releases and archive destinations need two independent approval steps.")

    def preview(self, subject, role, fields):
        self.available()
        require(allowed(role, self.rule), "Your role cannot request this action.")
        nonce, artifact = fields["nonce"], fields["artifact"]
        require(ID.fullmatch(nonce) and artifact in ARTIFACTS and fields["inputs"] in INPUTS,
                "Choose a listed file and build settings.")
        receipt = digest([self.scope.key(), subject, nonce])[:32]
        require(not self.query("SELECT 1 FROM approval_requests WHERE company=? AND project=? AND id=?",
                               (self.scope.company, self.scope.project, receipt)).fetchone(),
                "Duplicate preview. Refresh to start a new request.")
        stamp = now()
        payload = {
            **self.binding, "scope": list(self.scope.key()), "id": receipt,
            "requester": digest([self.scope.company, subject]),
            "policy": self.version, "account": self.rule["account"], "inputs": fields["inputs"],
            "artifact": artifact, "sha256": sha256(ARTIFACTS[artifact]).hexdigest(),
            "expires": stamp + 60 * self.rule["minutes"], "steps": list(STAGES[self.rule["stages"]]),
        }
        self.query("""INSERT INTO approval_requests
                      (company,project,environment,action,id,requester,created,payload,fingerprint,state)
                      VALUES (?,?,?,?,?,?,?,?,?,'open')""",
                   (*self.scope.key(), receipt, subject, stamp, encode(payload), digest(payload)))
        self.lookup(receipt)
        return Result(True, "Request saved. Changing the file, settings or destination will block it.", receipt)

    def lookup(self, receipt):
        row = self.query("""SELECT id,requester,payload,fingerprint,state FROM approval_requests
                            WHERE company=? AND project=? AND environment=? AND action=? AND id=?""",
                         (*self.scope.key(), receipt)).fetchone()
        require(row, "Request not found in this project, environment or action.")
        try:
            data = json.loads(row["payload"])
            valid = type(data) is dict and digest(data) == row["fingerprint"]
        except (ValueError, RecursionError):
            valid = False
        require(valid, "Receipt data changed. Start a new request.")
        self.current = dict(row, payload=data)
        return self.current

    def steps(self, item):
        return self.query("""SELECT subject,position,fingerprint FROM approval_steps
                             WHERE company=? AND project=? AND receipt=? ORDER BY position""",
                          (self.scope.company, self.scope.project, item["id"])).fetchall()

    def validate(self, item):
        data = item["payload"]
        require(item["state"] == "open", {
            "used": "Replay blocked. This permission has already been used. Start a new request.", "revoked": "Permission revoked. Start a new request.",
            "declined": "A reviewer declined this request. Start a new request.",
        }.get(item["state"], "Receipt unavailable."))
        require(data["scope"] == list(self.scope.key())
                and data["id"] == item["id"]
                and data["requester"] == digest([self.scope.company, item["requester"]]),
                "Receipt has changed. Start a new request.")
        require(data["expires"] > now(), "Permission expired. Start a new request.")
        self.available()
        require(data["policy"] == self.version and data["account"] == self.rule["account"]
                and data["steps"] == list(STAGES[self.rule["stages"]])
                and all(data.get(k) == v for k, v in self.binding.items()),
                "The rules or product settings changed. Start a new request.")
        require(allowed(self.role(item["requester"]), self.rule), "The requester no longer has access.")
        steps = self.steps(item)
        for index, step in enumerate(steps):
            require(step["position"] == index and step["fingerprint"] == item["fingerprint"]
                    and step["subject"] != item["requester"] and index < len(data["steps"])
                    and self.role(step["subject"]) == data["steps"][index],
                    "A reviewer's approval is no longer valid. Start a new request.")
        return steps

    def review(self, item, subject, role, command, position):
        steps = self.validate(item)
        expected = item["payload"]["steps"]
        index = len(steps)
        require(subject != item["requester"], "Requesters cannot approve their own work.")
        require(all(s["subject"] != subject for s in steps), "A different reviewer must complete each step.")
        require(index < len(expected) and position == str(index), "That step is complete or out of order.")
        require(role == expected[index], "The current step needs a different role.")
        if command == "decline":
            self.finish(item, "declined")
            return Result(True, "Request declined. This receipt cannot be used.", item["id"])
        self.query("""INSERT INTO approval_steps(company,project,receipt,position,subject,fingerprint)
                      VALUES (?,?,?,?,?,?)""",
                   (self.scope.company, self.scope.project, item["id"], index, subject, item["fingerprint"]))
        return Result(True, f"Step {index + 1} approved for this file and destination.", item["id"])

    def finish(self, item, state):
        changed = self.query("""UPDATE approval_requests SET state=?
                                WHERE company=? AND project=? AND environment=? AND action=? AND id=?
                                AND state='open' AND fingerprint=?""",
                             (state, *self.scope.key(), item["id"], item["fingerprint"]))
        require(changed.rowcount == 1, "Receipt already closed. Start a new request.")

    def simulate(self, item, trial):
        require(self.setup, "No worker is assigned to this environment.")
        worker = SimulationWorker(self.scope.company, self.scope.project, self.binding["worker"])
        candidate = item["payload"].copy()
        artifact = ARTIFACTS[candidate["artifact"]]
        if trial == "artifact":
            artifact += b" changed"
        elif trial == "target":
            candidate["target"] += 1
        elif trial == "inputs":
            candidate["inputs"] = "changed"
        elif trial == "project":
            worker = SimulationWorker(self.scope.company, new_id(), self.binding["worker"])
        result = worker.check(self, item["id"], candidate, artifact)
        # A foreign worker is rejected before lookup. Keep the caller on their own verified request.
        return Result(result.ok, result.message, item["id"])
