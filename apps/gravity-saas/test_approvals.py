"""Policy invariants on disposable company data, with or without product setup installed."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from approval_demo import ACCOUNTS, demo, seed, settings
from company.approvals.bindings import Scope, catalog
from company.approvals.policy import ARTIFACTS, Gate, SimulationWorker, audit
from company.store import Database, create_company, new_id, now

ORIGIN = "http://127.0.0.1:18767"
OWNER, REQUESTER, REVIEWER, VIEWER = (ACCOUNTS[f"{name}@alder.example"]
                                       for name in ("owner", "owen", "iris", "vera"))


class Approvals(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / "isolated.sqlite"
        self.app = demo(path, 18767)
        self.app.testing = True
        self.db = Database(path, local=True)
        with self.db.transaction() as query:
            self.company = query("SELECT id FROM companies").fetchone()["id"]
            self.project, self.other = [row["id"] for row in query("SELECT id FROM product_settings ORDER BY id")]
        self.build = Scope(self.company, self.project, 1, "build")
        self.release = Scope(self.company, self.project, 2, "release")

    def submit(self, scope, actor, command, **fields):
        with self.db.transaction() as query:
            gate = Gate(query, self.db, scope)
            return gate.submit(actor, {"command": command, **fields})

    def config(self, scope, actor=OWNER, **changes):
        with self.db.transaction() as query:
            gate = Gate(query, self.db, scope)
            return gate.submit(actor, {
                "command": "save", "version": str(gate.version), "setup": gate.binding["setup"],
                "role": "both", "stages": "operator-owner" if scope.action == "release" else "none",
                "account": "new", "worker": "bound", "minutes": "5", **changes,
            })

    def preview(self, scope, actor=REQUESTER, nonce=None, denied=None):
        with self.db.transaction() as query:
            gate = Gate(query, self.db, scope)
            result = gate.submit(actor, {
                "command": "preview", "version": str(gate.version), "setup": gate.binding["setup"],
                "artifact": "candidate", "inputs": "standard", "nonce": nonce or new_id(),
            })
            if denied:
                self.assertFalse(result.ok)
                self.assertIn(denied, result.message)
                return
            self.assertTrue(result.ok, result)
            return dict(receipt=result.receipt, fingerprint=gate.current["fingerprint"])

    def check(self, scope, item, trial="exact", actor=REQUESTER):
        return self.submit(scope, actor, "check", trial=trial, **item)

    def approve(self, item, actor, position):
        return self.submit(self.release, actor, "approve", position=str(position), **item)

    def reviewed(self):
        item = self.preview(self.release)
        self.assertTrue(self.approve(item, REVIEWER, 0).ok)
        self.assertTrue(self.approve(item, OWNER, 1).ok)
        return item

    def test_independent_stages_refusal_and_fresh_request(self):
        self.assertFalse(self.config(self.release, stages="owner").ok)
        item = self.preview(self.release)
        self.assertIn("still required", self.check(self.release, item).message)
        self.assertIn("own work", self.approve(item, REQUESTER, 0).message)
        self.assertFalse(self.approve(item, OWNER, 1).ok)
        self.assertFalse(self.approve(item, OWNER, 0).ok)
        self.assertFalse(self.approve({**item, "fingerprint": "0"*64}, REVIEWER, 0).ok)
        self.assertTrue(self.approve(item, REVIEWER, 0).ok)
        self.assertFalse(self.approve(item, REVIEWER, 0).ok)
        self.assertFalse(self.approve(item, REVIEWER, 1).ok)
        self.assertTrue(self.submit(self.release, OWNER, "decline", position="1", **item).ok)
        self.assertIn("declined", self.check(self.release, item).message)
        self.assertTrue(self.check(self.release, self.reviewed()).ok)

    def test_worker_rechecks_bytes_envelope_expiry_and_machine(self):
        item = self.reviewed()
        with self.db.transaction() as query:
            gate = Gate(query, self.db, self.release)
            payload = gate.lookup(item["receipt"])["payload"]
            worker = SimulationWorker(self.company, self.project, 2)
            self.assertEqual(payload["target"], 2)  # GE-126 destination override
            def check(w=worker, content=ARTIFACTS["candidate"], **changes):
                return w.check(gate, item["receipt"], {**payload, **changes}, content)
            for other in (replace(worker, company=new_id()), replace(worker, project=new_id()),
                          replace(worker, machine=1)):
                self.assertIn("outside", check(other).message)
            self.assertIn("File changed", check(content=b"changed").message)
            self.assertIn("Destination", check(target=1).message)
            self.assertIn("Settings changed", check(inputs="diagnostic").message)
            for change in (dict(account=new_id()), dict(expires=now()+9999), dict(scope=list(self.build.key())),
                           dict(steps=[]), dict(worker=1), dict(pool=2), dict(policy=2), dict(extra="unexpected")):
                self.assertFalse(check(**change).ok)
            with patch("company.approvals.policy.now", return_value=payload["expires"]):
                self.assertIn("expired", check().message)
        self.assertTrue(self.check(self.release, self.reviewed()).ok)

    def test_access_is_current_and_signatures_are_bound(self):
        item = self.reviewed()
        def role(subject, value):
            with self.db.transaction() as query:
                query("UPDATE members SET role=? WHERE company=? AND subject=?", (value, self.company, subject))
        role(REVIEWER, "viewer")
        self.assertIn("no longer valid", self.check(self.release, item).message)
        role(REVIEWER, "operator")
        role(REQUESTER, "viewer")
        self.assertIn("no longer has access", self.check(self.release, item, actor=OWNER).message)
        role(REQUESTER, "operator")
        with self.db.transaction() as query:
            query("UPDATE approval_steps SET fingerprint=? WHERE receipt=?", ("0"*64, item["receipt"]))
        self.assertIn("no longer valid", self.check(self.release, item).message)
        item = self.reviewed()
        self.assertTrue(self.submit(self.release, REVIEWER, "revoke", **item).ok)
        self.assertIn("revoked", self.check(self.release, item).message)

    def test_scope_pause_account_revocation_and_policy_changes_do_not_revive_receipts(self):
        item = self.preview(self.build)
        self.assertFalse(self.submit(self.build, REQUESTER, "pause", version="1").ok)
        self.assertTrue(self.submit(self.build, OWNER, "pause", version="1").ok)
        self.assertIn("paused", self.check(self.build, item).message)
        self.assertTrue(self.check(self.release, self.reviewed()).ok)
        self.assertFalse(self.submit(self.build, OWNER, "resume", version="1").ok)
        self.assertTrue(self.submit(self.build, OWNER, "resume", version="2").ok)
        self.assertIn("changed", self.check(self.build, item).message)
        item = self.preview(self.build)
        self.assertTrue(self.config(self.build, account="none").ok)
        self.assertIn("No account", self.check(self.build, item).message)
        self.assertFalse(self.config(self.build, account="keep").ok)
        self.assertTrue(self.config(self.build, worker="off").ok)
        self.preview(self.build, denied="Worker permission")
        self.assertTrue(self.config(self.build, role="owner").ok)
        self.preview(self.build, denied="Your role")
        self.assertFalse(self.check(self.build, item).ok)
        self.assertTrue(self.check(self.build, self.preview(self.build, actor=OWNER), actor=OWNER).ok)
        self.assertTrue(self.submit(self.build, OWNER, "reset", version="6").ok)
        self.preview(self.build, denied="Denied by default")

    def test_setup_revision_target_and_missing_bindings_fail_closed(self):
        archive = replace(self.build, environment=2)
        self.assertIn("two independent", self.config(archive, stages="none").message)
        item = self.reviewed()
        data = settings("Northstar")
        with self.db.transaction() as query:
            query("UPDATE product_settings SET revision=2 WHERE id=?", (self.project,))
        self.assertIn("setup changed", self.check(self.release, item).message)
        self.assertFalse(self.config(self.release, account="keep").ok)
        self.assertTrue(self.config(self.release).ok)
        item = self.reviewed()
        data["environments"][1]["overrideDestination"] = None
        with self.db.transaction() as query:
            query("UPDATE product_settings SET settings=? WHERE id=?", (json.dumps(data), self.project))
        self.assertFalse(self.check(self.release, item).ok)
        data["bindings"] = []
        with self.db.transaction() as query:
            query("UPDATE product_settings SET settings=? WHERE id=?", (json.dumps(data), self.project))
            self.assertEqual(catalog(query, self.db, self.company, self.project), [])
        self.assertFalse(self.check(self.release, item).ok)

    def test_project_company_environment_and_action_cannot_cross(self):
        item = self.preview(self.build)
        foreign = create_company(self.db, "Birch", "owner@birch.example")
        with self.db.transaction() as query:
            seed(query, foreign, self.project, "Same project ID")
            query("INSERT INTO members VALUES (?,?,?,?)", (foreign, OWNER, "owner@birch.example", "owner"))
        for scope in (replace(self.build, project=self.other), replace(self.build, company=foreign),
                      replace(self.build, environment=2), replace(self.build, action="release")):
            self.preview(scope, actor=OWNER, denied="Denied by default")
            self.assertIn("not found", self.check(scope, item, actor=OWNER).message)
        self.assertTrue(self.check(self.build, item).ok)
        with self.db.transaction() as query:
            self.assertNotIn(item["receipt"], json.dumps(audit(query, foreign)))

    def test_duplicate_concurrent_consumption_and_rollback(self):
        nonce = new_id()
        item = self.preview(self.build, nonce=nonce)
        self.preview(self.build, nonce=nonce, denied="Duplicate")
        with self.assertRaisesRegex(RuntimeError, "simulated failure"):
            with self.db.transaction() as query:
                gate = Gate(query, self.db, self.build)
                self.assertTrue(gate.submit(REQUESTER, dict(command="check", trial="exact", **item)).ok)
                raise RuntimeError("simulated failure")
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.check(self.build, item), range(4)))
        self.assertEqual(sum(r.ok for r in results), 1)
        self.assertEqual(sum("Replay blocked" in r.message for r in results), 3)
        with self.db.transaction() as query:
            events = audit(query, self.company)
        self.assertEqual(sum(e["event"] == "worker" and e["ok"] for e in events), 1)

    def login(self, name):
        client = self.app.test_client()
        client.get("/", base_url=ORIGIN)
        self.post(client, "/sign-in", email=f"{name}@alder.example")
        self.assertEqual(self.post(client, "/verify", code="024680").status_code, 303)
        client.get("/", base_url=ORIGIN)
        return client

    def post(self, client, path, **fields):
        with client.session_transaction(base_url=ORIGIN) as session:
            csrf = session["csrf"]
        return client.post(path, data={"csrf": csrf, **fields}, headers={"Origin": ORIGIN}, base_url=ORIGIN)

    def test_signed_in_routes_origin_and_safe_export(self):
        owner, operator, viewer = (self.login(name) for name in ("owner", "owen", "vera"))
        root = f"/companies/{self.company}/approvals"
        path = f"{root}/{self.project}/1/build"
        self.assertEqual(self.app.test_client().get(path, base_url=ORIGIN).status_code, 401)
        self.assertEqual(owner.post(path, base_url=ORIGIN).status_code, 403)
        self.assertEqual(self.post(owner, path, csrf="bad").status_code, 403)
        self.assertEqual(operator.get(path+"?edit=1", base_url=ORIGIN).status_code, 403)
        self.assertEqual(viewer.get(root+"/export", base_url=ORIGIN).status_code, 403)
        self.assertNotIn("Edit rules", viewer.get(path, base_url=ORIGIN).text)
        self.assertEqual(self.post(viewer, path, command="reset", version="1").status_code, 409)
        self.assertEqual(self.post(operator, path, command="pause", version="1").status_code, 409)
        foreign = create_company(self.db, "Birch", "owner@birch.example")
        self.assertEqual(owner.get(f"/companies/{foreign}/approvals/export", base_url=ORIGIN).status_code, 404)
        body = owner.get(path+"?edit=1", base_url=ORIGIN).text
        setup = re.search('name="setup" value="([^"]+)"', body)[1]
        fields = dict(command="save", role="both", worker="bound", account="keep",
                      stages="none", minutes="5", setup=setup, version="1")
        marker = "untrusted-test-value-000000123"
        for bad in ({"account": marker}, {"token": marker}, {"role": [marker, "owner"]}, {"command": marker}):
            response = self.post(owner, path, **{**fields, **bad})
            self.assertEqual(response.status_code, 409)
            self.assertNotIn(marker, response.text)
        self.assertEqual(self.post(owner, path, **fields).status_code, 303)
        item = self.preview(self.build)
        for trial in ("target", "artifact", "inputs"):
            result = self.post(operator, path, command="check", trial=trial, **item)
            self.assertEqual(result.status_code, 409)
            self.assertIn("changed", result.text)
            self.assertIn("<h1>Build check blocked</h1>", result.text)
        crossed = self.post(operator, path, command="check", trial="project", **item)
        self.assertEqual(crossed.status_code, 409)
        self.assertIn("outside the approved project", crossed.text)
        self.assertIn(item["receipt"], crossed.text)
        self.assertIn("Run build check", crossed.text)
        self.assertEqual(self.post(operator, path, command="check", trial="exact", **item).status_code, 303)
        self.assertIn("Replay blocked", self.post(operator, path, command="check", trial="exact", **item).text)
        export = owner.get(root+"/export", base_url=ORIGIN)
        self.assertEqual(export.headers["Cache-Control"], "private, no-store")
        self.assertIn("attachment", export.headers["Content-Disposition"])
        self.assertTrue(export.json["simulation"])
        self.assertIn(item["fingerprint"], export.text)
        with self.db.transaction() as query:
            gate = Gate(query, self.db, self.build)
            account = gate.rule["account"]
        for private in (marker, account, OWNER, REQUESTER, self.project, self.company, "@", "/fictional/", "csrf"):
            self.assertNotIn(private, export.text)
        self.assertEqual(len({e["sequence"] for e in export.json["events"]}), len(export.json["events"]))
        events = export.json["events"]
        self.assertEqual(sum("Destination changed" in row["reason"] for row in events), 2)
        log = owner.get(root+"?audit=1", base_url=ORIGIN).text
        self.assertEqual(log.count("Destination changed"), 1)
        self.assertNotIn(account, log)
        self.assertNotIn(marker, log)

    def test_missing_setup_and_corrupt_receipt_do_not_expose_values(self):
        owner = self.login("owner")
        root = f"/companies/{self.company}/approvals"
        item = self.preview(self.build)
        marker = "untrusted-corrupt-data"
        with self.db.transaction() as query:
            query("UPDATE approval_requests SET payload=? WHERE id=?", (marker, item["receipt"]))
        denied = self.check(self.build, item)
        self.assertIn("data changed", denied.message)
        body = owner.get(f"{root}/{self.project}/1/build", base_url=ORIGIN).text
        self.assertIn("data changed", body)
        self.assertNotIn(marker, body)
        with self.db.transaction() as query:
            query("DROP TABLE product_settings")
        self.assertIn("Product setup required", owner.get(root, base_url=ORIGIN).text)
        self.assertFalse(self.check(self.build, item).ok)
        self.assertNotIn(marker, owner.get(root+"/export", base_url=ORIGIN).text)

    def test_product_setup_route_when_installed(self):
        if "write_product" not in self.app.view_functions:
            self.skipTest("Product setup is pending in GE-126")
        client = self.login("owner")
        root = f"/companies/{self.company}"
        data = settings("New setup")
        saved = self.post(client, root+"/products/data", action="save", settings=json.dumps(data))
        self.assertEqual(saved.status_code, 200)
        scope = replace(self.build, project=saved.json["id"])
        self.preview(scope, denied="Denied by default")
        self.assertTrue(self.config(scope).ok)
        item = self.preview(scope)
        data["environments"][0]["destination"] = 2
        changed = self.post(client, root+"/products/data", action="save", settings=json.dumps(data),
                            id=scope.project, revision="1")
        self.assertEqual(changed.status_code, 200)
        self.assertIn("setup changed", self.check(scope, item).message)
