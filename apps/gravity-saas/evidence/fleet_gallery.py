"""From apps/gravity-saas run python -B -m evidence.fleet_gallery --out NEW_DIRECTORY [--record]."""

import argparse
from contextlib import contextmanager
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory
from threading import Thread
from time import sleep

from playwright.sync_api import expect, sync_playwright
from werkzeug.serving import make_server, WSGIRequestHandler

from company.app import create_app, DEMO_ACCOUNTS
from company.identity import LocalIdentity
from company.store import create_company, Database

SIZE = {"width": 1440, "height": 1000}


class QuietHandler(WSGIRequestHandler):
    def log_request(self, *args, **kwargs):
        pass


@contextmanager
def disposable_company():
    with TemporaryDirectory() as folder:
        db = Database(Path(folder) / "gallery.sqlite", local=True)
        db.migrate()
        create_company(db, "Alder Works", "owner@alder.example")
        with make_server("127.0.0.1", 0, lambda env, respond: app(env, respond),
                         request_handler=QuietHandler) as server:
            origin = f"http://127.0.0.1:{server.server_port}"
            app = create_app(db, LocalIdentity(DEMO_ACCOUNTS), origin, secrets.token_hex(32), local=True)
            thread = Thread(target=server.serve_forever)
            thread.start()
            try:
                yield origin
            finally:
                server.shutdown()
                thread.join()


def local_page(context, origin):
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin + "/")
                  else route.abort())
    page = context.new_page()
    page.set_default_timeout(6000)
    return page


def sign_in(browser, origin):
    context = browser.new_context(viewport=SIZE)
    try:
        page = local_page(context, origin)
        page.goto(origin)
        page.get_by_label("Work email").fill("owner@alder.example")
        page.get_by_role("button", name="Request sign-in code").click()
        page.get_by_label("Sign-in code").fill("024680")
        page.get_by_role("button", name="Sign in", exact=True).click()
        page.get_by_role("button", name="Accept invitation").click()
        page.get_by_role("link", name="Fleet", exact=True).click()
        page.get_by_role("button", name="Load test fleet").click()
        expect(page.get_by_text("Studio desktop · Slot 1")).to_be_visible()
        return page.url, context.storage_state()
    finally:
        context.close()


def check_layout(page):
    expect(page.get_by_text("Simulation · No real devices")).to_be_visible()
    expect(page.get_by_role("alert")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow"


def gallery(browser, origin, out, record):
    url, state = sign_in(browser, origin)
    video = dict(record_video_dir=out, record_video_size=SIZE) if record else {}
    context = browser.new_context(viewport=SIZE, storage_state=state, **video)
    page = local_page(context, origin)

    def capture(name):
        check_layout(page)
        page.screenshot(path=out / (name + ".png"), full_page=True)
        if record:
            sleep(1.8)  # Hold only for the audience, never for synchronization.

    def press(name):
        page.get_by_role("button", name=name, exact=True).click()

    def request(name):
        page.get_by_role("link", name="Test placement").click()
        page.get_by_label("Work name").fill(name)
        page.get_by_label("Worker pool").fill("Studio")
        page.get_by_label("Capabilities").fill("Video")
        press("Place request")

    try:
        page.goto(url)
        expect(page.locator(".machine")).to_have_count(4)
        capture("01-fleet")
        page.get_by_role("link", name="Edit Modular PC").click()
        page.get_by_label("RAM limit (GB)", exact=True).fill("20")
        page.get_by_label("Warm folders").fill("Assets, Footage")
        capture("02-custom-limits")
        press("Save machine")
        page.reload()
        expect(page.get_by_text("0 / 20 GB")).to_be_visible()
        page.get_by_role("button", name="Turn off slot 1 on Studio desktop").click()
        expect(page.get_by_text("1 · Draining")).to_be_visible()
        expect(page.get_by_text("Studio desktop · Slot 1")).to_be_visible()
        capture("03-draining")
        request("Review export")
        expect(page.get_by_text("Travel laptop · Slot 1")).to_be_visible()
        capture("04-rerouted")
        press("Disconnect · Travel laptop")
        press("Simulate low RAM · Modular PC")
        request("Preview cut")
        waiting = page.get_by_role("region", name="Queue")
        for reason in ("Low memory", "Disconnected", "All slots off", "Reserved for a person"):
            expect(waiting.get_by_text(reason)).to_be_visible()
        expect(page.locator(".location")).to_have_count(2)
        capture("05-queue")
        page.get_by_role("article", name="Color pass").get_by_role("button", name="Simulate expiry").click()
        expect(waiting.get_by_text("Color pass")).to_be_visible()
        expect(page.get_by_text("Expired · recovered")).to_have_count(1)
        capture("06-expired")
        press("Restore RAM · Modular PC")
        expect(page.get_by_text("Modular PC · Slot 1")).to_be_visible()
        expect(page.get_by_text("Travel laptop · Slot 1")).to_be_visible()
        press("Check leases")
        expect(page.get_by_text("Expired · recovered")).to_have_count(1)
        expect(waiting.get_by_text("Preview cut")).to_be_visible()
        if record:
            page.get_by_role("region", name="Lease history").scroll_into_view_if_needed()
        capture("07-recovered-once")
        page.get_by_role("button", name="Turn on slot 1 on Studio desktop").click()
        expect(waiting.get_by_text("No work waiting.")).to_be_visible()
        expect(page.locator(".location")).to_have_count(3)
        capture("08-resumed")
        state = context.storage_state()
    finally:
        context.close()  # Flush the recording before reading or renaming it.
    if record:
        page.video.path().rename(out / "fleet.webm")

    for name, width, height, scale in (("09-compact", 390, 844, 1), ("10-detail", 900, 760, 1.6)):
        context = browser.new_context(viewport={"width": width, "height": height},
                                      storage_state=state, device_scale_factor=scale)
        try:
            page = local_page(context, origin)
            page.goto(url)
            check_layout(page)
            page.screenshot(path=out / (name + ".png"), full_page=name == "09-compact")
            page.get_by_role("link", name="Edit Modular PC").click()
            expect(page.get_by_label("Warm folders")).to_have_value("Assets, Footage")
            check_layout(page)
        finally:
            context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="New folder outside the checkout")
    parser.add_argument("--channel", choices=("chrome", "msedge"), help="Use an installed browser")
    parser.add_argument("--record", action="store_true", help="Also capture a 1440 × 1000 WebM")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with disposable_company() as origin, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=args.channel)
        try:
            gallery(browser, origin, out, args.record)
        finally:
            browser.close()
    print(f"Fleet gallery passed. Saved to {out}")


if __name__ == "__main__":
    main()
