"""One project queue. Commands run on a private snapshot saved by revision in the company store."""
from graphlib import CycleError, TopologicalSorter
from uuid import uuid4

STATES = {
    "open": "Open", "claimed": "Claimed", "running": "Running", "paused": "Paused",
    "failed": "Failed", "changes": "Changes requested", "review": "In review", "done": "Approved",
}
KINDS = ("Ticket", "Bug", "Epic")
PRIORITIES = ("First", "Soon", "Normal", "Later")
VIEWS = ("All work", "Sprint", "Backlog", "Held", "Review", "Approved")
WORKER = "Test worker"


class Refused(ValueError):
    def __init__(self, message, status=400):
        self.status = status
        super().__init__(message)


def require(condition, message, status=400):
    if not condition:
        raise Refused(message, status)


def field(form, name, limit=120, *, required=True):
    value = form.get(name, "").strip()
    require(not required or value, "Enter a value for " + name.replace("_", " ") + ".")
    require(len(value) <= limit and all(c.isprintable() or c in "\r\n\t" for c in value),
            f"Use plain text up to {limit} characters for {name.replace('_', ' ')}.")
    return value


def empty():
    return {"mode": "manual", "sprints": {}, "active": "", "tickets": {}}


def prerequisites(board, ticket):
    parent = ticket["epic"]
    return list(dict.fromkeys(ticket["depends"] + (
        board["tickets"][parent]["depends"] if parent else []
    )))


def dependency_order(board):
    # Include inherited epic requirements. A long dependency chain must not overflow recursion.
    edges = {key: set(prerequisites(board, t)) for key, t in board["tickets"].items()}
    try:
        return tuple(TopologicalSorter(edges).static_order())
    except CycleError:
        raise Refused("That would make a dependency loop. Choose another prerequisite.") from None


def hold_map(board):
    # An ungated review can be returned after more work has entered review.
    # Walk prerequisites first so the entire chain closes again in one transaction.
    rows = board["tickets"]
    pending = {}
    for key in dependency_order(board):
        ticket = rows.get(key)
        if not ticket:
            pending[key] = [f"Waiting for {key}"]
            continue
        reasons = [ticket["blocker"]] if ticket["blocker"] else []
        if ticket.get("suspension"):
            reasons.append(ticket["suspension"])
        for dep in prerequisites(board, ticket):
            parent = rows.get(dep)
            if parent and parent["state"] == "review" and parent["gate"]:
                reasons.append(f"{dep} needs approval")
            elif not parent or parent["state"] not in ("done", "review") or pending[dep]:
                reasons.append(f"Waiting for {dep}")
        pending[key] = reasons
    return pending


def normalized(text):
    return " ".join(text.casefold().split())


def can_submit(t):
    if any(not step["result"] for step in t.get("production", {}).get("steps", ())):
        return False
    return not t.get("required_text") or bool(t.get("draft") and not t.get("missing"))


def queue(board):
    rows = board["tickets"]
    active = board["active"]
    for sid, sprint in sorted(board["sprints"].items(), key=lambda pair: (
        pair[0] != active, pair[1]["closed"], int(pair[0])
    )):
        yield from (rows[key] for key in sprint["order"])
    yield from sorted((t for t in rows.values() if not t["sprint"]), key=lambda t: t["priority"])


def filtered(board, filters, pending=None):
    pending = hold_map(board) if pending is None else pending
    view = filters.get("view", "All work")
    require(view in VIEWS, "Unknown work view.")
    term = filters.get("q", "").strip().casefold()
    rows = []
    for t in queue(board):
        state = t["state"]
        reasons = [] if state == "done" else pending[t["id"]]
        if view == "Sprint" and (not board["active"] or t["sprint"] != board["active"]):
            continue
        if view == "Backlog" and t["sprint"]:
            continue
        if view == "Held" and not reasons:
            continue
        if view == "Review" and state != "review" or view == "Approved" and state != "done":
            continue
        if any(filters.get(k) and filters[k] != str(t[k]) for k in
               ("kind", "sprint", "owner", "state", "priority", "epic")):
            continue
        if term and term not in " ".join([t["id"], t["title"], t["body"], t["owner"]]).casefold():
            continue
        rows.append({**t, "holds": reasons})
    return rows


def move(board, t, sid):
    sprints = board["sprints"]
    require(not sid or sid in sprints and not sprints[sid]["closed"], "Choose an open sprint.")
    if t["sprint"]:
        sprints[t["sprint"]]["order"].remove(t["id"])
    if sid:
        sprints[sid]["order"].append(t["id"])
    t["sprint"] = sid


class Commands:
    def __init__(self, board, actor, role, assignees=()):
        self.assignees = assignees
        self.board = board
        self.actor = actor
        self.role = role
        self.events = []
        self.rows = board["tickets"]
        self.sprints = board["sprints"]

    def record(self, ticket, kind, message, actor=None):
        self.events.append((ticket["id"], actor or self.actor, kind, message))

    def apply(self, form):
        require(self.role in ("owner", "operator"), "This board is read-only for viewers.", 403)
        action = form.get("action")
        key = form.get("ticket", "")
        if action == "mode":
            require(self.role == "owner", "Only an owner can change assignment mode.", 403)
            mode = form.get("mode")
            require(mode in ("manual", "automatic"), "Choose an assignment mode.")
            self.board["mode"] = mode
        elif action == "sprint":
            name = field(form, "name", 64)
            require(all(s["name"].casefold() != name.casefold() for s in self.sprints.values()),
                    "Choose a different sprint name.")
            sid = str(len(self.sprints) + 1)
            self.sprints[sid] = {"name": name, "order": [], "closed": False}
        elif action in ("start_sprint", "finish_sprint"):
            sid = form.get("sprint")
            require(sid in self.sprints and not self.sprints[sid]["closed"], "Choose an open sprint.")
            if action == "start_sprint":
                require(not self.board["active"], "Finish the active sprint first.")
                self.board["active"] = sid
            else:
                require(sid == self.board["active"], "Only the active sprint can finish.")
                require(all(self.rows[k]["state"] == "done" for k in self.sprints[sid]["order"]),
                        "Approve the remaining work or move open tickets out first.")
                self.sprints[sid]["closed"] = True
                self.board["active"] = ""
        elif action == "create":
            key = f"W-{len(self.rows) + 1}"
            t = self.rows[key] = dict(id=key, state="open", owner="", sprint="", blocker="",
                                      thread=None, attempt=0, feedback="", guidance=[], result="")
            self.describe(t, form)
            move(self.board, t, form.get("sprint", ""))
            self.record(t, "created", f"Created {t['kind'].lower()} · {t['title']}")
        else:
            require(key in self.rows, "Choose a ticket in this project.", 404)
            self.change(self.rows[key], action, form)
        if action == "send_back":
            pending = hold_map(self.board)
            for item in self.rows.values():
                if item["state"] == "running" and pending[item["id"]]:
                    item["state"] = "paused"
                    self.record(item, "paused", f"Work paused after {key} was sent back. "
                                "Resume when the hold clears.", WORKER)
        if self.board["mode"] == "automatic":
            dispatched = self.assign_next()
            key = key or dispatched
        return key

    def describe(self, t, form):
        parent = form.get("epic", "")
        kind = form.get("kind", "Ticket")
        priority = form.get("priority", "3")
        require(kind in KINDS and priority in ("1", "2", "3", "4"), "Choose a type and priority.")
        require(not parent or (parent != t["id"] and kind != "Epic" and parent in self.rows
                               and self.rows[parent].get("kind") == "Epic"),
                "Choose a parent epic in this project.")
        children = [row for row in self.rows.values() if row.get("epic") == t["id"]]
        require(not children or kind == "Epic", "Move this epic’s tickets before changing its type.")
        deps = list(dict.fromkeys(form.getlist("depends")))
        require(all(d in self.rows for d in deps), "Choose dependencies in this project.")
        if children and deps != t.get("depends"):
            require(all(row["state"] == "open" for row in children),
                    "An assigned ticket already uses these epic requirements.")
        phrases = field(form, "required_text", 480, required=False).splitlines()
        required = list(dict.fromkeys(line.strip() for line in phrases if line.strip()))
        require(len(required) <= 8, "Use up to eight short phrases, one per line.")
        t.update(required_text=required, title=field(form, "title"), body=field(form, "body", 2000, required=False),
                 done_when=field(form, "done_when", 800, required=False), kind=kind,
                 priority=int(priority), depends=deps, epic=parent, gate=form.get("gate") != "off")
        dependency_order(self.board)

    def assign_next(self):
        sid = self.board["active"]
        if not sid or any(t["state"] in ("running", "paused") and not t.get("suspension") for t in self.rows.values()):
            return ""
        pending = hold_map(self.board)
        for key in self.sprints[sid]["order"]:
            t = self.rows[key]
            if t["state"] == "open" and not pending[key]:
                self.start(t, automatic=True)
                return key
        return ""

    def ready(self, t):
        require(t["sprint"] and t["sprint"] == self.board["active"], "Move this ticket into the active sprint.")
        reasons = hold_map(self.board)[t["id"]]
        require(not reasons, " · ".join(reasons), 409)

    def start(self, t, automatic=False):
        self.ready(t)
        if not t["thread"]:
            t["thread"] = {"environmentId": "local-test", "threadId": uuid4().hex}
        t["owner"] = WORKER if automatic else self.actor
        t["attempt"] += 1
        t.update(state="running", result="", draft="", missing=t.get("required_text", []))
        prompt = ("Send a draft to check the required phrases." if t.get("required_text")
                  else "Send a note or run the acceptance check.")
        self.record(t, "started", f"Attempt {t['attempt']} · Checking “{t['title']}”. {prompt}", WORKER)

    def check_draft(self, t, form):
        self.ready(t)
        text = field(form, "text", 2000)
        draft = normalized(text)
        require(draft != normalized(t.get("returned", "")),
                "Revise the returned draft before checking it again.", 409)
        missing = [phrase for phrase in t["required_text"] if normalized(phrase) not in draft]
        t.update(draft=text, missing=missing)
        self.record(t, "draft", text)
        count = len(t["required_text"])
        message = f"{count - len(missing)} of {count} checks passed. "
        message += ("Still missing “" + "”, “".join(missing) + "”." if missing
                    else "The draft can go to review.")
        self.record(t, "checked", message, WORKER)

    def change(self, t, action, form):
        state = t["state"]
        require(not t.get("suspension") or action in ("block", "unblock", "release", "interrupt"),
                "This batch is on hold. Check it in Content first.", 409)
        own = t["owner"] in ("", self.actor, WORKER)
        if action in ("approve", "send_back"):
            require(self.role == "owner", "A company owner must review this result.", 403)
            require(state == "review", "Only a current result can be reviewed.", 409)
            if action == "approve":
                self.ready(t)
                t["state"] = "done"
                self.record(t, "approved", f"Approved attempt {t['attempt']}.")
            else:
                t["feedback"] = field(form, "note", 800)
                t["returned"] = t.get("draft", "")
                t["state"] = "changes"
                self.record(t, "sent back", t["feedback"])
            return
        require(state not in ("review", "done"), "This result has already been submitted.", 409)
        supervise = self.role == "owner" and action in ("release", "interrupt")
        require(own or supervise, "Already owned by " + t["owner"] + ".", 409)
        if action == "edit" and state == "open":
            if t.get("production") and t["production"]["steps"][0]["result"]:
                require(field(form, "title") == t["title"] and field(form, "body", 2000, required=False) == t["body"],
                        "The completed brief is locked. Keep its original title and text.", 409)
            self.describe(t, form)
            self.record(t, "edited", "Updated the brief, priority or dependencies.")
        elif action == "move" and state == "open":
            move(self.board, t, form.get("sprint", ""))
            self.record(t, "moved", self.sprints[t["sprint"]]["name"] if t["sprint"] else "Backlog")
        elif action in ("up", "down") and t["sprint"]:
            order = self.sprints[t["sprint"]]["order"]
            index = order.index(t["id"])
            other = index + (1 if action == "down" else -1)
            require(0 <= other < len(order), "Already at the end of the list.")
            order[index], order[other] = order[other], order[index]
            self.record(t, "ordered", f"Moved to position {other + 1}.")
        elif action == "block" and state in ("open", "claimed", "paused", "failed", "changes") and not t["blocker"]:
            t["blocker"] = field(form, "note", 300)
            self.record(t, "blocked", t["blocker"])
        elif action == "unblock" and t["blocker"]:
            t["blocker"] = ""
            self.record(t, "resolved", "Cleared the blocker.")
        elif action == "assign" and state == "open":
            require(self.role == "owner", "Only a company owner can assign a teammate.", 403)
            self.ready(t)
            email = form.get("assignee")
            require(email in self.assignees, "Choose a current operator or owner in this company.")
            t.update(owner=email, state="claimed")
            self.record(t, "assigned", f"Assigned to {email}.")
        elif action == "claim" and state == "open":
            self.ready(t)
            t.update(owner=self.actor, state="claimed")
            self.record(t, "claimed", "Claimed this ticket.")
        elif action == "release" and state in ("claimed", "paused", "failed", "changes"):
            t.update(owner="", state="open")
            self.record(t, "released", "Released the ticket for reassignment.")
        elif action == "start" and state in ("open", "claimed"):
            self.start(t)
        elif action == "retry" and state in ("changes", "failed"):
            if not t["done_when"]:
                t["done_when"] = field(form, "done_when", 800)
            self.start(t)
        elif action == "interrupt" and state == "running":
            t["state"] = "paused"
            self.record(t, "paused", "Interrupted the worker. This conversation is saved.")
        elif action == "resume" and state == "paused":
            self.ready(t)
            t["state"] = "running"
            self.record(t, "resumed", "Resumed the same conversation.", WORKER)
        elif action == "message" and state == "running":
            self.ready(t)
            note = field(form, "note", 800)
            t["guidance"].append(note)
            self.record(t, "message", note)
            self.record(t, "reply", "I’ll include that note in the acceptance checklist.", WORKER)
        elif action == "draft" and state == "running" and t.get("required_text"):
            self.check_draft(t, form)
        elif action == "submit" and state == "running":
            self.ready(t)
            if t.get("production"):
                require(all(s["result"] for s in t["production"]["steps"]),
                        "Finish the shoot assignments in Content before sending to review.", 409)
            require(can_submit(t), "Check a draft with every required phrase before sending it to review.", 409)
            if t.get("required_text") and "text" in form:
                submitted = field(form, "text", 2000).replace("\r\n", "\n")
                require(submitted == t["draft"].replace("\r\n", "\n"),
                        "The draft changed. Check the new text before submitting.", 409)
            if not t["done_when"]:
                t["state"] = "failed"
                self.record(t, "failed", "Missing acceptance criteria. Add a check and retry.", WORKER)
                return
            lines = [f"Attempt {t['attempt']} · {t['title']}", "Check · " + t["done_when"]]
            if t.get("required_text"):
                lines.extend(["Draft · " + t["draft"], "Found · " + " · ".join(t["required_text"])])
            lines.extend("Worker note · " + note for note in t["guidance"])
            if t["feedback"]:
                lines.append("Revision · " + t["feedback"])
            t.update(state="review", result="\n".join(lines))
            self.record(t, "submitted", t["result"], WORKER)
        else:
            raise Refused("That action is unavailable now. Check the current ticket state.", 409)
