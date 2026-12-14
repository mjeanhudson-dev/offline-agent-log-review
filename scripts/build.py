"""Build a standalone web page using only the Python standard library."""
from pathlib import Path
import base64
import hashlib
import json

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
def read(name):
    return (SRC / name).read_text(encoding="utf-8").strip()

def csp(data):
    return "'sha256-" + base64.b64encode(hashlib.sha256(data.encode()).digest()).decode() + "'"

def build():
    css = read("styles.css")
    js = read("engine.js") + "\n" + read("app.js")
    for token, name in [("/*FILE_IO*/", "file-io.js"), ("/*LARGE_HISTORY*/", "large-history.js")]:
        assert js.count(token) == 1
        js = js.replace(token, read(name))
    sample = (ROOT / "example.jsonl").read_text(encoding="utf-8")
    js = js.replace("/*FIXTURE*/", json.dumps(sample).replace("<", r"\u003c"))
    if "</script" in js.lower() or "</style" in css.lower():
        raise ValueError("Unexpected inline closing tag")
    html = read("template.html")
    for token, value in [("STYLE_HASH", csp(css)), ("SCRIPT_HASH", csp(js)), ("STYLE_SOURCE", css), ("SCRIPT_SOURCE", js)]:
        assert html.count(token) == 1
        html = html.replace(token, value)
    (ROOT / "index.html").write_bytes((html+"\n").encode("utf-8"))
    # Offline copy for the installed app. The version changes whenever a cached file changes,
    # so phones pick up a new release the next time the app is online.
    cached = ["index.html", "compare.html", "nomedia-check.html", "nomedia-compare.html",
              "nomedia-mobile.html", "private-log-review.html", "private-folder-review.html",
              "example.jsonl", "manifest.webmanifest",
              "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png"]
    version = hashlib.sha256(b"".join(hashlib.sha256((ROOT / n).read_bytes()).digest() for n in cached)).hexdigest()[:16]
    sw = read("sw.js")
    for token, value in [("CACHE_VERSION", version), ("CACHE_FILES", json.dumps(["./"] + ["./" + n for n in cached]))]:
        assert sw.count(token) == 1
        sw = sw.replace(token, value)
    (ROOT / "sw.js").write_bytes((sw + "\n").encode("utf-8"))

if __name__ == "__main__":
    build()
