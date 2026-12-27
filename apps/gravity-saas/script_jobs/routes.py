"""Same commands in the isolated launcher and the authenticated company extension."""
import json
from pathlib import Path
import sqlite3

from company.store import Database
from company.validation import Refused, require
from .model import SCHEMA, workspace

FILES = {"screen.js": "text/javascript", "frames.js": "text/javascript", "studio.css": "text/css"}
PATHS = {"/api/script-jobs/blank": "blank", "/api/script-jobs/atlas": "atlas",
         "/api/script-jobs/notes": "notes"}


def sources(query, company):
    row = query("SELECT content FROM campaign_boards WHERE company=?", (company,)).fetchone()
    return {s["id"]: {k: s[k] for k in ("id", "version", "campaign", "campaignVersion", "title")}
            for campaign in (json.loads(row["content"])["campaigns"] if row else [])
            for s in campaign["sources"]}


def preview(handler, write=False):
    store = handler.server.store
    project = PATHS[handler.path]
    try:
        cmd = None
        if write:
            require(handler.headers.get("Origin") == "http://" + handler.server.authority,
                    "Unexpected origin.", 403)
            size = int(handler.headers.get("Content-Length", "0"))
            require(handler.headers.get("Content-Type") == "application/json" and 0 < size <= 262144,
                    "Choose a sanitized copy under 256 KB.")
            cmd = json.loads(handler.rfile.read(size))
            require(isinstance(cmd, dict), "Invalid command.")
        store.check_location()
        path = store.directory / "script-jobs.sqlite"
        if path.is_symlink():
            raise OSError
        store.directory.mkdir(parents=True, exist_ok=True)
        tickets = {"W-1": {"title": "Guide the night crossing", "state": "review"},
                   "W-2": {"title": "Find the harbour light", "state": "review"}}
        catalog = {}
        campaigns = store.directory / "campaigns.sqlite"
        if campaigns.is_file() and not campaigns.is_symlink():
            with Database(campaigns, local=True).transaction() as query:
                if query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='campaign_boards'").fetchone():
                    catalog = sources(query, "blank" if project == "blank" else "fictional")
        with Database(path, local=True).transaction() as query:
            query(SCHEMA)
            data = workspace(query, "preview", project, "owner", tickets, cmd, catalog)
        handler.reply(200, data)
    except Refused as exc:
        handler.reply(exc.status, {"error": str(exc)})
    except (ValueError, RecursionError):
        handler.reply(400, {"error": "Unreadable command. Check the input and try again."})
    except (OSError, sqlite3.Error):
        handler.reply(503, {"error": "Script Jobs storage unavailable. Check the preview folder."})


def company_extension(db, membership):
    from flask import Blueprint, abort, current_app, redirect, render_template, request, send_file, url_for
    from company.work import board_list, load
    from company.work.model import hold_map

    bp = Blueprint("studio", __name__, template_folder="templates")

    @bp.get("/script_jobs/<asset>")
    def asset(asset):
        if asset not in FILES:
            abort(404)
        return send_file(Path(__file__).with_name(asset), mimetype=FILES[asset])

    @bp.get("/companies/<company>/script-jobs")
    @bp.get("/companies/<company>/script-jobs/<project>")
    def studio(company, project=None):
        with db.transaction() as query:
            _, member = membership(query, company)
            projects = board_list(query, company)
            if not projects and not project:
                return redirect(url_for("work.projects", company=company))
            row, work = load(query, company, project or projects[0]["id"])
            ticket = request.args.get("ticket", "")
            if ticket and ticket not in work["tickets"]:
                abort(404)
            return render_template("script_jobs.html", company=company, member=member, project=row,
                                   projects=projects, marketing="marketing" in current_app.view_functions,
                                   ticket=ticket)

    @bp.route("/companies/<company>/script-jobs/<project>/data", methods=["GET", "POST"])
    def data(company, project):
        try:
            with db.transaction() as query:
                _, member = membership(query, company)
                _, board = load(query, company, project)
                holds = hold_map(board)
                tickets = {key: dict(title=t["title"], state=t["state"], holds=holds[key],
                                     url=url_for("work.board", company=company, project=project,
                                                 ticket=key, _anchor="selection"))
                           for key, t in board["tickets"].items()}
                for key, t in board["tickets"].items():
                    if shoot := t.get("production"):
                        tickets[key]["shoot"] = {"id": shoot["id"], "version": shoot["version"],
                            "url": url_for("content.index", company=company, project=project, view="todo",
                                           plan=shoot["plan"], shoot=shoot["number"], _anchor="shoot")}
                cmd = None
                if request.method == "POST":
                    payload = request.files.get("command")
                    require(payload is not None, "Missing Script Jobs command.")
                    raw = payload.read(262145)
                    require(len(raw) <= 262144, "Choose a sanitized copy under 256 KB.", 413)
                    cmd = json.loads(raw)
                    require(isinstance(cmd, dict), "Invalid command.")
                catalog = sources(query, company) if "campaign_data" in current_app.view_functions else {}
                return workspace(query, company, project, member["role"], tickets, cmd, catalog)
        except Refused as exc:
            return {"error": str(exc)}, exc.status
        except (ValueError, RecursionError):
            return {"error": "Unreadable command. Check the input and try again."}, 400

    return bp
