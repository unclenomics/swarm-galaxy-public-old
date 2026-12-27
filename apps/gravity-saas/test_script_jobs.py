"""Migration, permissions, concurrent retries and handback on the real company routes."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from io import BytesIO
import json
from threading import Barrier
import unittest

from company.work.model import Refused
from script_jobs.importer import sanitize
from script_jobs.model import empty, ingest
import test_company


def sample(sequence=1):
    states = ["filmed", "failed", "queued", "filming", "pending", "pending", "pending"]
    if sequence > 1:
        states[2:4] = ["filmed", "checked"]
    scenarios = ["dusk_approach", "signal_lantern", "through_the_pass", "harbour_turn",
                 "first_light", "home_port", "first_light"]
    rows = []
    for i, (state, name) in enumerate(zip(states, scenarios)):
        row = dict(id=f"fs-bay-{i+1:02}", who="W-1" if i < 4 else "W-2", scenario=name, target="bpd",
                   sha="419ad87e"*5, before="924bc61a"*5, sound=False, status=state,
                   attempts=int(i < 4), note="private note", thread="private thread")
        if i < 4:
            row.update(job_id=f"camera-{i+1:02}", batch_id="bay-08", lane="unity")
        if state in ("filmed", "checked"):
            row["clip"] = f"X:/private/take-{i+1}.mp4"
        rows.append(row)
    rows[0].update(batch_clip="X:/private/reel.mp4", start_s=3.25)
    manifest = dict(batch_id="bay-08", clip=rows[0]["batch_clip"], sha256="a"*64,
                    entries=[dict(**rows[0], clip_s=8.5)], failed=rows[1:3])
    return sanitize({"entries": rows}, [manifest], sequence)


class ScriptJobs(unittest.TestCase):
    def setUp(self):
        f = self.f = test_company.CompanyFlow()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.owner = f.onboard("owner@alder.example", f.alder)
        root = f"/companies/{f.alder}/work"
        work = f.post(self.owner, root, {"name": "Harbour"}).location
        f.post(self.owner, work, {"action": "create", "title": "Light the way", "revision": 0})
        self.base = work.replace("/work/", "/script-jobs/")
        self.url = self.base + "/data"

    def read(self):
        return self.f.get(self.owner, self.url).json

    def post(self, cmd, client=None, origin=None):
        upload = BytesIO(json.dumps(cmd).encode()), "command.json"
        return self.f.post(client or self.owner, self.url, {"command": upload}, origin=origin)

    def command(self, action, expected=200, **kwargs):
        reply = self.post(dict(action=action, revision=self.read()["revision"], **kwargs))
        self.assertEqual(reply.status_code, expected, reply.data[:300])
        return reply.json

    def test_company_import_above_one_multipart_buffer_and_strict_upper_bound(self):
        copy = sample()
        copy["entries"].extend(dict(copy["entries"][-1], id=f"extra-{i}") for i in range(600))
        self.assertGreater(len(json.dumps(copy)), 100_000)
        self.assertEqual(self.command("import", snapshot=copy)["receipt"]["total"], 607)
        self.assertEqual(self.command("import", snapshot=copy)["revision"], 1)
        self.assertEqual(self.post(dict(action="import", revision=1, padding="a"*262144)).status_code, 413)
        self.assertEqual(self.read()["revision"], 1)

    def test_full_replay_reservations_and_private_references(self):
        copy = sample()
        self.assertNotIn("private", json.dumps(copy))
        first = self.command("import", snapshot=copy)
        self.assertEqual(first["receipt"]["ids"], [r["id"] for r in copy["entries"]])
        self.assertEqual([x["job"] for x in first["receipt"]["reservations"]], ["camera-03", "camera-04"])
        self.assertEqual(first["receipt"]["clips"], [copy["entries"][0]["clip"]])
        self.assertEqual(first["receipt"]["reels"], [copy["manifests"][0]["clip"]])
        self.assertEqual(first["receipt"]["earlierFailures"], 2)
        self.assertEqual(first["duplicates"], {"fs-bay-07": "fs-bay-05"})
        self.assertIn("?ticket=W-1#selection", first["tickets"]["W-1"]["url"])
        self.assertEqual(first["shots"]["fs-bay-03"]["state"], "Reserved")
        self.command("handoff", 409, to="Script Jobs")
        self.command("batch", 409, ids=["fs-bay-05"])
        self.command("rights", 400, id="fs-bay-02", rights="No")
        self.command("rights", id="fs-bay-01", rights="Studio clearance")
        self.command("rights", id="fs-bay-01", rights="")
        before = self.command("edit", id="fs-bay-02", title="Signal", script="Hold the beam",
                              camera="Medium", seconds=7, sound="Horn", voice="Land ahead", references="Lamp 02")
        after = self.command("import", snapshot=copy)
        self.assertEqual(before["revision"], after["revision"])
        self.assertEqual(before["shots"], after["shots"])
        self.command("move", id="fs-bay-02", offset=-1)
        done = self.command("import", snapshot=sample(2))
        self.assertEqual(done["order"][0], "fs-bay-02")
        self.assertEqual(done["shots"]["fs-bay-02"]["edit"]["script"], "Hold the beam")
        self.assertFalse(done["receipt"]["reservations"])
        self.command("import", 409, snapshot=copy)

    def test_conflicting_id_pin_and_manifest_roll_back_entire_snapshot(self):
        self.command("import", snapshot=sample())
        before = self.read()
        for invalid in ("version", "missing", "repeated", "pin", "segment", "batch", "path", "state"):
            bad = sample(2)
            if invalid == "version":
                bad["version"] = True
            if invalid == "missing":
                bad["entries"].pop()
            if invalid == "repeated":
                bad["entries"].append(bad["entries"][0])
            if invalid == "pin":
                bad["entries"][4]["before"] = "9"*40
            if invalid == "segment":
                bad["manifests"][0]["entries"][0]["start_s"] = 90
            if invalid == "batch":
                bad["manifests"][0]["batch_id"] = "unrelated"
            if invalid == "path":
                bad["entries"][0]["clip"] = "other"
            if invalid == "state":
                bad["entries"][0]["status"] = "unknown"
            reply = self.post(dict(action="import", revision=1, snapshot=bad))
            self.assertIn(reply.status_code, (400, 409), invalid)
            self.assertEqual(before, self.read())

    def test_concurrent_retry_once_and_return_to_original_writer(self):
        self.command("import", snapshot=sample(2))
        gate = self.command("handoff", to="Script Jobs")
        self.command("batch", 409, ids=["fs-bay-06", "fs-bay-07"])
        self.assertEqual(self.read(), {**gate, "message": ""})
        key = "fs-bay-02"
        pin = gate["shots"][key]["input"]
        cmd = dict(revision=gate["revision"], action="retry", ids=[key],
                   request=dict(scenario=pin["scenario"], revision=pin["sha"], baseRevision=pin["before"]))
        self.assertEqual(self.post({**cmd, "request": {}}).status_code, 400)
        other = self.f.login("owner@alder.example")
        self.f.get(other, self.base)  # Establish this session’s CSRF token.
        barrier = Barrier(2)

        def retry(client):
            barrier.wait(timeout=5)
            return self.post(cmd, client).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(retry, (self.owner, other))), [200, 409])
        self.command("handoff", 409, to="Film script")
        self.command("import", 409, snapshot=sample(3))
        take, = self.read()["shots"][key]["takes"]
        self.command("finish", id=key, take=take["id"])
        self.command("finish", 409, id=key, take=take["id"])
        self.command("rights", 400, id=key, rights="Not a real clip")
        batch = self.command("batch", ids=["fs-bay-05", "fs-bay-06"])
        batches = set()
        for k in ("fs-bay-05", "fs-bay-06"):
            rec, = batch["shots"][k]["takes"]
            batches.add(rec["batch"])
            self.command("finish", id=k, take=rec["id"])
        self.assertEqual(len(batches), 1)
        back = self.command("handoff", to="Film script")
        self.assertEqual(back["writer"], "Film script")
        self.assertEqual(self.command("import", snapshot=sample(2))["revision"], back["revision"])
        self.command("handoff", to="Script Jobs")
        self.assertEqual(self.post({**cmd, "revision": self.read()["revision"]}).status_code, 409)
        self.assertEqual(len(self.read()["shots"][key]["takes"]), 1)

    def test_membership_viewers_cross_project_and_origin(self):
        f = self.f
        f.post(self.owner, f"/companies/{f.alder}/invitations", {"email": "vera@alder.example", "role": "viewer"})
        viewer = f.onboard("vera@alder.example", f.alder)
        self.assertEqual(f.get(viewer, self.url).json["role"], "viewer")
        other = f.onboard("owner@birch.example", f.birch)
        self.assertEqual(f.get(other, self.url).status_code, 404)
        self.assertEqual(f.get(other, self.url.replace(f.alder, f.birch)).status_code, 404)
        self.assertEqual(f.get(f.app.test_client(), self.url).status_code, 401)
        cmd = dict(action="import", snapshot=sample(), revision=0)
        self.assertEqual(self.post(cmd, viewer).status_code, 403)
        self.assertEqual(self.post(cmd, origin="http://swarm.uncle").status_code, 403)
        self.assertEqual(self.read()["revision"], 0)
        self.assertEqual(f.get(self.owner, self.base).status_code, 200)
        self.assertEqual(f.get(self.owner, "/script_jobs/model.py").status_code, 404)

    def test_explicit_project_link_and_draft_duplicate(self):
        copy = sample()
        copy["entries"][4]["who"] = "BP-5"
        original = self.command("import", snapshot=copy)
        self.command("link", 400, id="fs-bay-05", ticket="W-9")
        linked = self.command("link", id="fs-bay-05", ticket="W-1")
        self.assertEqual(linked["shots"]["fs-bay-05"]["input"]["who"], "BP-5")
        self.assertEqual(linked["shots"]["fs-bay-05"]["linked"], "W-1")
        self.assertEqual(original["receipt"], linked["receipt"])
        draft = dict(ticket="W-1", title="North", camera="Wide", script="Turn left", seconds=5,
                     scenario="north_gate", sha="a"*40)
        self.command("create", **draft)
        self.command("create", 409, **draft)
        self.command("create", 400, **{**draft, "ticket": "W-2", "scenario": "east"})

    def test_content_ticket_link_and_paused_batch_hold(self):
        url = self.base.replace("/script-jobs/", "/work/") + "/content"
        preview = dict(action="preview", revision=1, name="Beacon", brief="Light the way.", launch="2027-03-01",
                       channels="Shorts", budget="0", shoots="1", capacity="1", cuts="1", batch="1",
                       **{f"owner{i}": "owner@alder.example" for i in range(6)})
        for cmd in [preview, dict(action="approve", revision=2, plan="P1")]:
            self.assertEqual(self.f.post(self.owner, url, cmd).status_code, 303)
        self.assertIn(b"Open shot in Script Jobs", self.f.get(self.owner, url + "?view=todo").data)
        self.assertIn("shoot=1", self.read()["tickets"]["W-2"]["shoot"]["url"])
        self.command("import", snapshot=sample(2))
        self.command("handoff", to="Script Jobs")
        hold = dict(action="pause", plan="P1", batch="1", revision=3)
        self.assertEqual(self.f.post(self.owner, url, hold).status_code, 303)
        self.command("batch", 409, ids=["fs-bay-05"])
        self.assertTrue(self.read()["tickets"]["W-2"]["holds"])
        self.assertEqual(self.f.post(self.owner, url, dict(hold, action="resume", revision=4)).status_code, 303)
        self.command("batch", ids=["fs-bay-05"])

    def test_deck_delivery_and_screen_preserve_identity_without_host_paths(self):
        deck = dict(id="deck-7", who="SV-13", sha="a"*40, scenario="menu_tour", status="filmed",
                    clip="D:/private/clip.mp4", clip_sha256="3"*64)
        screen = dict(id="web-1", who="GE-13", scenario="", url="https://private.invalid", status="pending")
        doc = dict(id="deck-7", ticket="SV-13", sha=deck["sha"], sha256=deck["clip_sha256"])
        copy = sanitize({"entries": [deck, screen]}, [doc], 1)
        self.assertNotIn("private", json.dumps(copy))
        board = empty()
        ingest(board, copy)
        self.assertTrue(board["source"]["deck-7"]["deck"])
        changed = deepcopy(copy)
        changed["manifests"][0]["sha256"] = "a"*64
        with self.assertRaises(Refused):
            ingest(board, changed)
