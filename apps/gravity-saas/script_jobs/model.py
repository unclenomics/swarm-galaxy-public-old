"""Project-scoped editorial history and a fenced rehearsal. No recorder or queue I/O."""
import json
from uuid import uuid4

from company.validation import Refused, require
from .importer import ACTIVE, COMPLETE, IDENTITY, PIN, normalize, receipt, token

SCHEMA = """CREATE TABLE IF NOT EXISTS script_boards (
    company TEXT NOT NULL, project TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY(company, project)
)"""
LEGACY, STUDIO = "Film script", "Script Jobs"


def empty():
    return dict(writer=LEGACY, sequence=0, source={}, order=[], shots={}, events=[])


def text(data, key, limit=500, optional=False):
    value = data.get(key, "")
    require(isinstance(value, str) and (optional or value.strip()) and len(value) <= limit
            and all(c.isprintable() or c in "\r\n\t" for c in value),
            f"Check {key}. Use plain text up to {limit} characters.")
    return value.strip()


def direction(data):
    duration = data.get("seconds")
    require(type(duration) is int and 1 <= duration <= 600, "Use a duration from 1 to 600 seconds.")
    return dict(title=text(data, "title", 88), camera=text(data, "camera", 100), seconds=duration,
                script=text(data, "script", 1500), voice=text(data, "voice", optional=True),
                sound=text(data, "sound", optional=True), references=text(data, "references", optional=True))


def disposition(row):
    if row["status"] in ACTIVE:
        return "Reserved"
    if row["status"] in COMPLETE or row["clip"] or row["reel"]:
        return "Ready" if row["status"] in {"filmed", "finished", "done", "checked"} and (
            row["clip"] or row["reel"]) else "Check clip"
    return "Failed" if row["status"] == "failed" else "Pending"


def new_shot(row, edit=None):
    return dict(input=row, state=disposition(row), marketing=False, rights="", notes="", takes=[],
                edit=edit or dict(title=row["scenario"].replace("_", " ").capitalize() or "Screen tour",
                                  camera="Wide · locked", seconds=8, script="", voice="",
                                  sound="Capture game audio" if row["sound"] else "", references=""))


def setup(row):
    if row["site"]:
        return row["target"], row["site"]
    return row["target"], row["sha"], row["before"], row["scenario"], row["sound"]


def duplicates(board):
    # The original queue deduplicates URL targets by screen, game shots by their pinned inputs.
    groups = {}
    priority = {"Ready": 0, "Check clip": 1, "Reserved": 2, "Simulating": 3, "Pending": 4, "Failed": 5}
    for key, shot in board["shots"].items():
        groups.setdefault(setup(shot["input"]), []).append(key)
    result = {}
    for keys in groups.values():
        winner = min(keys, key=lambda k: priority[board["shots"][k]["state"]])
        result.update({k: winner for k in keys if k != winner})
    return result


def ingest(board, payload):
    sequence, incoming = normalize(payload)
    if sequence == board["sequence"] and board["source"] == incoming:
        return "Already imported. All IDs, reservations and clips match.", False
    require(board["writer"] == LEGACY, "Return control to Film script before importing another snapshot.", 409)
    require(sequence > board["sequence"], "This snapshot is stale or conflicts with a previous import.", 409)
    require(board["source"].keys() <= incoming.keys(), "Some original IDs are missing. Use a full snapshot.", 409)
    for key, row in incoming.items():
        prev = board["source"].get(key)
        if not prev:
            board["order"].append(key)
            board["shots"][key] = new_shot(row)
        elif row != prev:
            require(all(row[f] == prev[f] for f in IDENTITY), "An original ID changed its pinned inputs.", 409)
            require(not any(prev.get(k) and row.get(k) != prev[k] for k in ("clip", "reel", "checksum", "reelChecksum"))
                    and not (prev["status"] in COMPLETE and row["status"] not in COMPLETE),
                    "A previous recording is missing or changed. Reconcile the copy first.", 409)
            shot = board["shots"][key]
            require(not shot["takes"], "A simulated take also exists for this ID. Reconcile before replacing it.", 409)
            shot.update(input=row, state=disposition(row), marketing=False, rights="")
    board.update(sequence=sequence, source=incoming)
    return f"Snapshot {sequence} reconciled. {len(incoming)} original IDs matched.", True


def ready_request(row):
    return {"scenario": row["scenario"], "revision": row["sha"], "baseRevision": row["before"]}


def schedule(board, cmd, tickets):
    require(board["writer"] == STUDIO, "Transfer the rehearsal to Script Jobs first.", 409)
    ids = cmd.get("ids")
    require(isinstance(ids, list) and 1 <= len(ids) <= 50 and all(isinstance(k, str) for k in ids)
            and len(set(ids)) == len(ids), "Choose one to 50 different shots.")
    repeated = duplicates(board)
    batch = "sim-" + uuid4().hex[:10]
    for key in ids:
        shot = board["shots"].get(key)
        require(shot and key not in repeated, "Duplicate setup. Use the original shot.", 409)
        row = shot["input"]
        linked = tickets.get(shot.get("linked") or row["who"], {})
        require(not linked.get("holds") and linked.get("state") != "paused",
                "The linked ticket is on hold. Check its work board before reserving this shot.", 409)
        require(shot["state"] == ("Failed" if cmd["action"] == "retry" else "Pending"),
                "This take is already reserved or has a result.", 409)
        require(row["scenario"] and row["sha"], "This screen has no pinned scenario. Keep its original reservation.")
        if cmd["action"] == "retry":
            require(len(ids) == 1 and cmd.get("request") == ready_request(row),
                    "Retry one shot with its original pins.")
    for key in ids:
        shot = board["shots"][key]
        shot["takes"].append(dict(id="take-" + uuid4().hex[:12], batch=batch, state="queued",
                                  request=ready_request(shot["input"]), edit=shot["edit"]))
        shot.update(state="Simulating", marketing=False, rights="")
    return f"Reserved {len(ids)} simulated take(s) in {batch}. No recording started."


def apply(board, cmd, role, tickets, sources):
    action = cmd.get("action")
    require(role in ("owner", "operator"), "Read-only workspace.", 403)
    if action in ("import", "handoff", "rights", "link"):
        require(role == "owner", "Only an owner can do that.", 403)
    if action == "import":
        return ingest(board, cmd.get("snapshot"))
    if action == "handoff":
        target = STUDIO if board["writer"] == LEGACY else LEGACY
        require(cmd.get("to") == target, "Control has already changed.", 409)
        require(not any(s["state"] in ("Reserved", "Simulating") for s in board["shots"].values()),
                "Finish outstanding reservations before switching writers. No control changed.", 409)
        board["writer"] = target
        return f"{target} holds the only rehearsal writer. The real queue is unchanged.", True
    if action in ("retry", "batch"):
        return schedule(board, cmd, tickets), True
    if action == "create":
        ticket = token(cmd.get("ticket"))
        require(ticket in tickets, "Choose a ticket in this project.")
        sha, before = cmd.get("sha"), cmd.get("before", "")
        require(isinstance(sha, str) and PIN.fullmatch(sha) and isinstance(before, str)
                and (not before or PIN.fullmatch(before) and before != sha), "Use distinct 40-character revisions.")
        key = "draft-" + uuid4().hex[:12]
        row = dict(id=key, who=ticket, sha=sha, before=before, scenario=token(cmd.get("scenario")),
                   site="", path="", target=token(cmd.get("target", "bpd")), sound=cmd.get("audio") is True,
                   clip="", reel="", status="pending", job="", batch="", attempts=0, lane="")
        require(not any(setup(s["input"]) == setup(row) for s in board["shots"].values()),
                "That setup is already on the storyboard.", 409)
        board["shots"][key] = new_shot(row, direction(cmd))
        board["order"].append(key)
        return "Shot added to the storyboard.", True
    key = token(cmd.get("id"))
    shot = board["shots"].get(key)
    require(shot, "Unknown shot.", 404)
    if action == "link":
        ticket = token(cmd.get("ticket"), True)
        require(shot["input"]["who"] not in tickets and (not ticket or ticket in tickets),
                "Select an original review from this project.")
        shot["linked"] = ticket
        return "Project link saved. The original ID is unchanged.", True
    if action == "finish":
        require(board["writer"] == STUDIO and shot["state"] == "Simulating"
                and cmd.get("take") == shot["takes"][-1]["id"], "This reservation has already ended.", 409)
        take = shot["takes"][-1]
        take.update(state="ready", artifact="fixture-" + take["id"])
        shot["state"] = "Ready"
        return "Simulated take ready. Its script and ticket are saved together.", True
    if action == "edit":
        edit = direction(cmd)
        source = cmd.get("source", "")
        require(not source or isinstance(source, str) and source in sources, "Choose a current campaign shoot.")
        if source:
            edit["source"] = sources[source]
        elif "source" not in cmd and "source" in shot["edit"]:
            edit["source"] = shot["edit"]["source"]
        if edit != shot["edit"]:
            shot.update(edit=edit, marketing=False, rights="")
        return "Storyboard saved. Previous takes keep their original direction.", True
    if action == "move":
        index = board["order"].index(key)
        offset = cmd.get("offset")
        require(offset in (-1, 1) and type(offset) is int and 0 <= index+offset < len(board["order"]),
                "This shot is already at the edge.")
        board["order"].insert(index+offset, board["order"].pop(index))
        return "Shot order saved.", True
    if action == "note":
        shot["notes"] = text(cmd, "notes", 1200, optional=True)
        return "Review notes saved.", True
    if action == "rights":
        rights = text(cmd, "rights", optional=True)
        require(not rights or (shot["state"] == "Ready" and not shot["takes"] and
                shot["input"]["status"] in ("checked", "filmed") and shot["input"]["clip"]),
                "Only a checked original clip can be considered for marketing.")
        shot.update(marketing=bool(rights), rights=rights)
        return ("Eligible for marketing review. Nothing was published." if rights else "Returned to private QA."), True
    raise Refused("Unknown Script Jobs command.")


def workspace(query, company, project, role, tickets, cmd=None, sources=None):
    row = query("SELECT revision,data FROM script_boards WHERE company=? AND project=?", (company, project)).fetchone()
    revision, board = (row["revision"], json.loads(row["data"])) if row else (0, empty())
    message = ""
    conflict = "Someone saved a newer version. Reload before trying again."
    if cmd is not None:
        require(isinstance(cmd, dict), "Invalid command.")
        require(type(cmd.get("revision")) is int and revision == cmd["revision"], conflict, 409)
        message, changed = apply(board, cmd, role, tickets, sources or {})
        if changed:
            board["events"] = (board["events"] + [dict(revision=revision+1, writer=board["writer"],
                                                      action=cmd["action"], message=message)])[-50:]
            encoded = json.dumps(board)
            if row:
                changed = query("""UPDATE script_boards SET data=?,revision=revision+1
                                WHERE company=? AND project=? AND revision=?""", (encoded, company, project, revision))
            else:
                changed = query("""INSERT INTO script_boards(company,project,revision,data)
                                   VALUES (?,?,1,?) ON CONFLICT DO NOTHING""", (company, project, encoded))
            require(changed.rowcount == 1, conflict, 409)
            revision += 1
    return {**{k: v for k, v in board.items() if k != "source"}, "revision": revision, "role": role,
            "message": message, "tickets": tickets, "sources": sources or {}, "duplicates": duplicates(board),
            "receipt": receipt(board["source"].values())}
