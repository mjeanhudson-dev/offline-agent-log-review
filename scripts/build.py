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

if __name__ == "__main__":
    build()
