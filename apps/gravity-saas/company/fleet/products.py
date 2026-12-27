"""Owner-only draft suggestions from the optional GE-126 product settings table."""

import json


def presets(query, company, *, local):
    exists = ("SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_settings'"
              if local else "SELECT 1 WHERE to_regclass('product_settings') IS NOT NULL")
    if not query(exists).fetchone():
        return []
    items = []
    for row in query("SELECT id,settings FROM product_settings WHERE company=? ORDER BY id", (company,)):
        data = json.loads(row["settings"])
        for machine in data["machines"]:
            key = machine["id"]
            selected = {env["overridePool"] or env["pool"] for env in data["environments"]
                        if env["machine"] == key}
            pools = [pool for pool in data["pools"] if pool["id"] in selected]
            bound = {binding["alias"] for binding in data["bindings"]
                     if binding["machine"] == key and binding["path"]}
            # Copy only aliases with a binding on this machine. Host paths stay in Product setup.
            items.append({
                "source": f"{row['id']}-{key}",
                "product": data["name"], "name": machine["name"],
                "pools": [p["name"] for p in pools],
                "slots": max((p["slots"] for p in pools), default=1),
                "folders": [a["name"] for a in data["aliases"] if a["id"] in bound],
            })
    return items
