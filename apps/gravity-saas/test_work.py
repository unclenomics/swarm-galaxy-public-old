"""Exercise the same authenticated routes used by the company board."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import os
import unittest

import test_company


class WorkBoard(unittest.TestCase):
    company_flow = test_company.CompanyFlow

    def setUp(self):
        self.flow = f = self.company_flow()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.owner = f.onboard("owner@alder.example", f.alder)
        self.root = f"/companies/{f.alder}/work"
        self.path = f.post(self.owner, self.root, {"name": "Field notes"}).location

    def teammate(self, role="operator"):
        email = ("owen" if role == "operator" else "vera") + "@alder.example"
        response = self.flow.post(self.owner, f"/companies/{self.flow.alder}/invitations",
                                  {"email": email, "role": role})
        self.assertEqual(response.status_code, 303)
        return self.flow.onboard(email, self.flow.alder)

    def data(self, filters="", path=None):
        return self.flow.get(self.owner, (path or self.path) + "/tickets" + filters).json

    def run_action(self, action, ticket="", *, client=None, status=303, **fields):
        before = self.data()["revision"]
        response = self.flow.post(client or self.owner, self.path, {
            "revision": before, "action": action, "ticket": ticket, **fields,
        })
        self.assertEqual(response.status_code, status, response.data[:700])
        self.assertEqual(self.data()["revision"], before + int(status == 303))
        return response

    def sprint(self):
        self.run_action("sprint", name="Field trial")
        self.run_action("start_sprint", sprint="1")

    def test_conversation_recovery_gate_return_and_approval(self):
        self.sprint()
        self.run_action("create", title="Clean up the map", priority=1)
        self.run_action("move", "W-1", sprint="1")
        self.run_action("create", title="Print maps", sprint="1", depends=["W-1"])
        self.run_action("claim", "W-2", status=409)
        self.run_action("start", "W-2", status=409)
        self.run_action("start", "W-1")
        thread = self.data()["tickets"][0]["thread"]
        self.run_action("message", "W-1", note="Check the legend.")
        self.run_action("interrupt", "W-1")
        self.run_action("submit", "W-1", status=409)
        self.run_action("resume", "W-1")
        self.run_action("submit", "W-1")
        self.assertEqual(self.data()["tickets"][0]["state"], "failed")
        self.run_action("retry", "W-1", done_when="Readable at 100%.")
        self.run_action("submit", "W-1")
        self.assertEqual(self.data("?view=Held")["tickets"][0]["holds"], ["W-1 needs approval"])
        self.run_action("mode", mode="automatic")
        self.assertEqual(self.data()["tickets"][1]["state"], "open")
        self.run_action("start", "W-2", status=409)
        self.run_action("approve", "W-1", client=self.teammate(), status=403)
        self.run_action("send_back", "W-1", note="Use a darker label.")
        self.run_action("approve", "W-1", status=409)
        self.run_action("retry", "W-1")
        self.run_action("submit", "W-1")
        self.run_action("approve", "W-1")
        a, b = self.data()["tickets"]
        self.assertEqual((thread, 3, "done"), (a["thread"], a["attempt"], a["state"]))
        self.assertIn("Use a darker label.", a["result"])
        self.assertIn("Check the legend.", a["result"])
        self.assertEqual((b["state"], b["owner"]), ("running", "Test worker"))
        self.assertNotEqual(a["thread"], b["thread"])
        link = self.path + "?ticket=W-1&thread=" + thread["threadId"]
        self.assertIn(b"Sent back", self.flow.get(self.owner, link).data)
        self.assertEqual(self.flow.get(self.owner, link.replace("W-1", "W-2")).status_code, 404)
        self.run_action("approve", "W-1", status=409)

    def test_two_sessions_claim_once_and_keep_owner(self):
        other = self.teammate()
        self.sprint()
        self.run_action("create", title="Prepare a route", sprint="1")
        revision = self.data()["revision"]
        barrier = Barrier(2)

        def claim(client):
            barrier.wait(timeout=5)
            return self.flow.post(client, self.path, {"revision": revision, "action": "claim", "ticket": "W-1"})

        with ThreadPoolExecutor(max_workers=2) as workers:
            responses = list(workers.map(claim, [self.owner, other]))
        self.assertEqual(sorted(r.status_code for r in responses), [303, 409])
        winner = 0 if responses[0].status_code == 303 else 1
        snapshot = self.data()
        self.assertEqual(snapshot["revision"], revision + 1)
        email = ["owner", "owen"][winner] + "@alder.example"
        self.assertEqual(snapshot["tickets"][0]["owner"], email)
        self.assertIn(email.encode(), responses[1-winner].data)
        self.run_action("start", "W-1", client=[self.owner, other][1-winner], status=409)
        self.run_action("release", "W-1")
        self.run_action("claim", "W-1", client=other)

    def test_company_project_viewer_and_request_boundaries(self):
        viewer = self.teammate("viewer")
        other = self.flow.onboard("owner@birch.example", self.flow.birch)
        self.run_action("create", title="<script>private()</script>")
        self.run_action("create", title="Viewer attempt", client=viewer, status=403)
        f = self.flow
        self.assertEqual(f.post(viewer, self.root, {"name": "Other"}).status_code, 403)
        self.assertEqual(f.post(self.owner, self.root, {"product": "missing"}).status_code, 400)
        self.assertEqual(f.post(self.owner, self.root, {"name": "Field notes"}).status_code, 409)
        self.assertEqual(f.post(self.owner, self.path, {"action": "create"}, origin="https://other.example").status_code, 403)
        self.assertEqual(f.get(other, self.path + "/tickets").status_code, 404)
        self.assertEqual(f.get(other, self.path.replace(f.alder, f.birch)).status_code, 404)
        self.assertEqual(f.get(f.app.test_client(), self.path).status_code, 401)
        page = f.get(viewer, self.path)
        self.assertNotIn(b"<script>private", page.data)
        self.assertNotIn(b"New ticket", page.data)
        self.assertIn(b"&lt;script&gt;private", page.data)
        self.assertNotIn("script-src", page.headers["Content-Security-Policy"])
        other_path = f.post(self.owner, self.root, {"name": "Different project"}).location
        self.assertEqual(self.data(path=other_path)["tickets"], [])
        self.assertEqual(f.post(self.owner, other_path, {
            "revision": 0, "action": "create", "title": "Bad ref", "depends": "W-1",
        }).status_code, 400)

    def test_order_dependencies_and_filters_share_one_queue(self):
        self.sprint()
        self.run_action("create", title="First proof", priority=1, sprint="1", gate="off", done_when="Pass")
        self.run_action("create", title="Printing", kind="Epic", depends=["W-1"])
        self.run_action("create", title="Missing image", kind="Bug", epic="W-2", priority=2, sprint="1")
        self.run_action("create", title="Colour pass", priority=3, sprint="1")
        self.run_action("edit", "W-1", title="Cycle", depends=["W-3"], status=400)
        self.run_action("create", title="Missing dependency", depends=["W-404"], status=400)
        self.run_action("start", "W-3", status=409)
        self.run_action("start", "W-2", status=400)
        self.run_action("up", "W-4")
        self.run_action("up", "W-4")
        self.assertEqual(self.data()["sprints"]["1"]["order"], ["W-4", "W-1", "W-3"])
        self.assertEqual([t["id"] for t in self.data("?view=Held&kind=Bug&priority=2&epic=W-2&q=image")["tickets"]], ["W-3"])
        self.run_action("block", "W-4", note="Waiting for paper")
        self.run_action("mode", mode="automatic")
        self.assertEqual(self.data("?state=running")["tickets"][0]["id"], "W-1")
        self.run_action("submit", "W-1")
        self.assertEqual(self.data("?state=running")["tickets"][0]["id"], "W-3")
        self.run_action("unblock", "W-4")
        self.assertEqual(len(self.data("?state=running")["tickets"]), 1)
        self.run_action("finish_sprint", sprint="1", status=400)

    def test_assign_to_teammate_and_review_only_a_checked_revision(self):
        operator = self.teammate()
        self.teammate("viewer")
        self.sprint()
        worker = "owen@alder.example"
        self.run_action("create", title="Route notice", sprint="1", done_when="Show the detour.",
                        required_text="North gate\nLake path")
        self.run_action("assign", "W-1", assignee=worker, client=operator, status=403)
        for email in ("vera@alder.example", "owner@birch.example", "absent@alder.example"):
            self.run_action("assign", "W-1", assignee=email, status=400)
        self.run_action("assign", "W-1", assignee=worker)
        self.assertEqual(self.data("?owner=" + worker)["tickets"][0]["state"], "claimed")
        self.run_action("start", "W-1", status=409)

        def act(action, **fields):
            self.run_action(action, "W-1", client=operator, **fields)

        act("start")
        act("draft", text="North gate closed.")
        act("submit", status=409)
        ticket = self.data()["tickets"][0]
        self.assertEqual(ticket["missing"], ["Lake path"])
        act("interrupt")
        act("draft", text="Lake path", status=409)
        act("resume")
        draft = "North Gate closed. Use Lake Path."
        act("draft", text=draft)
        act("submit", text="Unchecked edits", status=409)
        act("submit", text=draft)
        self.run_action("send_back", "W-1", note="Specify the reopening time.")
        act("retry")
        act("submit", status=409)
        act("draft", text=draft, status=409)
        act("draft", text=draft + " Reopens at noon.")
        act("submit")
        self.run_action("approve", "W-1")
        approved = self.data()["tickets"][0]
        self.assertEqual(approved["thread"], ticket["thread"])
        self.assertEqual(approved["state"], "done")
        self.assertIn("Reopens at noon.", approved["result"])
        self.assertIn("Specify the reopening time.", approved["result"])
        self.assertEqual(approved["owner"], worker)
        self.assertIn(b"North gate closed.", self.flow.get(self.owner, self.path).data)

    def test_returned_prerequisite_reinstates_holds_through_ungated_reviews(self):
        self.sprint()
        for n in range(1, 4):
            self.run_action("create", title=f"Item {n}", sprint="1", gate="off", done_when="Ready",
                            depends=[f"W-{n-1}"] if n > 1 else [])
        for key in ("W-1", "W-2"):
            self.run_action("start", key)
            self.run_action("submit", key)
        self.run_action("send_back", "W-1", note="Change the date.")
        self.run_action("mode", mode="automatic")
        self.assertEqual([t["id"] for t in self.data("?view=Held")["tickets"]], ["W-2", "W-3"])
        self.assertFalse(self.data("?state=running")["tickets"])
        for action in ("claim", "start"):
            self.run_action(action, "W-3", status=409)
        self.run_action("approve", "W-2", status=409)
        self.run_action("retry", "W-1")
        self.run_action("submit", "W-1")
        self.assertEqual(self.data("?state=running")["tickets"][0]["id"], "W-3")
        self.run_action("send_back", "W-1", note="Use a time zone.")
        self.assertEqual(self.data("?state=paused")["tickets"][0]["id"], "W-3")
        self.run_action("resume", "W-3", status=409)

    def test_completed_sprint_and_stale_review(self):
        self.sprint()
        self.run_action("create", title="Ship", done_when="Ready", sprint="1")
        self.run_action("start", "W-1")
        self.run_action("submit", "W-1")
        obsolete = self.data()["revision"]
        self.run_action("send_back", "W-1", note="Fix the date")
        self.run_action("retry", "W-1")
        self.run_action("submit", "W-1")
        self.run_action("approve", "W-1", revision=obsolete, status=409)
        self.run_action("approve", "W-1")
        self.run_action("finish_sprint", sprint="1")
        self.assertFalse(self.data()["active"])
        self.run_action("create", title="Closed sprint", sprint="1", status=400)
        self.assertEqual(len(self.data("?view=Approved")["tickets"]), 1)

    def test_embedded_queue_is_current_and_read_only(self):
        self.sprint()
        self.run_action("create", title="Notice", sprint="1", done_when="Confirmed")
        self.run_action("create", title="Update maps", sprint="1", depends=["W-1"])
        preview = self.root + "?preview=" + self.path.rsplit("/", 1)[1] + "&view="
        self.run_action("start", "W-1")
        self.run_action("submit", "W-1")
        rev = self.data()["revision"]
        viewer = self.teammate("viewer")
        held = self.flow.get(viewer, preview + "Held")
        self.assertIn(b"Update maps", held.data)
        self.assertNotIn(b"Notice", held.data)
        self.assertIn(b"Notice", self.flow.get(viewer, preview + "Review").data)
        self.assertEqual(self.flow.get(viewer, preview + "Unknown").status_code, 400)
        self.assertEqual(self.data()["revision"], rev)
        self.run_action("approve", "W-1")
        self.assertNotIn(b"Update maps", self.flow.get(viewer, preview + "Held").data)
        self.assertNotIn(b"Notice", self.flow.get(viewer, preview + "Review").data)
        self.assertIn(b"Update maps", self.flow.get(viewer, preview + "Sprint").data)
        other = self.flow.onboard("owner@birch.example", self.flow.birch)
        path = preview.replace(self.flow.alder, self.flow.birch) + "Sprint"
        self.assertEqual(self.flow.get(other, path).status_code, 404)


@unittest.skipUnless(os.environ.get("TEST_GE_POSTGRES"), "disposable PostgreSQL URL not supplied")
class PostgreSQLWorkBoard(WorkBoard):
    company_flow = test_company.PostgreSQLFlow
