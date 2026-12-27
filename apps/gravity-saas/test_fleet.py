"""Atomic scheduling tests. All actors use independent transactions and fresh databases."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from threading import Barrier
import unittest
from unittest.mock import patch

from company.fleet.fixtures import load_demo
from company.fleet.model import Conflict, LEASE_MINUTES
from company.fleet.products import presets
from company.fleet.scheduler import Fleet
from company.store import new_id
import test_company


def machine(**overrides):
    return dict(dict(id=new_id(), revision="0", name="Unknown device", kind="Other",
                     os="Custom OS", pools="Audio, Render", tools="Mixer, Encoder",
                     folders="Masters", capabilities="Encode", slots="3", spare="0",
                     online="yes", ram="16", disk="48"), **overrides)


def work(**overrides):
    return dict(dict(id=new_id(), name="Mix session", ram="6", disk="20"), **overrides)


def race(*actions):
    start = Barrier(len(actions), timeout=10)

    def run(action):
        start.wait()
        return action()

    with ThreadPoolExecutor(max_workers=len(actions)) as pool:
        return list(pool.map(run, actions))


class Arbitration:
    def setUp(self):
        self.workspace = self.flow()
        self.addCleanup(self.workspace.doCleanups)
        self.workspace.setUp()
        self.db = self.workspace.db
        self.company = self.workspace.alder
        self.clock = patch("company.fleet.scheduler.now", return_value=1_800_000_000)
        self.now = self.clock.start()
        self.addCleanup(self.clock.stop)

    @contextmanager
    def fleet(self, company=None):
        with self.db.transaction() as query:
            yield Fleet(query, company or self.company, local=self.db.local)

    def submit(self, data):
        with self.fleet() as fleet:
            fleet.submit(data)
            return fleet.reconcile()

    def state(self, company=None):
        with self.fleet(company) as fleet:
            return fleet.overview()

    def recover(self):
        with self.fleet() as fleet:
            return fleet.reconcile()

    def test_concurrent_retries_and_two_pools_share_one_budget(self):
        with self.fleet() as fleet:
            fleet.save(machine(slots="4", ram="12", disk="100"))
        first = work(pool="Audio")
        self.assertCountEqual(race(lambda: self.submit(first), lambda: self.submit(first)),
                              [(0, 1), (0, 0)])
        self.assertCountEqual(race(lambda: self.submit(work(pool="Render")),
                                   lambda: self.submit(work(pool="Audio"))), [(0, 1), (0, 0)])
        state = self.state()
        self.assertEqual(len({job["slot"] for job in state["active"]}), 2)
        self.assertEqual(state["machines"][0]["remaining"], {"ram": 0, "disk": 60})
        self.assertIn("RAM limit", state["waiting"][0]["reasons"][0][1])
        self.assertRaises(Conflict, self.submit, dict(first, name="Changed work"))
        token = next(j["token"] for j in state["active"] if j["id"] == first["id"])

        def finish():
            with self.fleet() as fleet:
                fleet.claim_action("finish", {"token": token})
                return fleet.reconcile()

        self.assertCountEqual(race(finish, finish), [(0, 1), (0, 0)])
        self.assertEqual(self.submit(first), (0, 0))
        self.assertEqual(len(self.state()["history"]), 1)
        self.assertFalse(self.state()["waiting"])

    def test_one_recorder_even_during_race_and_while_its_slot_is_draining(self):
        device = machine(camera="yes", ram="64", disk="100")
        with self.fleet() as fleet:
            fleet.save(device)

        def record():
            return self.submit(work(camera="yes"))

        self.assertCountEqual(race(record, record), [(0, 1), (0, 0)])
        recording, = self.state()["active"]
        with self.fleet() as fleet:
            fleet.switch(dict(id=device["id"], revision="1", field="slot", slot="1"))
            self.assertEqual(fleet.reconcile(), (0, 0))
        self.assertEqual(self.state()["ready"], 2)
        self.assertEqual(self.state()["waiting"][0]["reasons"][0][1], "Camera in use")
        self.assertEqual(self.submit(work()), (0, 1))
        with self.fleet() as fleet:
            fleet.claim_action("finish", recording)
            self.assertEqual(fleet.reconcile(), (0, 1))
        self.assertEqual([j["slot"] for j in self.state()["active"] if j["camera"]], [3])

    def test_expiry_recovers_once_and_old_token_cannot_clear_replacement(self):
        with self.fleet() as fleet:
            fleet.save(machine(slots="1"))
        self.assertCountEqual(race(lambda: self.submit(work()), lambda: self.submit(work())),
                              [(0, 1), (0, 0)])
        original, = self.state()["active"]
        renewal = dict(token=original["token"], expires=str(original["expires"]))
        with self.fleet() as fleet:
            for _ in range(2):
                fleet.claim_action("extend", renewal)
        due = original["expires"] + LEASE_MINUTES * 60
        self.assertEqual(self.state()["active"][0]["expires"], due)
        self.now.return_value = due
        self.assertEqual(self.state()["due"], 1)
        with self.fleet() as fleet:
            fleet.claim_action("extend", dict(renewal, expires=str(due)))
            fleet.claim_action("finish", renewal)
        self.assertCountEqual(race(self.recover, self.recover), [(1, 1), (0, 0)])
        current, = self.state()["active"]
        self.assertEqual(current["id"], original["id"])
        self.assertNotEqual(current["token"], original["token"])
        with self.fleet() as fleet:
            for action in ("extend", "finish", "expire"):
                fleet.claim_action(action, renewal)
            self.assertEqual(fleet.reconcile(), (0, 0))
        self.assertEqual(self.state()["active"], [current])
        self.assertEqual([h["outcome"] for h in self.state()["history"]], ["expired"])
        self.assertEqual(len(self.state()["waiting"]), 1)

    def test_fault_after_expiry_and_placement_rolls_back_then_retries(self):
        with self.fleet() as fleet:
            fleet.save(machine())
        self.submit(work())
        old, = self.state()["active"]
        self.now.return_value = old["expires"]
        with self.assertRaisesRegex(RuntimeError, "connection lost"):
            with self.fleet() as fleet:
                self.assertEqual(fleet.reconcile(), (1, 1))
                raise RuntimeError("connection lost")
        self.assertEqual(self.state()["active"][0]["token"], old["token"])
        self.assertFalse(self.state()["history"])
        self.assertEqual(self.recover(), (1, 1))

    def test_draining_disconnect_and_pressure_preserve_live_claims(self):
        with self.fleet() as fleet:
            load_demo(fleet)
            fleet.reconcile()
        desktop_job, = self.state()["active"]
        self.assertEqual(desktop_job["on"], "Studio desktop")
        self.assertEqual(desktop_job["placement"], "Most free RAM")

        def toggle(name, field):
            m = next(m for m in self.state()["machines"] if m["name"] == name)
            data = dict(id=m["id"], revision=str(m["revision"]), field=field, slot="1")
            with self.fleet() as fleet:
                fleet.switch(data)
                fleet.reconcile()
            with self.assertRaises(Conflict), self.fleet() as fleet:
                fleet.switch(data)

        toggle("Studio desktop", "slot")
        self.submit(work())
        self.assertEqual(self.state()["active"][1]["on"], "Travel laptop")
        toggle("Travel laptop", "online")
        toggle("Modular PC", "low_memory")
        self.assertEqual(self.submit(work()), (0, 0))
        state = self.state()
        self.assertEqual(state["ready"], 0)
        self.assertEqual(state["active"][0], desktop_job)
        self.assertEqual([reason for _, reason in state["waiting"][0]["reasons"]],
                         ["Reserved for a person", "Low memory", "All slots off", "Disconnected"])
        toggle("Modular PC", "low_memory")
        self.assertEqual(self.state()["active"][2]["on"], "Modular PC")
        self.assertEqual(self.state()["active"][2]["placement"], "Only eligible machine")
        self.assertFalse(self.state()["waiting"])

    def test_match_all_requirements_and_count_disk_on_disabled_slot(self):
        device = machine(disk="30", ram="64")
        with self.fleet() as fleet:
            fleet.save(device)
        for fields, reason in (
            (dict(camera="yes"), "Camera"), (dict(folder="Old"), "Folder"),
            (dict(pool="Missing"), "Outside pool"), (dict(tools="Missing"), "Missing tool"),
            (dict(capabilities="GPU"), "Missing capability"), (dict(os="Missing"), "Needs"),
            (dict(ram="65"), "RAM"),
        ):
            with self.subTest(fields=fields):
                request = work(**fields)
                self.submit(request)
                self.assertIn(reason, self.state()["waiting"][0]["reasons"][0][1])
                with self.fleet() as fleet:
                    fleet.cancel(request["id"])
        request = work(pool="audio", folder="Masters", tools="mixer,Encoder", capabilities="encode")
        self.assertEqual(self.submit(request), (0, 1))
        with self.fleet() as fleet:
            fleet.switch(dict(id=device["id"], revision="1", field="slot", slot="1"))
        self.assertEqual(self.submit(work()), (0, 0))
        self.assertIn("10 GB disk free", self.state()["waiting"][0]["reasons"][0][1])
        self.submit(work(disk="10"))
        second = self.state()["active"][1]
        self.assertEqual(second["slot"], 2)
        with self.assertRaises(Conflict), self.fleet() as fleet:
            fleet.save(dict(device, revision="2", slots="1"))
        with self.assertRaises(Conflict), self.fleet() as fleet:
            fleet.cancel(second["id"])
        with self.fleet() as fleet:
            fleet.save(dict(device, revision="2", ram="2", disk="5"))
        self.assertEqual(self.state()["ready"], 0)
        self.assertEqual(self.state()["active"][1], second)

    def test_independent_keys_and_no_cross_company_claim_mutations(self):
        request, device = work(), machine()
        other = self.workspace.birch
        with self.fleet() as fleet:
            fleet.save(device)
        self.submit(request)
        claim, = self.state()["active"]
        with self.fleet(other) as fleet:
            self.assertFalse(fleet.machines())
            with self.assertRaises(LookupError):
                fleet.machine(device["id"])
            fleet.save(dict(device, name="Second machine"))
            fleet.submit(request)
            fleet.reconcile()
            with self.assertRaises(LookupError):
                fleet.claim_action("finish", claim)
        self.assertEqual(self.state()["active"], [claim])
        self.assertEqual(self.state(other)["active"][0]["on"], "Second machine")

    def test_company_roles_csrf_validation_and_replayed_forms(self):
        app = self.workspace
        base = "/companies/" + self.company
        path = base + "/fleet"
        owner = app.onboard("owner@alder.example", self.company)
        other = app.onboard("owner@birch.example", app.birch)
        self.assertEqual(app.get(app.app.test_client(), path).status_code, 401)
        self.assertEqual(app.get(other, path).status_code, 404)
        self.assertIn(path.encode(), app.get(owner, base).data)
        for email, role in (("owen@alder.example", "operator"), ("vera@alder.example", "viewer")):
            app.post(owner, base + "/invitations", dict(email=email, role=role))
        operator = app.onboard("owen@alder.example", self.company)
        viewer = app.onboard("vera@alder.example", self.company)
        edit = machine(action="save", name="Unfamiliar <device>")
        self.assertEqual(app.get(operator, path + "?new=machine").status_code, 403)
        self.assertEqual(app.get(viewer, path + "?new=work").status_code, 403)
        self.assertEqual(app.post(other, path, edit).status_code, 404)
        self.assertEqual(app.post(operator, path, edit).status_code, 403)
        self.assertEqual(app.post(owner, path, edit, origin="https://foreign.example").status_code, 403)
        self.assertEqual(app.post(owner, path, dict(edit, csrf="wrong")).status_code, 403)
        self.assertEqual(app.post(owner, path, dict(action="save")).status_code, 400)
        for invalid in (dict(slots="0"), dict(spare="4"), dict(ram="-1"), dict(camera="maybe"),
                        dict(pools="Film,FILM"), dict(name="  "), dict(os="")):
            self.assertEqual(app.post(owner, path, dict(edit, **invalid)).status_code, 400)
        self.assertFalse(self.state()["machines"])
        self.assertEqual(app.post(owner, path, edit).status_code, 303)
        self.assertEqual(app.post(owner, path, dict(edit, id=new_id())).status_code, 409)
        task = work(action="submit")
        self.assertEqual(app.post(viewer, path, task).status_code, 403)
        self.assertEqual(app.post(operator, path, dict(task, disk="bad")).status_code, 400)
        for _ in range(2):
            self.assertEqual(app.post(operator, path, task).status_code, 303)
        claim, = self.state()["active"]
        self.assertFalse(self.state()["waiting"])
        page = app.get(viewer, path)
        self.assertIn(b"Unfamiliar &lt;device&gt;", page.data)
        self.assertIn(b"Mix session", page.data)
        self.assertNotIn(claim["token"].encode(), page.data)
        self.assertIn("default-src 'none'", page.headers["Content-Security-Policy"])
        for action in ("extend", "finish", "expire", "switch", "check", "demo", "cancel"):
            self.assertEqual(app.post(viewer, path, dict(action=action, token=claim["token"])).status_code, 403)
        forced = dict(action="expire", token=claim["token"])
        self.assertEqual(app.post(owner, path, forced).status_code, 303 if self.db.local else 403)
        self.assertEqual(app.post(owner, path, {"action": "demo"}).status_code, 409 if self.db.local else 403)
        self.assertEqual(app.post(operator, path, dict(forced, action="finish")).status_code, 303)
        self.assertEqual(len(self.state()["active"]), int(self.db.local))
        self.assertFalse(self.state(app.birch)["machines"])


class SQLiteFleet(Arbitration, unittest.TestCase):
    flow = test_company.CompanyFlow

    def test_product_presets_are_scoped_use_overrides_and_omit_private_paths(self):
        with self.db.transaction() as query:
            query("""CREATE TABLE IF NOT EXISTS product_settings (
                     company TEXT, id TEXT, revision INTEGER, settings TEXT, PRIMARY KEY(company,id))""")
            data = {
                "name": "Short film", "machines": [{"id": 6, "name": "Booth"}],
                "pools": [{"id": 1, "name": "Shared", "slots": 2}, {"id": 2, "name": "Sound", "slots": 4}],
                "aliases": [{"id": 1, "name": "Takes"}, {"id": 3, "name": "Library"}],
                "bindings": [{"machine": 6, "alias": 1, "path": "/private/path"}],
                "environments": [{"machine": 6, "pool": 1, "overridePool": 2}],
            }
            query("INSERT INTO product_settings VALUES (?,?,?,?)", (self.company, new_id(), 1, json.dumps(data)))
            self.assertFalse(presets(query, self.workspace.birch, local=True))
            draft, = presets(query, self.company, local=True)
            self.assertEqual(draft["pools"], ["Sound"])
            self.assertEqual(draft["slots"], 4)
            self.assertEqual(draft["folders"], ["Takes"])
            self.assertNotIn("/private/path", json.dumps(draft))
        owner = self.workspace.onboard("owner@alder.example", self.company)
        path = f"/companies/{self.company}/fleet?new=machine&source={draft['source']}"
        page = self.workspace.get(owner, path)
        self.assertIn(b'value="Sound"', page.data)
        self.assertIn(b'value="Takes"', page.data)
        self.assertNotIn(b"/private/path", page.data)
        self.assertFalse(self.state()["machines"])


@unittest.skipUnless(os.environ.get("TEST_GE_POSTGRES"), "disposable PostgreSQL URL not supplied")
class PostgreSQLFleet(Arbitration, unittest.TestCase):
    flow = test_company.PostgreSQLFlow
