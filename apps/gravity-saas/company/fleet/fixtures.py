"""Opt-in examples for the loopback preview only."""

from company.store import new_id
from .model import Conflict


def load_demo(fleet):
    if fleet.machines():
        raise Conflict("The example needs an empty fleet. Your inventory is unchanged.")
    examples = [
        dict(name="Studio desktop", kind="Desktop", os="Windows", pools="Studio, Render",
             slots="1", spare="0", ram="64", disk="512", capabilities="Video, GPU",
             tools="Encoder, Blender", folders="Footage, Assets", camera="yes"),
        dict(name="Travel laptop", kind="Laptop", os="macOS", pools="Studio, Review",
             slots="1", spare="0", ram="32", disk="128", capabilities="Video, Audio",
             tools="Encoder, Editor", folders="Footage"),
        dict(name="Field handheld", kind="Handheld", os="SteamOS", pools="Review",
             slots="1", spare="0", ram="8", disk="32", capabilities="Playback",
             tools="Player", folders="Proxies", reserved="yes"),
        dict(name="Modular PC", kind="Other", os="Linux", pools="Studio, Render",
             slots="2", spare="1", ram="16", disk="96", capabilities="Video, Graphics",
             tools="Encoder, Blender", folders="Assets"),
    ]
    for machine in examples:
        fleet.save(dict(machine, id=new_id(), revision="0", online="yes"))
    fleet.submit(dict(id=new_id(), name="Color pass", ram="8", disk="16",
                      pool="Studio", capabilities="Video", tools="Encoder"))
