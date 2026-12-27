"""Rehearse production through the two authenticated project views, on scratch data."""
import os
import unittest

import test_company
import test_work


class Content(unittest.TestCase):
    company_flow = test_company.CompanyFlow
    owner_email = "owner@alder.example"

    def setUp(self):
        self.work = w = test_work.WorkBoard()
        w.company_flow = self.company_flow
        w.setUp()
        self.addCleanup(w.doCleanups)
        self.path = w.path + "/content"
        self.form = dict(name="First light", brief="Show a seam in the morning light.",
                         launch="2027-03-01", channels="Shorts, Reels, Stories", budget="3000.03",
                         shoots="30", capacity="1", cuts="4", batch="6",
                         **{f"owner{i}": self.owner_email for i in range(6)})

    def send(self, action, status=303, client=None, **values):
        w = self.work
        data = {"revision": w.data()["revision"], "action": action, "plan": "P1", **values}
        response = w.flow.post(client or w.owner, self.path, data)
        self.assertEqual(response.status_code, status, response.get_data(as_text=True)[:2300])
        return response

    def page(self, query="", client=None):
        response = self.work.flow.get(client or self.work.owner, self.path + query)
        self.assertEqual(response.status_code, 200)
        return response.get_data(as_text=True)

    def test_month_preview_repeated_approval_and_bidirectional_hold(self):
        w = self.work
        w.run_action("create", title="Unrelated project work")
        before = w.data()["tickets"][0]
        self.send("preview", **self.form)
        self.assertEqual(w.data()["tickets"], [before])
        self.assertIn("Approve 30 shoots", self.page())
        self.send("preview", 409, **{**self.form, "name": "  FIRST   Light "})
        self.send("edit", shoot="1", title="Daybreak", brief="A line of sunlight.",
                  **{f"owner{i}": self.owner_email for i in range(6)},
                  **{f"task{i}": f"Take {i}" for i in range(6)})
        self.send("cut", shoot="1", cut="1", angle="Sunrise", text0="Look east", text1="Ridge", text2="Morning")
        revision = w.data()["revision"]
        self.send("approve")
        delivered = w.data()
        self.send("approve", revision=revision)
        self.send("approve")
        self.assertEqual(delivered, w.data())
        tickets = delivered["tickets"]
        self.assertEqual(tickets[0], before)
        self.assertEqual(len(tickets), 31)
        shoots = [t["production"] for t in tickets[1:]]
        self.assertEqual(tickets[1]["title"], "Daybreak")
        self.assertEqual(shoots[0]["steps"][4]["instruction"], "Take 4")
        self.assertEqual(sum(step["cents"] for s in shoots for step in s["steps"]), 300003)
        self.assertEqual(len({s["id"] for s in shoots}), 30)
        cuts = [c for s in shoots for c in s["cuts"]]
        drafts = [d for c in cuts for d in c["drafts"]]
        self.assertEqual((cuts[0]["version"], drafts[0]["cutVersion"], drafts[0]["text"]), (2, 2, "Look east"))
        self.assertEqual(len({c["id"] for c in cuts}), 120)
        self.assertEqual(len({d["id"] for d in drafts}), 360)
        self.assertTrue(all(c["source"] == s["id"] for s in shoots for c in s["cuts"]))
        self.assertTrue(all(d["cut"] == c["id"] for c in cuts for d in c["drafts"]))
        self.assertNotIn(before["title"], self.page("?view=todo"))
        w.run_action("block", "W-2", note="Missing insert")
        self.assertIn("Missing insert", self.page("?view=todo&status=Held"))
        self.send("complete", 409, shoot="1", stage="Brief", result="blocked")
        self.send("unblock", shoot="1")
        self.assertEqual(w.data("?view=Held")["tickets"], [])
        self.send("block", shoot="2", note="Check the licence")
        self.assertEqual(w.data("?view=Held")["tickets"][0]["blocker"], "Check the licence")
        w.run_action("unblock", "W-3")
        self.assertNotIn("Check the licence", self.page())
        self.assertIn("Destination dates", self.page("?view=calendar"))
        self.assertIn("No matching shoots", self.page("?view=todo&q=xyz"))

    def test_move_pause_and_cancel_preserve_finished_shoot_and_partial_steps(self):
        w = self.work
        self.send("preview", **self.form)
        self.send("approve")
        w.sprint()
        for ticket in ("W-1", "W-2"):
            w.run_action("move", ticket, sprint="1")
        w.run_action("start", "W-1")
        w.run_action("submit", "W-1", status=409)
        self.send("complete", 409, shoot="1", stage="Script", result="too soon")
        for stage in ("Brief", "Script", "Capture", "Edit", "Review", "Posting"):
            self.send("complete", shoot="1", stage=stage, result=stage + " proof")
        self.send("cut", 409, shoot="1", cut="1", angle="Too late")
        w.run_action("submit", "W-1")
        w.run_action("approve", "W-1")
        self.send("complete", shoot="2", stage="Brief", result="Keep this")
        before = w.data()["tickets"]
        self.send("replan", 409, launch="2027-02-01")
        self.assertEqual(w.data()["tickets"], before)
        self.send("replan", launch="2027-03-08")
        after = w.data()["tickets"]
        self.assertEqual(before[0], after[0])
        self.assertEqual(before[1]["production"]["steps"][0], after[1]["production"]["steps"][0])
        self.assertEqual(after[1]["production"]["steps"][-1]["due"], "2027-03-09")
        self.send("replan", 409, batch="2", launch="2027-03-09")
        self.assertEqual(w.data()["tickets"], after)
        self.send("replan", batch="2", launch="2027-04-15")
        self.assertEqual(w.data()["tickets"][6]["production"]["steps"][-1]["due"], "2027-04-15")
        self.send("replan", batch="2", launch="2027-03-14")
        self.send("pause", batch="2")
        self.send("resume", batch="2")
        self.assertEqual(w.data()["tickets"], after)
        w.run_action("start", "W-2")
        self.send("pause", batch="1")
        w.run_action("resume", "W-2", status=409)
        self.send("complete", 409, shoot="2", stage="Script", result="on hold")
        self.send("resume", batch="1")
        w.run_action("resume", "W-2")
        self.send("cancel", 400, batch="1")
        self.send("cancel", batch="1", confirm="yes")
        self.send("resume", 409, batch="1")
        self.send("approve")
        self.send("replan", launch="2027-03-10")
        tickets = {t["id"]: t for t in w.data()["tickets"]}
        self.assertEqual(tickets["W-1"], before[0])
        self.assertEqual(tickets["W-2"]["production"], after[1]["production"])
        self.assertEqual(tickets["W-2"]["sprint"], "")
        self.assertEqual(tickets["W-2"]["state"], "paused")
        self.assertEqual(sum("Batch cancelled" in t["holds"] for t in tickets.values()), 5)
        self.assertEqual(tickets["W-7"]["production"]["steps"][-1]["due"], "2027-03-16")
        self.assertIn("Keep this", self.page("?view=todo&shoot=2"))
        w.run_action("finish_sprint", sprint="1")

    def test_access_conflict_invalid_preview_and_second_campaign(self):
        w = self.work
        viewer = w.teammate("viewer")
        operator = w.teammate()
        other = w.flow.onboard("owner@birch.example", w.flow.birch)
        self.assertEqual(w.flow.get(other, self.path).status_code, 404)
        self.assertEqual(w.flow.get(w.flow.app.test_client(), self.path).status_code, 401)
        self.send("preview", 403, viewer, **self.form)
        self.send("preview", 403, operator, **self.form)
        for bad in ({"owner0": "owner@birch.example"}, {"budget": "-1"}, {"channels": "Reels, reels"},
                    {"capacity": "0"}, {"launch": "bad"}, {"source": "unknown"}, {"shoots": "301"}):
            self.send("preview", 409 if "source" in bad else 400, **{**self.form, **bad})
        self.assertEqual(w.data()["revision"], 0)
        self.send("preview", **{**self.form, "shoots": "3", "owner0": "owen@alder.example"})
        self.assertNotIn("Approve 3 shoots", self.page(client=viewer))
        self.send("approve", 403, operator)
        self.send("approve")
        self.send("complete", client=operator, shoot="1", stage="Brief", result="Done")
        self.send("complete", 403, operator, shoot="1", stage="Script", result="Wrong owner")
        revision = w.data()["revision"]
        w.run_action("block", "W-3", note="Work changed")
        self.send("replan", 409, launch="2027-03-07", revision=revision)
        self.send("preview", **{**self.form, "name": "Summer <draft>", "capacity": "2", "shoots": "2"})
        self.send("approve", plan="P2")
        self.assertIn("Summer &lt;draft&gt;", self.page("?plan=P2&view=todo"))
        self.assertNotIn("Work changed", self.page("?plan=P2&view=todo"))
        self.assertIn("Work changed", self.page("?plan=P1&view=todo"))
        self.assertEqual(len(w.data()["tickets"]), 5)
        self.assertNotIn("Block shoot", self.page("?plan=P2&view=todo", viewer))
        self.assertEqual(w.data()["tickets"][-1]["production"]["steps"][-1]["due"], "2027-03-01")


@unittest.skipUnless(os.environ.get("TEST_GE_POSTGRES"), "disposable PostgreSQL URL not supplied")
class PostgreSQLContent(Content):
    company_flow = test_company.PostgreSQLFlow
