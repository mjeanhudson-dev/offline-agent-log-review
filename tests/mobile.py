"""Run python3 tests/mobile.py with Playwright and Chromium.

Uses synthetic inputs only. Browser emulation tests the chooser event but
cannot control the Android document provider or a vendor's HTML preview.
"""
import gzip
import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
URL = "https://offline.test/index.html"
SECRET = "UNTRUSTED_CANARY_73"
EXAMPLE = (ROOT / "example.jsonl").read_bytes()


def payload(name, data):
    return {"name": name, "mimeType": "application/octet-stream", "buffer": data}


def check_width(page):
    width = page.viewport_size["width"]
    rendered = page.evaluate("document.documentElement.scrollWidth")
    assert rendered <= width + 1, f"Content is {rendered}px wide at {width}px"


def choose(page, selector, files):
    # This tap is important. Direct set_input_files alone can miss a broken picker.
    control = page.locator(selector)
    expect(control).to_be_visible()
    with page.expect_file_chooser() as chooser:
        control.tap()
    chooser.value.set_files(files)
    expect(control).to_be_enabled()


def exported(page):
    expect(page.locator("#total")).to_be_visible()
    with page.expect_download() as event:
        page.locator("#export").tap()
    text = event.value.path().read_text(encoding="utf-8-sig")
    assert SECRET not in text and "Synthetic example" not in text
    assert not re.search(r"[0-9a-f]{64}", text, re.I), "Digest exposed in export"
    summary = json.loads(text)
    assert isinstance(summary, dict)
    return summary


def check_review(page):
    expect(page.locator("#files")).to_have_attribute("multiple", re.compile(".*"))
    check_width(page)
    page.locator("#demo").tap()
    expect(page.locator("#results")).to_be_visible()
    assert exported(page)["files"] >= 1
    page.locator(".entry summary").tap()
    page.locator(".index-action").tap()
    with page.expect_download() as event:
        page.get_by_text("Save record index").tap()
    records = event.value.path().read_text()
    assert len(records.splitlines()) == 6
    assert "tools/call" in records and "example_only" not in records
    assert "Synthetic example" not in records
    page.locator("#clear").tap()

    # The plain and compressed fixtures should count the same records.
    for suffix, data in [("jsonl", EXAMPLE), ("jsongz", gzip.compress(EXAMPLE))]:
        choose(page, "#files", payload(f"{SECRET}.{suffix}", data))
        summary = exported(page)
        assert summary["files"] == summary["parsed"] == 1, summary
        assert summary["rpc_records"] == 4, summary
        assert summary["tool_requests"] == summary["a2a_messages"] == 1, summary
        assert SECRET not in page.locator("body").inner_text()
        check_width(page)
        page.locator("#clear").tap()

    # Exact and normalized export rows stay distinct and private.
    header = "ID,State,StartTime,EndTime,StopTime,duration,workTag,Tags,runAttemptCount,stopReason,Pid/Tid,Temp(℃),totalPSS(MB),CPU(%),msg"
    row = f"{SECRET},END,x,y,,1,TASK_RECOVERY,,0,NOT_STOPPED,0/1,20,10,2,Not compliant"
    csv = "\n".join([header,row,"\ufeff"+row,header,row]).encode()
    choose(page, "#files", payload("history.csv", csv))
    summary = exported(page)
    assert summary["history_unique_per_file"] == 2
    assert summary["history_normalized_unique_per_file"] == 1
    assert summary["history_prefixed_ids"] == 1
    page.locator("#clear").tap()

    # Exercise hostile fields, malformed input, damaged archives and scripts.
    marker = f'<img src="https://invalid.test/{SECRET}" onerror="window.leaked=true">'
    record = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": marker}}
    bad_line = json.dumps(record).encode() + b"\nbroken JSON"
    choose(page, "#files", [
        payload(SECRET + ".old", bad_line),
        payload("broken.gz", gzip.compress(EXAMPLE)[:-5]),
        payload("script.sh", EXAMPLE),
        payload("script.py", EXAMPLE),
        payload("empty.jsonl", b""),
    ])
    summary = exported(page)
    assert summary["files"] == 5, summary
    assert summary["skipped"] >= 1 and summary["inventory_only"] >= 2, summary
    assert summary["partial"] >= 1 and summary["tool_requests"] == 1, summary
    assert SECRET not in page.locator("body").inner_text()
    assert not page.evaluate("Boolean(window.leaked)")
    page.set_viewport_size({"width": 320, "height": 680})
    check_width(page)
    page.locator("#clear").tap()


def check_compare(page):
    page.locator("#tab-compare").tap()
    binary = bytes(range(256)) * 2 + bytes(32)
    for b, verdict in [(binary, "Identical"), (binary[:-1] + b"!", "Different")]:
        choose(page, "#first", payload("one.bin", binary))
        page.locator("#hash-check summary").tap()
        page.locator("#expected").fill(hashlib.sha256(binary).hexdigest())
        expect(page.locator("#match")).to_contain_text("matches")
        page.locator("#expected").fill("0" * 64)
        expect(page.locator("#match")).to_contain_text("different")
        choose(page, "#second", payload("two.bin", b))
        expect(page.locator("#verdict")).to_contain_text(re.compile(verdict, re.I))
        check_width(page)
        page.locator("#clear").tap()
        page.locator("#tab-compare").tap()
    page.locator("#tab-review").tap()
    expect(page.locator("#files")).to_be_visible()


def check_folder(page):
    with tempfile.TemporaryDirectory() as root:
        directory = Path(root) / "nested"
        directory.mkdir()
        (directory / "test.jsonl").write_bytes(EXAMPLE)
        (Path(root) / "test.gz").write_bytes(gzip.compress(EXAMPLE))
        choose(page, "#folder", root)
        summary = exported(page)
        assert summary["parsed"] == 2 and summary["rpc_records"] == 8, summary
        assert (directory / "test.jsonl").read_bytes() == EXAMPLE


def run():
    errors, unexpected = [], []

    def offline(route):
        if route.request.url == URL and route.request.resource_type == "document":
            route.fulfill(content_type="text/html; charset=utf-8", path=ROOT / "index.html")
        else:
            unexpected.append(route.request.url)
            route.abort()

    with sync_playwright() as pw:
        chromium = shutil.which("chromium") or shutil.which("chromium-browser")
        browser = pw.chromium.launch(executable_path=chromium, headless=True)
        try:
            mobile = dict(user_agent=pw.devices["Pixel 5"]["user_agent"],
                          viewport={"width": 360, "height": 800}, is_mobile=True)
            for mode in ["preview", "mobile", "desktop"]:
                context = browser.new_context(
                    **(mobile if mode != "desktop" else {}), has_touch=True,
                    java_script_enabled=mode != "preview", service_workers="block",
                )
                context.route("**/*", offline)
                page = context.new_page()
                page.set_default_timeout(6000)
                page.on("console", lambda m: errors.append(m.text) if m.type in ("warning","error") else None)
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("websocket", lambda ws: unexpected.append(ws.url))
                page.goto(URL)
                context.set_offline(True)
                assert page.url == URL and "File Review" in page.title()
                if mode == "preview":
                    expect(page.locator("#disabled")).to_be_visible()
                    check_width(page)
                elif mode == "mobile":
                    check_review(page)
                    check_compare(page)
                else:
                    check_folder(page)
                context.close()
                assert not errors and not unexpected, (errors, unexpected)
                print(f"PASS {mode}")
        finally:
            browser.close()


if __name__ == "__main__":
    run()
