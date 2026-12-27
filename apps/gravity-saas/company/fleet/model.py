"""Inventory and work requirements. Names and aliases are labels, never host paths."""

import re

KINDS = ("Desktop", "Laptop", "Handheld", "Other")
LEASE_MINUTES = 15


class Conflict(ValueError):
    """A draft or lease is out of date."""


def number(value, field, minimum=1, maximum=1_000_000):
    if not re.fullmatch(r"[0-9]{1,12}", value or "") or not minimum <= int(value) <= maximum:
        raise ValueError(f"{field} must be a whole number from {minimum} to {maximum}.")
    return int(value)


def label(value, field, *, required=False):
    if len(value) > 72 or not all(c.isprintable() for c in value):
        raise ValueError(f"{field} must be plain text up to 72 characters.")
    if required and not value.strip():
        raise ValueError(f"Enter a {field.lower()}.")
    return value.strip()


def tags(value, field):
    if not value.strip():
        return []
    items = [label(item, field, required=True) for item in value.split(",")]
    if len(items) > 16 or len(set(item.casefold() for item in items)) != len(items):
        raise ValueError(f"Use up to 16 distinct values for {field.lower()}.")
    return items


def flag(data, key):
    if key in data and data[key] != "yes":
        raise ValueError("Use the checkboxes to change access and availability.")
    return key in data


def requirements(data, *, machine=False):
    return {
        "name": label(data.get("name", ""), "Name", required=True),
        "os": label(data.get("os", ""), "Operating system", required=machine),
        "capabilities": tags(data.get("capabilities", ""), "Capability"),
        "tools": tags(data.get("tools", ""), "Tool"),
        "ram": number(data.get("ram"), "RAM"),
        "disk": number(data.get("disk"), "Disk"),
        "camera": flag(data, "camera"),
    }


def machine_settings(data):
    if data.get("kind") not in KINDS:
        raise ValueError("Choose a machine type.")
    slots = number(data.get("slots"), "Slots", maximum=64)
    pools = tags(data.get("pools", ""), "Pool")
    if not pools:
        raise ValueError("Add at least one worker pool.")
    return {
        **requirements(data, machine=True),
        "kind": data["kind"], "slots": slots, "pools": pools,
        "spare": number(data.get("spare"), "Spare slots", 0, slots),
        "folders": tags(data.get("folders", ""), "Folder alias"),
        "online": flag(data, "online"), "reserved": flag(data, "reserved"),
        "low_memory": flag(data, "low_memory"),
    }


def work_spec(data):
    return {
        **requirements(data),
        "pool": label(data.get("pool", ""), "Pool"),
        "folder": label(data.get("folder", ""), "Folder alias"),
    }


def capacity(machine, active):
    occupied = {job["slot"] for job in active}
    free = [slot for slot in range(1, machine["slots"] + 1)
            if slot not in occupied and slot not in machine["off"]]
    remaining = {key: machine[key] - sum(job[key] for job in active) for key in ("ram", "disk")}
    if not machine["online"]:
        reason = "Disconnected"
    elif machine["reserved"]:
        reason = "Reserved for a person"
    elif machine["low_memory"]:
        reason = "Low memory"
    elif remaining["ram"] <= 0 or remaining["disk"] <= 0:
        reason = "RAM limit reached" if remaining["ram"] <= 0 else "Disk limit reached"
    elif not free:
        reason = "All slots off" if len(machine["off"]) == machine["slots"] else "No free slots"
    elif len(free) <= machine["spare"]:
        reason = "Keeping spare capacity"
    else:
        reason = ""
    return {
        "reason": reason, "remaining": remaining, "occupied": occupied,
        "recording": any(job["camera"] for job in active),
        "held": free[-machine["spare"]:] if machine["spare"] else [],
        "ready": 0 if reason else len(free) - machine["spare"],
        "next_slot": None if reason else free[0],
    }


def blocked(machine, job):
    """Return the first actionable placement constraint on this machine."""
    if machine["reason"]:
        return machine["reason"]
    for key, choices, prefix in (
        ("pool", "pools", "Outside pool"), ("folder", "folders", "Folder not warm"),
        ("capabilities", "capabilities", "Missing capability"), ("tools", "tools", "Missing tool"),
    ):
        available = {item.casefold() for item in machine[choices]}
        needed = job[key] if isinstance(job[key], list) else [job[key]]
        for item in needed:
            if item and item.casefold() not in available:
                return f"{prefix} · {item}"
    if job["os"] and job["os"].casefold() != machine["os"].casefold():
        return f"Needs {job['os']}"
    if job["camera"] and not machine["camera"]:
        return "Camera permission required"
    if job["camera"] and machine["recording"]:
        return "Camera in use"
    for key, resource in (("ram", "RAM"), ("disk", "disk")):
        left = machine["remaining"][key]
        if left < job[key]:
            return f"{left} GB {resource} free · needs {job[key]} GB"
    return ""


def choose(machines, job):
    matches = [m for m in machines if not blocked(m, job)]
    if not matches:
        return None, ""
    if len(matches) == 1:
        return matches[0], "Only eligible machine"
    for metric, reason in (
        (lambda m: m["ready"], "Most ready slots"),
        (lambda m: m["remaining"]["ram"], "Most free RAM"),
        (lambda m: m["remaining"]["disk"], "Most free disk"),
    ):
        best = max(map(metric, matches))
        matches = [m for m in matches if metric(m) == best]
        if len(matches) == 1:
            return matches[0], reason
    return matches[0], "Equal capacity · first by name"
