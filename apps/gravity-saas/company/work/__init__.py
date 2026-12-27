"""Company workspace extension. No daily board paths, providers or job queues."""
from datetime import datetime, timezone
import json
from pathlib import Path

from flask import Blueprint, abort, current_app, redirect, render_template, request, send_file, url_for

from ..store import new_id, now
from .model import (
    Commands, KINDS, PRIORITIES, Refused, STATES, VIEWS, WORKER, can_submit, empty, field, filtered, hold_map, require,
)


def products(query, company):
    # Product setup is a separate extension. Do not send repository settings to the board.
    if "products" not in current_app.view_functions:
        return {}
    rows = query("SELECT id,settings FROM product_settings WHERE company=?", (company,)).fetchall()
    return {r["id"]: json.loads(r["settings"])["name"] for r in rows}


def assignees(query, company):
    rows = query("SELECT email FROM members WHERE company=? AND role IN ('owner','operator') ORDER BY email",
                 (company,)).fetchall()
    return [row["email"] for row in rows]


def board_list(query, company):
    return query("SELECT id,name FROM work_projects WHERE company=? ORDER BY name", (company,)).fetchall()


def load(query, company, project):
    row = query("SELECT * FROM work_projects WHERE company=? AND id=?", (company, project)).fetchone()
    if not row:
        abort(404)
    return row, json.loads(row["board"])


def timeline(query, company, project, ticket, revision):
    rows = query(
        """SELECT created,actor,kind,message,revision FROM work_history
           WHERE company=? AND project=? AND ticket=? AND revision<=? ORDER BY revision,position""",
        (company, project, ticket, revision),
    ).fetchall()
    return [dict(r, time=datetime.fromtimestamp(r["created"], timezone.utc).strftime("%d %b · %H:%M UTC"))
            for r in rows]


def write(query, company, project, user, member, form):
    row, board = load(query, company, project)
    conflict = "Someone changed this board first. Your action was skipped. Check the latest version and try again."
    require(str(row["revision"]) == form.get("revision"), conflict, 409)
    people = assignees(query, company) if form.get("action") == "assign" and member["role"] == "owner" else ()
    commands = Commands(board, user["email"], member["role"], people)
    key = commands.apply(form)
    save(query, company, row, commands)
    return key, board


def save(query, company, row, commands):
    """Commit a board and all its history as one revision, including extension commands."""
    project, board = row["id"], commands.board
    revision = row["revision"] + 1
    changed = query(
        """UPDATE work_projects SET board=?,revision=?
           WHERE company=? AND id=? AND revision=?""",
        (json.dumps(board, ensure_ascii=False), revision, company, project, row["revision"]),
    ).rowcount
    require(changed == 1, "The board changed. Reload and try your action again.", 409)
    for index, (ticket, actor, kind, message) in enumerate(commands.events):
        query(
            """INSERT INTO work_history
               (company,project,ticket,revision,position,created,actor,kind,message)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (company, project, ticket, revision, index, now(), actor, kind, message),
        )


def work_board(db, membership):
    bp = Blueprint("work", __name__, template_folder="templates", url_prefix="/companies/<company>/work")

    @bp.get("/assets/<asset>")
    def asset(company, asset):
        if asset != "board.css":
            abort(404)
        return send_file(Path(__file__).with_name(asset))

    @bp.route("", methods=["GET", "POST"])
    def projects(company):
        with db.transaction() as query:
            user, member = membership(query, company)
            options = products(query, company) if member["role"] == "owner" else {}
            error = None
            if request.method == "POST":
                if member["role"] != "owner":
                    abort(403)
                try:
                    product = request.form.get("product")
                    require(not product or product in options, "Choose a product in this company.")
                    name = options[product] if product else field(request.form, "name", 72)
                    project = product or new_id()
                    created = query(
                        """INSERT INTO work_projects(company,id,name,revision,board)
                           VALUES (?,?,?,0,?) ON CONFLICT DO NOTHING""",
                        (company, project, name, json.dumps(empty())),
                    ).rowcount
                    require(created, "That project already has a board. Open it below.", 409)
                    return redirect(url_for("work.board", company=company, project=project), 303)
                except Refused as exc:
                    error = exc
            entries = board_list(query, company)
            preview = request.args.get("preview")
            panel = None
            if preview:
                project, data = load(query, company, preview)
                view = request.args.get("view", "Sprint")
                if view not in ("Sprint", "Review", "Held"):
                    abort(400)
                panel = {"project": project, "view": view, "rows": filtered(data, {"view": view})}
            return render_template(
                "work/projects.jinja", user=user, member=member, company=company, projects=entries,
                error=error, panel=panel, states=STATES,
                products={k: v for k, v in options.items() if k not in {r["id"] for r in entries}},
            ), error.status if error else 200

    @bp.get("/<project>/tickets")
    def tickets(company, project):
        with db.transaction() as query:
            membership(query, company)
            row, data = load(query, company, project)
            try:
                rows = filtered(data, request.args)
            except Refused as exc:
                return {"error": str(exc)}, exc.status
            return {"project": project, "revision": row["revision"], "tickets": rows,
                    "active": data["active"], "sprints": data["sprints"]}

    @bp.route("/<project>", methods=["GET", "POST"])
    def board(company, project):
        error = None
        filters = {k: request.args[k] for k in ("view", "sprint", "q", "kind", "owner", "state", "priority", "epic")
                   if request.args.get(k)}
        selected = request.args.get("ticket", "")
        if request.method == "POST":
            try:
                with db.transaction() as query:
                    user, member = membership(query, company)
                    key, data = write(query, company, project, user, member, request.form)
                    if key and not any(r["id"] == key for r in filtered(data, filters)):
                        filters = {}
                return redirect(url_for("work.board", company=company, project=project,
                                        ticket=key or selected, _anchor="selection" if key else None, **filters), 303)
            except Refused as exc:
                error = exc
                selected = request.form.get("ticket") or selected
        with db.transaction() as query:
            user, member = membership(query, company)
            row, data = load(query, company, project)
            pending = hold_map(data)
            try:
                rows = filtered(data, filters, pending)
            except Refused:
                abort(400)
            current = next((r for r in rows if r["id"] == selected), None)
            if error and selected in data["tickets"] and not current:
                filters = {}
                rows = filtered(data, filters)
                current = next(r for r in rows if r["id"] == selected)
            if error and error.status == 409 and current and request.form.get("action") == "claim" and current["owner"]:
                error = Refused(f"{current['owner']} already owns {current['id']}. Your claim was skipped.", 409)
            thread = request.args.get("thread")
            if thread and (not current or not current["thread"] or current["thread"]["threadId"] != thread):
                abort(404)
            current = current or (rows[0] if rows else None)
            history = timeline(query, company, project, current["id"], row["revision"]) if current else []
            can_edit = member["role"] != "viewer"
            can_act = can_edit and current and current["owner"] in ("", user["email"], WORKER)
            # Count the same filtered rows that clicking a tab will show.
            shared = {k: v for k, v in filters.items() if k not in ("view", "sprint", "state")}
            counts = {view: len(filtered(data, {**shared, "view": view}, pending)) for view in VIEWS}
            people = assignees(query, company) if member["role"] == "owner" else []
            owners = sorted({t["owner"] for t in data["tickets"].values() if t["owner"]})

            def link(ticket=None, **changes):
                params = {**filters, **changes}
                return url_for("work.board", company=company, project=project, ticket=ticket,
                               _anchor="selection" if ticket else None,
                               **{k: v for k, v in params.items() if v})

            return render_template(
                "work/board.jinja", company=company, user=user, member=member, project=row, board=data,
                current=current, history=history, thread=thread, rows=rows, counts=counts, owners=owners, filters=filters,
                kinds=KINDS, states=STATES, priorities=PRIORITIES, error=error, link=link, worker=WORKER,
                can_edit=can_edit, can_act=can_act, is_owner=member["role"] == "owner",
                active=data["sprints"].get(data["active"]), tickets=data["tickets"],
                can_submit=current and can_submit(current), teammates=[p for p in people if p != user["email"]],
            ), error.status if error else 200

    return bp
