"""Company extension. The existing app supplies session, membership, origin and CSRF checks."""

from datetime import datetime, timezone
from pathlib import Path

from flask import abort, flash, get_flashed_messages, jsonify, redirect, render_template, request, send_file, url_for

from ..store import new_id
from .bindings import Scope, catalog
from .policy import ACTIONS, ARTIFACTS, ID, INPUTS, ROLES, STAGES, TRIALS
from .policy import Denied, Gate, Result, allowed, audit, lock_company


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%d %b %H:%M:%S UTC")


def state(gate, user, role, selected):
    entries = gate.query("""SELECT id,created,state FROM approval_requests
                            WHERE company=? AND project=? AND environment=? AND action=?
                            ORDER BY created DESC,id DESC LIMIT 12""", gate.scope.key()).fetchall()
    if selected is None and entries:
        selected = entries[0]["id"]
    try:
        gate.available()
        blocked = None
    except Denied as error:
        blocked = str(error)
    model = dict(entries=entries, blocked=blocked, may_request=allowed(role, gate.rule) and not blocked)
    if not selected:
        return model
    try:
        item = gate.lookup(selected)
    except Denied as error:
        model["blocked"] = str(error)
        return model
    try:
        steps = gate.validate(item)
        stopped = None
    except Denied as error:
        steps = gate.steps(item)
        stopped = str(error)
    prior = [step["subject"] for step in steps]
    requester = item["requester"] == user["subject"]
    pending = item["payload"]["steps"][len(steps):]
    model.update(
        item=item, signed=len(steps), stopped=stopped, requester=requester,
        can_sign=not stopped and pending and pending[0] == role and not requester and user["subject"] not in prior,
        can_check=role != "viewer" and (requester or role == "owner"),
        can_revoke=role != "viewer" and item["state"] == "open"
        and (requester or role == "owner" or user["subject"] in prior),
    )
    return model


def register(app, db, membership):
    @app.get("/approvals.css")
    def approval_style():
        return send_file(Path(__file__).with_name("approvals.css"), mimetype="text/css")

    @app.get("/companies/<company>/approvals/export")
    def export_approvals(company):
        with db.transaction() as query:
            _, member = membership(query, company)
            if member["role"] != "owner":
                abort(403)
            response = jsonify({"simulation": True, "version": 1, "events": audit(query, company)})
        response.headers["Content-Disposition"] = 'attachment; filename="approval-audit.json"'
        return response

    @app.get("/companies/<company>/approvals")
    def approvals(company):
        with db.transaction() as query:
            user, member = membership(query, company)
            choices = catalog(query, db, company)
            if not choices or request.args.get("audit"):
                return render_template(
                    "approvals.html", company=company, member=member, user=user, choices=choices,
                    log=audit(query, company, 100) if request.args.get("audit") else None, utc=utc,
                )
            first = choices[0]
            return redirect(url_for("approval_scope", company=company, project=first["project"],
                                    environment=first["environment"], action="build"))

    @app.route("/companies/<company>/approvals/<project>/<int:environment>/<action>", methods=["GET", "POST"])
    def approval_scope(company, project, environment, action):
        if action not in ACTIONS or not ID.fullmatch(project) or not 1 <= environment <= 100_000:
            abort(404)
        with db.transaction() as query:
            if request.method == "POST":
                lock_company(query, db, company)
            user, member = membership(query, company)
            gate = Gate(query, db, Scope(company, project, environment, action))
            if not gate.setup:
                if request.method == "POST":
                    gate.submit(user["subject"], {})
                return render_template("approvals.html", company=company, member=member, user=user,
                                       choices=[], log=None, utc=utc), 409
            role = member["role"]
            selected = request.args.get("receipt")
            edit = request.args.get("edit") == "1"
            result = None
            if request.method == "POST":
                fields = request.form.to_dict()
                fields.pop("csrf", None)
                if request.files or request.args or any(len(values) != 1 for _, values in request.form.lists()):
                    fields = {}
                result = gate.submit(user["subject"], fields)
                if result.ok:
                    flash(result.message, "approval")
                    return redirect(url_for("approval_scope", company=company, project=project,
                                            environment=environment, action=action, receipt=result.receipt or None), 303)
                selected = result.receipt or None
                edit = fields.get("command") == "save" and role == "owner"
            else:
                notices = get_flashed_messages(category_filter=["approval"])
                if notices:
                    result = Result(True, notices[-1])
            if edit and role != "owner":
                abort(403)
            return render_template(
                "approvals.html", member=member, user=user, company=company, gate=gate, setup=gate.setup,
                rule=gate.rule, scope=gate.scope, choices=catalog(query, db, company), edit=edit,
                actions=ACTIONS, roles=ROLES, stages=STAGES, trials=TRIALS, inputs=INPUTS, artifacts=ARTIFACTS,
                nonce=new_id(), result=result, log=None, utc=utc, **state(gate, user, role, selected),
            ), 409 if result and not result.ok else 200
