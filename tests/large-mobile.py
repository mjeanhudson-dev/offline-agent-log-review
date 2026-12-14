"""Run python3 -B tests/large-mobile.py after building index.html.

Use local fixture paths so Chromium reads real files through its file picker.
This tests an emulated Android viewport and desktop Chromium, not a real phone.
"""
import csv
import hashlib
import re
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from mobile import ROOT, URL, check_width, choose, exported


TIMEOUT = 90_000
MIB = 1024 * 1024
SIZE = 33 * MIB
OFFSET = 32 * MIB + 123
LINE_SIZE = 65536
RECORDS = SIZE // LINE_SIZE


def fixture_files(root):
    # Equal-size files with a single different byte after the old cutoff.
    original = root / "first.bin"
    changed = root / "second.bin"
    for path, byte in [(original, b"1"), (changed, b"2")]:
        with path.open("wb") as stream:
            stream.truncate(SIZE)
            stream.seek(OFFSET)
            stream.write(byte)

    # Nonblank JSONL records cross the 32 MiB mark without hitting the row cap.
    log = root / "large.jsonl"
    prefix = b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"pad":"'
    suffix = b'"}}\n'
    line = prefix + b"x" * (LINE_SIZE - len(prefix) - len(suffix)) + suffix
    with log.open("wb") as stream:
        for _ in range(RECORDS):
            stream.write(line)
    assert all(path.stat().st_size == SIZE for path in [original, changed, log])
    return original, changed, log


def sha256(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            h.update(chunk)
    return h.hexdigest()


def exercise(page, original, changed, log):
    limit = page.locator("#file-limit")
    custom = page.locator("#custom-limit")
    expect(limit).to_be_visible()
    expect(limit).to_have_value("32")
    expect(custom).to_be_hidden()
    options = limit.locator("option").evaluate_all("opts => opts.map(o=>o.value)")
    assert {"32", "128", "512", "1024", "4096", "custom"} <= set(options)
    check_width(page)
    choose(page, "#files", [log, original])
    summary = exported(page)
    assert summary["files"] == summary["skipped"] == 2, summary
    assert summary["fingerprinted"] == summary["rpc_records"] == 0, summary
    expect(page.locator("#retry")).to_be_visible()

    page.locator("#tab-compare").tap()
    expect(limit).to_be_visible()
    choose(page, "#first", original)
    expect(page.locator("#info0")).to_contain_text(re.compile(r"32\s*MiB", re.I))
    expect(page.locator("#info0")).to_contain_text("at least 33 MiB")
    expect(page.locator("#verdict")).to_be_hidden()

    limit.select_option("custom")
    expect(custom).to_be_visible()
    for value in ["", "0", "1.5", "1048577"]:
        custom.fill(value)
        assert not custom.evaluate("e => e.checkValidity()"), value
        expect(page.locator("#first")).to_be_disabled()
        expect(page.locator("#second")).to_be_disabled()
    check_width(page)
    page.locator("#tab-review").tap()
    expect(page.locator("#files")).to_be_disabled()
    for value in ["1", "1048576", "33"]:
        custom.fill(value)
        assert custom.evaluate("e => e.checkValidity()"), value
        expect(page.locator("#files")).to_be_enabled()
    check_width(page)

    # Retry both skipped entries at the exact boundary without appending copies.
    page.locator("#retry").tap()
    expect(page.locator("#files")).to_be_enabled()
    expect(page.locator("#retry")).to_be_hidden()
    summary = exported(page)
    assert summary["skipped"] == summary["partial"] == 0, summary
    assert summary["parsed"] == summary["inventory_only"] == 1, summary
    assert summary["files"] == summary["fingerprinted"] == 2, summary
    assert summary["duplicates_included"] == 0, summary
    assert summary["tool_requests"] == summary["rpc_records"] == RECORDS, summary
    for row in page.locator("#results .entry summary").all():
        row.tap()
    expect(page.locator("#results")).to_contain_text(sha256(log))
    expect(page.locator("#results")).to_contain_text(sha256(original))
    page.locator("#clear").tap()
    page.locator("#tab-compare").tap()
    expect(limit).to_have_value("custom")
    expect(custom).to_have_value("33")

    choose(page, "#first", original)
    fingerprint = sha256(original)
    expect(page.locator("#info0")).to_contain_text(fingerprint)
    page.locator("#hash-check summary").tap()
    page.locator("#expected").fill(fingerprint)
    expect(page.locator("#match")).to_contain_text("matches")
    choose(page, "#second", original)
    verdict = page.locator("#verdict")
    expect(verdict).to_contain_text(re.compile("identical", re.I))
    choose(page, "#second", changed)
    expect(page.locator("#info1")).to_contain_text(sha256(changed))
    expect(verdict).to_contain_text(re.compile("different", re.I))
    message = re.sub(r"[,\s\u00a0\u202f]", "", verdict.inner_text())
    assert str(OFFSET) in message or str(OFFSET + 1) in message, message
    check_width(page)

    page.locator("#clear").tap()
    expect(limit).to_have_value("custom")
    expect(custom).to_have_value("33")
    limit.select_option("128")
    expect(custom).to_be_hidden()
    page.locator("#tab-review").tap()
    expect(limit).to_have_value("128")
    page.reload()
    expect(limit).to_have_value("32")
    expect(custom).to_be_hidden()
    expect(page.locator("#total")).to_be_hidden()


def check_retry_and_index(page, log):
    # The default cap stops before the three distinct methods at the tail.
    choose(page, "#files", log)
    summary = exported(page)
    assert summary["files"] == summary["partial"] == 1, summary
    assert summary["rpc_records"] == summary["session_or_ping"] == 100_000, summary
    page.locator("#file-limit").select_option("128")
    page.locator("#retry").tap()
    expect(page.locator("#files")).to_be_enabled()
    expect(page.locator("#retry")).to_be_hidden()
    summary = exported(page)
    assert summary["files"] == summary["parsed"] == summary["fingerprinted"] == 1, summary
    assert summary["partial"] == summary["skipped"] == summary["duplicates_included"] == 0
    assert summary["rpc_records"] == 100_003 and summary["session_or_ping"] == 100_000
    assert summary["tool_requests"] == summary["a2a_messages"] == summary["other_methods"] == 1

    # Indexing should reuse the successful scan's limit even if the UI changed.
    page.locator("#file-limit").select_option("32")
    page.locator("#results .entry summary").tap()
    part = page.locator(".index-part input")
    expect(part).to_have_attribute("max", "2")
    part.fill("2")
    page.locator(".index-action").tap()
    check_width(page)
    with page.expect_download() as event:
        page.get_by_text("Save record index", exact=True).tap()
    assert event.value.suggested_filename.endswith("-part-2.csv")
    with event.value.path().open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.reader(stream))
    assert rows == [
        ["position", "unit", "category", "recognized_method"],
        ["100001", "line", "MCP tool calls", "tools/call"],
        ["100002", "line", "A2A message requests", "message/send"],
        ["100003", "line", "Other methods", ""],
    ], rows[:5]
    page.locator("#clear").tap()


def check_stop(page, batch):
    # Start with a tiny fixture. Several larger files allow a genuine tap
    # without depending on exactly how many files finish before the tap.
    page.locator("#file-limit").select_option("128")
    with page.expect_file_chooser() as chooser:
        page.locator("#files").tap()
    chooser.value.set_files([ROOT / "example.jsonl", *batch])
    expect(page.locator("#progress-text")).to_have_text(re.compile(r"File [2-9] of "))
    page.locator("#stop").tap()
    expect(page.locator("#files")).to_be_enabled()
    expect(page.locator("#progress-box")).to_be_hidden()
    summary = exported(page)
    completed = summary["files"]
    assert 1 <= completed < len(batch) + 1, summary
    expect(page.locator("#notice")).to_contain_text(f"Stopped after {completed} of {len(batch)+1}")
    assert summary["rpc_records"] == 4 + (completed - 1) * 100_003, summary
    assert summary["partial"] == summary["skipped"] == 0
    page.locator("#clear").tap()


def long_logs(directory):
    body = b'{"jsonrpc":"2.0","id":0,"method":"ping"}\n' * 100_000
    for method in [b"tools/call", b"message/send", b"PRIVATE_METHOD"]:
        body += b'{"jsonrpc":"2.0","id":1,"method":"' + method + b'"}\n'
    paths = [Path(directory) / f"records-{i}.jsonl" for i in range(6)]
    for path in paths:
        path.write_bytes(body)
    return paths


def run():
    expect.set_options(timeout=TIMEOUT)
    errors, unexpected = [], []

    def offline(route):
        if route.request.url == URL and route.request.resource_type == "document":
            route.fulfill(content_type="text/html; charset=utf-8", path=ROOT / "index.html")
        else:
            unexpected.append(route.request.url)
            route.abort()

    with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
        files = fixture_files(Path(directory))
        batch = long_logs(directory)
        chromium = shutil.which("chromium") or shutil.which("chromium-browser")
        browser = pw.chromium.launch(executable_path=chromium, headless=True)
        try:
            android = dict(user_agent=pw.devices["Pixel 5"]["user_agent"],
                           viewport={"width": 360, "height": 800}, is_mobile=True)
            for platform, settings in [("Android emulation", android), ("desktop", {})]:
                context = browser.new_context(**settings, has_touch=True, service_workers="block")
                context.route("**/*", offline)
                context.set_default_timeout(TIMEOUT)
                page = context.new_page()
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("websocket", lambda ws: unexpected.append(ws.url))
                page.goto(URL)
                context.set_offline(True)
                exercise(page, *files)
                check_retry_and_index(page, batch[0])
                check_stop(page, batch)
                context.close()
                assert not errors and not unexpected, (errors, unexpected)
                print(f"PASS {platform} with 33 MiB copies, retries, paged CSV and Stop")
        finally:
            browser.close()


if __name__ == "__main__":
    run()
