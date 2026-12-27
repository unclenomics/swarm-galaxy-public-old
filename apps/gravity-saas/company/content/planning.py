"""A preview has no Work tickets. Approval moves each shot onto one ordinary ticket."""
from datetime import date, timedelta
from decimal import Decimal
import re

from werkzeug.datastructures import MultiDict

from ..work.model import Refused, field, hold_map, move, normalized, require

# Hand-offs count backwards from the first destination date. Cost shares total 100.
STAGES = (
    ("Brief", 6, 10, "Confirm the audience, promise and proof."),
    ("Script", 5, 15, "Write the hook, action and closing line."),
    ("Capture", 4, 30, "Link the source take and note usage rights."),
    ("Edit", 2, 25, "Link the cuts and check captions and framing."),
    ("Review", 1, 10, "Check claims, rights and the destination versions."),
    ("Posting", 0, 10, "Prepare the destination drafts. Nothing is sent."),
)
ANGLES = ("First look", "In action", "One detail", "How it works", "Behind the scenes",
          "A common question", "The result", "A closer look")


def number(form, key, limit):
    value = form.get(key, "")
    require(re.fullmatch(r"[0-9]{1,3}", value) and 1 <= int(value) <= limit,
            f"Choose {key} from 1 to {limit}.")
    return int(value)


def launch_day(form):
    try:
        day = date.fromisoformat(form.get("launch", ""))
    except ValueError:
        raise Refused("Choose a valid launch date.") from None
    require(1900 <= day.year <= 9998, "Use a launch year between 1900 and 9998.")
    return day


def dollars(cents):
    return f"{cents // 100}.{cents % 100:02d}"


def share(total, count, index):
    portion, spare = divmod(total, count)
    return portion + (index < spare)


def owner_for(form, name, people):
    value = form.get(name, "")
    require(value in people, "Choose a current project operator or owner.")
    return value


def make_shot(plan, index, first, owners):
    n = index + 1
    due = first + timedelta(days=index // plan["capacity"])
    budget = share(plan["cents"], plan["count"], index)
    steps = []
    remaining = budget
    for i, (name, lead, percent, instruction) in enumerate(STAGES):
        cents = budget * percent // 100 if lead else remaining
        remaining -= cents
        steps.append(dict(name=name, owner=owners[i], due=(due - timedelta(days=lead)).isoformat(),
                          cents=cents, instruction=instruction, result=""))
    key = f"{plan['id']}-S{n:02d}"
    cuts = []
    for i in range(plan["cuts"]):
        cut = f"{key}-C{i+1:02d}"
        angle = ANGLES[(index + i) % len(ANGLES)]
        drafts = [dict(id=f"{cut}-D{k+1}", version=1, cut=cut, cutVersion=1, channel=destination,
                       text=f"{plan['name']} · {angle} · {destination}")
                  for k, destination in enumerate(plan["channels"])]
        cuts.append(dict(id=cut, version=1, source=key, sourceVersion=1, drafts=drafts,
                         angle=angle))
    return dict(id=key, version=1, plan=plan["id"], number=n, batch=index // plan["size"] + 1,
                title=f"{plan['name']} · {n:02d} · {cuts[0]['angle']}", brief=plan["brief"],
                steps=steps, cuts=cuts, cents=budget)


def preview(plans, form, people, source):
    name = field(form, "name", 72)
    first = launch_day(form)
    channels = [c.strip() for c in field(form, "channels", 300).split(",")]
    require(len(channels) <= 8 and all(0 < len(c) <= 36 for c in channels)
            and len(set(map(normalized, channels))) == len(channels),
            "Use one to eight distinct destinations, separated by commas.")
    budget = field(form, "budget", 12)
    require(re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,2})?", budget),
            "Use a non-negative dollar amount with up to two decimals.")
    owners = [owner_for(form, f"owner{i}", people) for i in range(len(STAGES))]
    for other in plans.values():
        require(normalized(other["name"]) != normalized(name)
                and not (source and other["source"] and source["cut"] == other["source"]["cut"]),
                f"Already planned as {other['name']}. Open the existing campaign to make changes.", 409)
    plan = dict(id=f"P{len(plans)+1}", name=name, source=source, brief=field(form, "brief", 2000),
                launch=first.isoformat(), count=number(form, "shoots", 31), cuts=number(form, "cuts", 8),
                capacity=number(form, "capacity", 7), size=number(form, "batch", 31), channels=channels,
                cents=int(Decimal(budget) * 100), approved=False)
    plan["preview"] = [make_shot(plan, i, first, owners) for i in range(plan["count"])]
    plans[plan["id"]] = plan
    return plan


def approve(commands, plan, people):
    if plan["approved"]:
        return False
    tickets = []
    for shoot in plan["preview"]:
        require(all(step["owner"] in people for step in shoot["steps"]),
                "A teammate has left. Update the shoot assignments before approval.", 409)
        key = commands.apply(MultiDict({
            "action": "create", "title": shoot["title"], "body": shoot["brief"],
            "done_when": "Check all six Content assignments and the linked destination drafts.",
        }))
        ticket = commands.rows[key]
        ticket["production"] = shoot
        # Work owns the editable title and brief from this point on.
        del shoot["title"], shoot["brief"]
        tickets.append(key)
    del plan["preview"]
    plan.update(approved=True, tickets=tickets)
    return True


def items(plan, board):
    if not plan["approved"]:
        return [(s, None) for s in plan["preview"]]
    return [(t["production"], t) for t in (board["tickets"][key] for key in plan["tickets"])]


def finished(shoot):
    return all(step["result"] for step in shoot["steps"])


def next_step(shoot):
    return next((s for s in shoot["steps"] if not s["result"]), None)


def replan(commands, plan, form):
    launch = launch_day(form)
    batch = number(form, "batch", 31) if form.get("batch") else None
    shoots = items(plan, commands.board)
    moving = [(s, t) for s, t in shoots if (not batch or s["batch"] == batch) and not finished(s)
              and not (t and t.get("suspension") == "Batch cancelled")]
    require(moving, "There is no unfinished work to move.", 409)
    base = moving[0][0]["steps"][-1]["due"] if batch else plan["launch"]
    delta = launch - date.fromisoformat(base)
    require(delta.days, "Choose a different date to move the launch.")
    moved = 0
    for shot, ticket in moving:
        pending = [s for s in shot["steps"] if not s["result"]]
        done = [s for s in shot["steps"] if s["result"]]
        require(not done or date.fromisoformat(pending[0]["due"]) + delta >= date.fromisoformat(done[-1]["due"]),
                f"Shoot {shot['number']} would run ahead of finished work. Choose a later launch.", 409)
        for step in pending:
            try:
                step["due"] = (date.fromisoformat(step["due"]) + delta).isoformat()
            except OverflowError:
                raise Refused("Choose a date closer to the current schedule.") from None
        if ticket:
            commands.record(ticket, "replanned", f"Destination drafts due {pending[-1]['due']}.")
        moved += 1
    load = {}
    for shot, ticket in shoots:
        if not ticket or ticket.get("suspension") != "Batch cancelled":
            due = shot["steps"][-1]["due"]
            load[due] = load.get(due, 0) + 1
            require(load[due] <= plan["capacity"], f"Over daily capacity on {due}. Choose another date.", 409)
    if not batch:
        plan["launch"] = launch.isoformat()
    return moved


def batch_change(commands, plan, batch, action):
    holds = {"pause": "Batch paused", "cancel": "Batch cancelled", "resume": ""}
    affected = 0
    for shot, ticket in items(plan, commands.board):
        if shot["batch"] != batch or finished(shot):
            continue
        current = ticket.get("suspension", "")
        require(current != "Batch cancelled" and current != holds[action],
                "This batch has already changed. Refresh the schedule.", 409)
        if ticket["state"] == "running":
            commands.change(ticket, "interrupt", {})
        if action == "cancel" and ticket["sprint"]:
            move(commands.board, ticket, "")
        if action == "resume":
            ticket.pop("suspension")
        else:
            ticket["suspension"] = holds[action]
        commands.record(ticket, action, holds[action] or "Batch resumed. Existing work is saved.")
        affected += 1
    require(affected, "No unfinished shoots in that batch.", 409)
    return affected


def update_shot(commands, shot, ticket, form, people):
    require(not finished(shot) and not (ticket and ticket.get("suspension") == "Batch cancelled"),
            "That shoot is closed.", 409)
    if ticket:
        require(ticket["state"] == "open" and ticket["owner"] in ("", commands.actor),
                "Release this ticket before editing its assignments.", 409)
    if not shot["steps"][0]["result"]:
        title, brief = field(form, "title"), field(form, "brief", 2000)
        if ticket:
            ticket.update(title=title, body=brief)
        else:
            shot.update(title=title, brief=brief)
    for i, step in enumerate(shot["steps"]):
        if not step["result"]:
            step.update(owner=owner_for(form, f"owner{i}", people),
                        instruction=field(form, f"task{i}", 400))
    if ticket:
        commands.record(ticket, "edited", "Updated unfinished shoot assignments.")


def edit_cut(commands, shot, ticket, form):
    require(not shot["steps"][3]["result"] and not (ticket and ticket.get("suspension")),
            "Finish changes to the drafts before the edit is signed off.", 409)
    cut = shot["cuts"][number(form, "cut", len(shot["cuts"])) - 1]
    angle = field(form, "angle", 100)
    if cut["angle"] != angle:
        cut.update(angle=angle, version=cut["version"] + 1)
    for i, draft in enumerate(cut["drafts"]):
        text = field(form, f"text{i}", 600)
        if draft["text"] != text or draft["cutVersion"] != cut["version"]:
            draft.update(text=text, version=draft["version"] + 1, cutVersion=cut["version"])
    if ticket:
        commands.record(ticket, "edited", f"Updated {cut['id']} and its destination drafts.")


def complete_step(commands, shot, ticket, form):
    step = next_step(shot)
    require(step and step["name"] == form.get("stage"), "Finish the current assignment first.", 409)
    require(commands.actor == step["owner"] or commands.role == "owner",
            "Only the assigned teammate or a company owner can record this work.", 403)
    require(not hold_map(commands.board)[ticket["id"]], "Clear this ticket’s holds on the Work board first.", 409)
    step.update(result=field(form, "result", 600), by=commands.actor)
    commands.record(ticket, "completed", f"{step['name']} · {step['result']}")
