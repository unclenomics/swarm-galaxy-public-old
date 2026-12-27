"""Company workspace extension for simulated inventory and placement."""

from datetime import datetime, timezone
from pathlib import Path

from flask import abort, flash, redirect, render_template, request, send_file, url_for

from company.store import new_id
from .fixtures import load_demo
from .model import Conflict, KINDS, LEASE_MINUTES
from .products import presets
from .scheduler import Fleet


def utc(stamp):
    return datetime.fromtimestamp(stamp, timezone.utc).strftime("%H:%M:%S UTC")


def draft(settings):
    return {k: ", ".join(v) if isinstance(v, list) else v for k, v in settings.items()
            if k != "off"}


def apply(fleet, data, role, local):
    action = data.get("action")
    if role == "viewer" or (action in ("save", "switch", "demo") and role != "owner"):
        abort(403)
    if action in ("demo", "expire") and not local:
        abort(403)
    if action == "demo":
        load_demo(fleet)
        message = "Loaded four example machines and a test request."
    elif action == "save":
        fleet.save(data)
        message = "Machine saved."
    elif action == "switch":
        fleet.switch(data)
        message = "Availability updated. Existing leases stay in place."
    elif action == "submit":
        fleet.submit(data)
        message = "Test request checked."
    elif action == "cancel":
        fleet.cancel(data.get("id"))
        message = "Removed the waiting request."
    elif action in ("finish", "expire", "extend"):
        message = fleet.claim_action(action, data)
    elif action == "check":
        message = "Checked leases and waiting work."
    else:
        abort(400)
    recovered, placed = fleet.reconcile()
    if recovered:
        message += f" Recovered {recovered} expired lease{'s' if recovered != 1 else ''}."
    if placed:
        message += f" Placed {placed} request{'s' if placed != 1 else ''}."
    return message


def register(app, db, membership):
    @app.get("/fleet.css")
    def fleet_style():
        return send_file(Path(__file__).with_name("fleet.css"), mimetype="text/css")

    @app.route("/companies/<company>/fleet", methods=["GET", "POST"])
    def fleet(company):
        form = request.form
        context = dict(view="fleet", company=company, kinds=KINDS, minutes=LEASE_MINUTES, utc=utc)
        try:
            with db.transaction() as query:
                user, member = membership(query, company)
                context.update(user=user, member=member)
                role = member["role"]
                inventory = Fleet(query, company, local=db.local)
                if request.method == "POST":
                    if any(len(form.getlist(k)) != 1 for k in form):
                        abort(400)
                    message = apply(inventory, form, role, db.local)
                elif "edit" in request.args or request.args.get("new") == "machine":
                    if role != "owner":
                        abort(403)
                    if "edit" in request.args:
                        settings = inventory.machine(request.args["edit"])
                    else:
                        settings = dict(id=new_id(), revision=0, slots=1, spare=0, online=True)
                        options = presets(query, company, local=db.local)
                        context.update(options=options)
                        if "source" in request.args:
                            option = next((p for p in options if p["source"] == request.args["source"]), None)
                            if not option:
                                abort(404)
                            settings.update(option)
                    context.update(editor="machine", data=draft(settings))
                elif request.args.get("new") == "work":
                    if role == "viewer":
                        abort(403)
                    context.update(editor="work", data=dict(id=new_id(), ram=4, disk=8),
                                   machines=inventory.machines())
                else:
                    context.update(inventory.overview())
        except LookupError:
            abort(404)
        except ValueError as error:
            if request.method != "POST":
                abort(400)
            status = 409 if isinstance(error, Conflict) else 400
            context.update(error=str(error))
            if form.get("action") in ("save", "submit") and form.get("id") and status == 400:
                context.update(editor="machine" if form["action"] == "save" else "work", data=form.to_dict())
            else:
                context.update(editor="error")
            return render_template("workspace.html", **context), status

        if request.method == "POST":
            flash(message, company)
            return redirect(url_for("fleet", company=company), 303)
        return render_template("workspace.html", **context)
