"""Film script v1. Only the allowlisted projection leaves the offline reader."""
from collections import Counter
import hashlib
import json
import math
import re

from company.validation import require

ACTIVE = {"queued", "filming", "running"}
COMPLETE = {"filmed", "done", "finished", "checked", "recorded"}
PIN = re.compile(r"[a-f0-9]{40}")
TOKEN = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,139}")
IDENTITY = ("who", "scenario", "sha", "before", "sound", "target", "site", "path")


def token(value, optional=False):
    require(isinstance(value, str) and ((optional and not value) or TOKEN.fullmatch(value)),
            "Use simple identifiers for tickets, scenarios and queue records.")
    return value


def count(value):
    require(type(value) is int and 0 <= value <= 2**53-1, "Invalid count or snapshot number.")
    return value


def seconds(value):
    require(type(value) in (int, float) and 0 <= value <= 10**8 and math.isfinite(value),
            "Invalid segment time.")
    return value


def opaque(value):
    """Paths and URLs are never followed, saved, or returned to a browser."""
    require(isinstance(value, str), "Invalid media reference.")
    if not value or re.fullmatch(r"ref-[a-f0-9]{32}", value):
        return value
    return "ref-" + hashlib.sha256(value.replace("\\", "/").encode()).hexdigest()[:32]


def records(data, key):
    rows = data.get(key, [])
    require(isinstance(rows, list) and len(rows) <= 2000 and all(isinstance(x, dict) for x in rows),
            "Expected a list of film records.")
    return rows


def target(row):
    if row.get("target"):
        return token(row["target"])
    name = row["who"].upper()
    if "sv2d" in row["scenario"].lower() or name.startswith("SV2D"):
        return "sv2d"
    if name.startswith("GE"):
        return "ge"
    if row.get("url"):
        return "web"
    return "svd" if name.startswith("SVD") else "bpd"


def normalize(source):
    require(isinstance(source, dict) and type(source.get("version")) is int and source["version"] == 1,
            "Choose a version 1 film script with a snapshot number.")
    sequence = count(source.get("sequence"))
    require(sequence > 0, "Start with snapshot 1.")
    entries = {}
    for item in records(source, "entries"):
        key = token(item.get("id"))
        require(key not in entries and not key.startswith("draft-"), "A script ID appears twice or is reserved.")
        state = token(item.get("status"))
        require(state in ACTIVE | COMPLETE | {"pending", "failed"}, "Unknown film state. No changes made.")
        scenario = token(item.get("scenario", ""), True)
        site = opaque(item.get("url", ""))
        require(scenario or site, "A scenario or a screen reference is missing.")
        after, before = item.get("sha", ""), item.get("before", "")
        require(all(isinstance(pin, str) and (not pin or PIN.fullmatch(pin)) for pin in (after, before))
                and (after or site) and (not before or before != after), "Check the pinned revisions.")
        require(type(item.get("sound", False)) is bool, "Sound must be true or false.")
        record = dict(id=key, who=token(item.get("who")), scenario=scenario, sha=after, before=before,
                      target=target(item), site=site, path=opaque(item.get("scenario_path", "")),
                      sound=item.get("sound", False), status=state, job=token(item.get("job_id") or "", True),
                      batch=token(item.get("batch_id") or "", True), lane=token(item.get("lane") or "", True),
                      clip=opaque(item.get("clip", "")), reel=opaque(item.get("batch_clip", "")),
                      attempts=max(count(item.get("attempts", 0)), count(item.get("attempt_count", 0))),
                      start=seconds(item["start_s"]) if item.get("start_s") is not None else None)
        if item.get("clip_sha256"):
            digest = item["clip_sha256"]
            require(isinstance(digest, str) and re.fullmatch("[a-f0-9]{64}", digest), "Invalid clip checksum.")
            record["checksum"] = digest
        entries[key] = record
    require(entries, "No shots in this snapshot.")
    seen, reels = set(), set()
    for reel in records(source, "manifests"):
        if "entries" not in reel and "ticket" in reel:  # Single Deck delivery.
            row = entries.get(token(reel.get("id")))
            require(row and row.get("checksum") and row["checksum"] == reel.get("sha256")
                    and (row["who"], row["sha"]) == (reel["ticket"], reel.get("sha")),
                    "The Deck manifest does not match its checked clip.")
            row["deck"] = True
            continue
        batch = token(reel.get("batch_id"))
        ref = opaque(reel.get("clip", ""))
        require(ref and batch not in reels, "Missing or repeated reel.")
        reels.add(batch)
        for field in ("entries", "failed"):
            for segment in records(reel, field):
                key = token(segment.get("id"))
                row = entries.get(key)
                require(row and key not in seen and row["batch"] == batch and
                        all(row[k] == segment.get(k) for k in ("who", "scenario")),
                        "A manifest row is missing, duplicated or belongs to another batch.")
                seen.add(key)
                if field == "failed":
                    # The queue can reserve a new attempt after the reel closed.
                    row["failedInReel"] = batch
                    continue
                start = seconds(segment.get("start_s"))
                clip = opaque(segment.get("clip", ""))
                require(row["status"] in COMPLETE and all(row[k] == segment.get(k) for k in ("sha", "before"))
                        and row["sound"] == segment.get("sound", False) and row["start"] in (None, start)
                        and row["reel"] in ("", ref) and row["clip"] in ("", clip),
                        "A reel disagrees with the shot, revision, clip or time. Check the source copy.")
                row.update(start=start, duration=seconds(segment.get("clip_s")), reel=ref, clip=clip)
                if "sha256" in reel:
                    digest = reel["sha256"]
                    require(isinstance(digest, str) and re.fullmatch("[a-f0-9]{64}", digest), "Invalid reel checksum.")
                    row["reelChecksum"] = digest
    require(all(not r["reel"] or r.get("duration") is not None for r in entries.values()),
            "Include the matching manifest for each batch clip.")
    return sequence, entries


def receipt(rows):
    records = list(rows)
    return dict(total=len(records), ids=[r["id"] for r in records],
                states=dict(Counter(r["status"] for r in records)),
                reservations=[dict(id=r["id"], job=r["job"], batch=r["batch"], lane=r["lane"])
                              for r in records if r["status"] in ACTIVE],
                clips=sorted({r["clip"] for r in records if r["clip"]}),
                reels=sorted({r["reel"] for r in records if r["reel"]}),
                segments=sum("duration" in r for r in records),
                earlierFailures=sum("failedInReel" in r for r in records))


def sanitize(script, manifests, sequence):
    """Build a portable input. Strip notes, threads, failures and machine locations."""
    require(isinstance(script, dict), "Expected a film-script copy.")
    result = {"version": 1, "sequence": sequence, "entries": [], "manifests": []}
    for row in records(script, "entries"):
        entry = {k: row[k] for k in ("id", "who", "status", "scenario", "sha", "before", "sound",
                 "batch_id", "lane", "job_id", "attempts", "attempt_count", "start_s", "clip_sha256") if k in row}
        entry["target"] = target(row)
        for field in ("clip", "batch_clip", "url", "scenario_path"):
            if row.get(field):
                entry[field] = opaque(row[field])
        result["entries"].append(entry)
    for reel in manifests:
        doc = {k: reel[k] for k in ("batch_id", "sha256", "id", "ticket", "sha") if k in reel}
        if "entries" in reel:
            doc["clip"] = opaque(reel.get("clip", ""))
            for field in ("entries", "failed"):
                doc[field] = [{**{k: r[k] for k in ("id", "who", "scenario", "before", "sha", "sound",
                               "start_s", "clip_s") if k in r}, "clip": opaque(r.get("clip", ""))}
                              for r in records(reel, field)]
        result["manifests"].append(doc)
    normalize(result)
    return result


if __name__ == "__main__":
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Read explicit offline copies. Write sanitized JSON to stdout.")
    parser.add_argument("script", type=Path)
    parser.add_argument("manifests", type=Path, nargs="*")
    parser.add_argument("--sequence", type=int, required=True)
    args = parser.parse_args()
    print(json.dumps(sanitize(json.loads(args.script.read_text(encoding="utf-8-sig")),
                              [json.loads(p.read_text(encoding="utf-8-sig")) for p in args.manifests],
                              args.sequence)))
