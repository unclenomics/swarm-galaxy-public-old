"""Content is a filtered project view. It has no queue, database or delivery client."""
from collections import defaultdict
from datetime import date
from pathlib import Path

from flask import (Blueprint, abort, current_app, flash, redirect, render_template,
                   request, send_file, url_for)

from ..work import assignees, load, save
from ..work.model import Commands, Refused, STATES, WORKER, filtered, require
from .planning import (STAGES, approve, batch_change, complete_step, dollars, edit_cut, finished,
                       items, next_step, number, preview, replan, update_shot)


def sources(query, company):
    if "campaign_data" not in current_app.view_functions:
        return {}
    from ..campaigns import workspace

    available = {}
    for campaign in workspace(query, company)["campaigns"]:
        for entry in campaign["briefs"]:
            cut, post = entry["cut"], entry["post"]
            if cut["state"] != "Approved":
                continue
            link = dict(campaign=campaign["id"], campaignVersion=campaign["version"],
                        cut=cut["id"], cutVersion=cut["version"], kitVersion=cut["kitVersion"],
                        source=cut["source"], sourceVersion=cut["sourceVersion"],
                        post=post["id"], postVersion=post["version"])
            available[cut["id"]] = dict(name=campaign["name"], title=cut["title"], link=link,
                                         brief=cut["direction"], call=cut["call"], launch=campaign["start"],
                                         budget=dollars(campaign["cents"]), channels=", ".join(campaign["channels"]))
    return available


def change(query, company, project, user, member, form):
    role = member["role"]
    action = form.get("action")
    require(role in ("operator", "owner"), "Viewers cannot change production.", 403)
    require(role == "owner" or action in ("block", "unblock", "complete"),
            "Only company owners manage the schedule.", 403)
    row, data = load(query, company, project)
    plans = data.setdefault("content", {})
    plan = plans.get(form.get("plan"))
    if action == "approve" and plan and plan["approved"]:
        return plan, "Already approved. All original tickets kept.", None
    require(form.get("revision") == str(row["revision"]),
            "Work changed elsewhere. We kept the latest version. Check it here and try again.", 409)
    people = assignees(query, company)
    commands = Commands(data, user["email"], role, people)
    selection = None
    if action == "preview":
        source = None
        if form.get("source"):
            entry = sources(query, company).get(form["source"])
            require(entry, "Choose an approved brief from this company.", 409)
            source = entry["link"]
        plan = preview(plans, form, people, source)
        message = "Preview saved. No tickets have been added."
    else:
        require(plan, "Choose a campaign in this project.", 404)
        require(plan["approved"] or action in ("approve", "edit", "cut", "replan"), "Approve the plan first.", 409)
        if action == "approve":
            approve(commands, plan, people)
            message = f"Added {plan['count']} shoot tickets to Work. Destination drafts stay inside each shoot."
        elif action == "replan":
            total = replan(commands, plan, form)
            message = f"Moved {total} shoots. Completed assignments kept their dates."
        elif action in ("pause", "resume", "cancel"):
            batch = number(form, "batch", 31)
            if action == "cancel":
                require(form.get("confirm") == "yes", "Confirm cancellation of this batch.")
            total = batch_change(commands, plan, batch, action)
            verb = {"pause": "Paused", "resume": "Resumed", "cancel": "Cancelled"}[action]
            message = f"{verb} batch {batch} · {total} unfinished shoots. Completed work kept."
            if data["mode"] == "automatic":
                commands.assign_next()
        else:
            selection = number(form, "shoot", plan["count"])
            shot, ticket = items(plan, data)[selection - 1]
            if action == "edit":
                update_shot(commands, shot, ticket, form, people)
                message = "Shoot assignments saved."
            elif action == "cut":
                edit_cut(commands, shot, ticket, form)
                message = "Cut and destination drafts saved."
            elif action == "complete":
                complete_step(commands, shot, ticket, form)
                message = f"Shoot {selection} · {form['stage']} recorded."
            else:
                require(action in ("block", "unblock"), "Choose a Content action.")
                commands.apply({"action": action, "ticket": ticket["id"], "note": form.get("note", "")})
                message = "Blocker shared with Work." if action == "block" else "Blocker cleared in both views."
    save(query, company, row, commands)
    return plan, message, selection


def status_of(ticket, step):
    if not ticket:
        return "Preview"
    if ticket.get("suspension"):
        return "Cancelled" if ticket["suspension"] == "Batch cancelled" else "Paused"
    if ticket["holds"]:
        return "Held"
    if ticket["state"] == "done":
        return "Complete"
    if ticket["state"] != "open":
        return STATES[ticket["state"]]
    return "Ready" if step else "Handoff"


def schedule(plan, board, args):
    # Read the canonical filter, including inherited dependencies and sprint state.
    tickets = {row["id"]: row for row in filtered(board, {})} if plan["approved"] else {}
    batches, days = defaultdict(list), defaultdict(list)
    rows = []
    for shot, raw in items(plan, board):
        ticket = tickets[raw["id"]] if raw else {}
        step = next_step(shot)
        holds = ticket.get("holds", [])
        status = status_of(ticket, step)
        due = shot["steps"][-1]["due"]
        row = dict(shot=shot, ticket=ticket, title=ticket["title"] if ticket else shot["title"],
                   brief=ticket["body"] if ticket else shot["brief"], due=due, step=step, status=status,
                   done=sum(bool(s["result"]) for s in shot["steps"]), holds=holds)
        batches[shot["batch"]].append(row)
        days[due].append(row)
        rows.append(row)
    term = args.get("q", "").strip().casefold()
    matches = [r for r in rows if (not args.get("status") or args["status"] == r["status"])
               and (not args.get("batch") or str(r["shot"]["batch"]) == args["batch"])
               and (not args.get("owner") or (r["step"] or {}).get("owner") == args["owner"])
               and term in " ".join((r["title"], r["ticket"].get("id", ""), *r["holds"])).casefold()]
    selected = next((r for r in matches if str(r["shot"]["number"]) == args.get("shoot")),
                    matches[0] if matches else None)
    groups = []
    for key, group in batches.items():
        remaining = [r for r in group if not finished(r["shot"])]
        state = remaining[0]["ticket"].get("suspension", "") if remaining else "Complete"
        groups.append(dict(number=key, state=state, count=len(group), start=min(r["due"] for r in group),
                           end=max(r["due"] for r in group), first=remaining[0]["due"] if remaining else "",
                           cost=sum(r["shot"]["cents"] for r in group), remaining=len(remaining),
                           kept=sum(r["done"] for r in group)))
    return dict(rows=rows, matches=matches, selected=selected, groups=groups, days=sorted(days.items()),
                held=sum(r["status"] == "Held" for r in rows), statuses=sorted({r["status"] for r in rows}),
                total_cuts=plan["count"] * plan["cuts"], total_drafts=plan["count"] * plan["cuts"] * len(plan["channels"]))


def content_board(db, membership):
    bp = Blueprint("content", __name__, template_folder="templates",
                   url_prefix="/companies/<company>/work/<project>/content")

    @bp.get("/style.css")
    def style(company, project):
        return send_file(Path(__file__).with_name("style.css"))

    @bp.route("", methods=["GET", "POST"])
    def index(company, project):
        view = request.args.get("view", "")
        if view not in ("", "ideas", "todo", "calendar"):
            abort(400)
        error = None
        if request.method == "POST":
            try:
                with db.transaction() as query:
                    user, member = membership(query, company)
                    plan, message, selected = change(query, company, project, user, member, request.form)
                flash(message)
                target = "todo" if request.form["action"] == "approve" else view or "ideas"
                return redirect(url_for("content.index", company=company, project=project, plan=plan["id"],
                                        view=target, shoot=selected), 303)
            except Refused as exc:
                error = exc

        with db.transaction() as query:
            user, member = membership(query, company)
            row, board = load(query, company, project)
            people = assignees(query, company)
            plans = board.get("content", {})
            key = request.args.get("plan", next(reversed(plans), ""))
            if key and key not in plans:
                abort(404)
            plan = plans.get(key)
            view = view or ("todo" if plan and plan["approved"] else "ideas")
            creating = not plan or "new" in request.args
            briefs = sources(query, company) if creating and member["role"] == "owner" else {}

        def link(**params):
            return url_for("content.index", company=company, project=project, **{"plan": key, "view": view, **params})

        context = schedule(plan, board, request.args) if plan and not creating else {}
        return render_template(
            "content/index.jinja", company=company, project=row, user=user, member=member, plan=plan,
            plans=plans, people=people, is_owner=member["role"] == "owner", can_edit=member["role"] != "viewer",
            view=view, creating=creating, briefs=briefs, source=briefs.get(request.args.get("source")),
            marketing="campaign_data" in current_app.view_functions, stages=STAGES, states=STATES, worker=WORKER,
            money=dollars, day=lambda d: date.fromisoformat(d).strftime("%d %b"), link=link, error=error,
            work=url_for("work.board", company=company, project=project), **context,
        ), error.status if error else 200

    return bp
