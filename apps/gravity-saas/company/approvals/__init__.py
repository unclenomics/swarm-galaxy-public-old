"""Company extension. The existing app supplies session, membership, origin and CSRF checks."""

from datetime import datetime, timezone
from pathlib import Path

from flask import abort, current_app, flash, get_flashed_messages, jsonify, redirect, render_template, request, send_file, url_for

from ..store import new_id
from .bindings import Scope, catalog, digest
from .policy import ACTIONS, ARTIFACTS, ID, INPUTS, ROLES, STAGES, TRIALS
from .policy import Denied, Gate, Result, allowed, audit, lock_company


def utc(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%d %b %H:%M:%S UTC")


def navigation(query, company, choices):
    rules = query("""SELECT project,environment,action,paused FROM approval_rules
                     WHERE company=?""", (company,)).fetchall()
    known = {(row["project"], row["environment"], row["action"]): row["paused"] for row in rules}
    projects = {}
    for choice in choices:
        project, environment = choice["project"], choice["environment"]
        group = projects.setdefault(project, {"id": project, "name": choice["name"], "rules": [], "other": []})
        for action in ACTIONS:
            key = project, environment, action
            group["rules" if key in known else "other"].append({
                "href": url_for("approval_scope", company=company, project=project,
                                environment=environment, action=action),
                "label": choice["label"], "action": action, "paused": known.get(key),
                "destination": choice["destination"],
            })
    return list(projects.values())


def activity(query, company, choices):
    labels = {(digest([company, c["project"]])[:12], c["environment"]): f'{c["name"]} · {c["label"]}'
              for c in choices}
    rows = audit(query, company, 100)
    for row in rows:
        row["place"] = labels.get((row["project"], row["environment"]), "Previous project setup")
    # The export retains both sides of a check. Group only adjacent matching worker and user events.
    for i, row in enumerate(rows[:-1]):
        worker = rows[i + 1]
        if (row["event"] == "check" and worker["event"] == "worker" and row.get("receipt")
                and all(row.get(k) == worker.get(k) for k in ("receipt", "project", "reason", "ok"))):
            row["worker_event"] = worker["sequence"]
            worker["paired"] = True
    return [row for row in rows if not row.get("paired")]


def participant(subject, user, company):
    if subject == user["subject"]:
        return "You"
    return current_app.config.get("APPROVAL_NAMES", {}).get(
        subject, "Member " + digest([company, subject])[:8]
    )


def state(gate, user, role, selected):
    entries = gate.query("""SELECT id,created,state,requester FROM approval_requests
                            WHERE company=? AND project=? AND environment=? AND action=?
                            ORDER BY created DESC,id DESC LIMIT 12""", gate.scope.key()).fetchall()
    entries = [dict(row, who=participant(row["requester"], user, gate.scope.company)) for row in entries]
    if selected is None and entries:
        selected = entries[0]["id"]
    try:
        gate.available()
        blocked = None
    except Denied as error:
        blocked = str(error)
    model = dict(entries=entries, blocked=blocked, may_request=allowed(role, gate.rule) and not blocked)
    if not selected:
        if model["may_request"] and STAGES[gate.rule["stages"]]:
            eligible = gate.query("SELECT DISTINCT role FROM members WHERE company=? AND subject<>?",
                                  (gate.scope.company, user["subject"])).fetchall()
            others = {r["role"] for r in eligible}
            model["missing_role"] = next((r for r in STAGES[gate.rule["stages"]] if r not in others), None)
        return model
    try:
        item = gate.lookup(selected)
    except Denied as error:
        model.update(blocked=str(error), missing_request=True)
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
        who=participant(item["requester"], user, gate.scope.company),
        reviewers=[participant(person, user, gate.scope.company) for person in prior],
        same_setup=item["payload"]["setup"] == gate.binding["setup"],
        can_sign=not stopped and bool(pending) and pending[0] == role and not requester and user["subject"] not in prior,
        can_check=role != "viewer" and (requester or role == "owner"),
        can_revoke=role != "viewer" and item["state"] == "open"
        and (requester or role == "owner" or user["subject"] in prior),
    )
    return model


def register(app, db, membership):
    def page(user, member, company, choices, query, **context):
        return render_template(
            "approvals.html", member=member, user=user, company=company,
            identity=user["email"], display_name=app.config.get("APPROVAL_NAMES", {}).get(user["subject"]),
            projects=navigation(query, company, choices), actions=ACTIONS, utc=utc, **context,
        )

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
                log = activity(query, company, choices) if request.args.get("audit") else None
                return page(user, member, company, choices, query, log=log)
            projects = navigation(query, company, choices)
            start = next((r for p in projects for r in p["rules"]), None) or projects[0]["other"][0]
            return redirect(start["href"])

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
                return page(user, member, company, catalog(query, db, company), query, log=None), 409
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
                                            environment=environment, action=action, receipt=result.receipt), 303)
                selected = result.receipt
                edit = fields.get("command") == "save" and role == "owner"
            else:
                notices = get_flashed_messages(category_filter=["approval"])
                if notices:
                    result = Result(True, notices[-1])
            if edit and role != "owner":
                abort(403)
            return page(
                user, member, company, catalog(query, db, company), query, gate=gate, setup=gate.setup,
                rule=gate.rule, scope=gate.scope, edit=edit, roles=ROLES, stages=STAGES,
                trials=TRIALS, inputs=INPUTS, artifacts=ARTIFACTS,
                nonce=new_id(), result=result, log=None, **state(gate, user, role, selected),
            ), 409 if result and not result.ok else 200
