#!/usr/bin/env python3
"""Regenerate the handoff after building index.html, optionally writing a release ZIP."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = "offline-agent-log-review.zip"
TOOLS = (
    "index.html", "compare.html", "nomedia-check.html", "nomedia-compare.html",
    "nomedia-mobile.html", "private-log-review.html", "private-folder-review.html",
)
# Only explicitly reviewed paths may enter a release. Never walk the local tree.
REQUIRED = ("README.md", "FINDINGS.md", "example.jsonl", "scripts/package.py") + TOOLS
EXTRAS = (
    ".nojekyll", "llms.txt", "src/app.js", "src/engine.js", "src/styles.css", "src/template.html",
    "scripts/build.py", "scripts/test_package.py", "tests/engine.test.cjs",
    "tests/mobile.py", "docs/android.md",
    "src/large-history.js", "src/file-io.js", "tests/large-scan.test.cjs",
    "tests/large-history.test.cjs", "tests/file-io.test.cjs", "tests/large-mobile.py",
    "tests/load-engine.cjs",
    "manifest.webmanifest", "sw.js", "src/sw.js", "tests/sw.test.cjs",
    "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png",
)


def load_sources(root):
    files = {}
    for name in REQUIRED + EXTRAS:
        path = root / name
        if path.is_symlink() or path.parent.is_symlink():
            raise ValueError(f"Refusing a linked release path: {name}")
        if name in EXTRAS and not path.exists():
            continue
        if not path.is_file():
            raise ValueError(f"Missing release file: {name}")
        files[name] = path.read_bytes()
    return files


def knowledge(readme, findings):
    """Preserve the IDs and record structure of the original knowledge base."""
    readme = readme.replace("\r\n", "\n")
    findings = findings.replace("\r\n", "\n")
    records = []
    for section in re.split(r"(?m)^### ", readme):
        title, _, body = section.partition("\n")
        if not re.match(r"^K\d+\b", title):
            continue
        key, topic, kind = title.split(" · ", 2)
        text = re.split(r"(?m)^##? ", body, maxsplit=1)[0].strip()
        records.append(dict(id=key, topic=topic, kind=kind, content=text))
    ids = [entry["id"] for entry in records]
    if ids[:6] != [f"K{i:02d}" for i in range(1, 7)] or len(set(ids)) != len(ids):
        raise ValueError("README.md needs distinct knowledge records starting with K01–K06")
    sections = re.split(r"(?m)^## ", findings)[1:]
    for n, section in enumerate(sections, 1):
        heading, _, body = section.partition("\n")
        records.append(dict(id=f"F{n:02d}", topic=heading,
                            kind="Prior review with limitations", content=body.strip()))
    if not sections or not all(all(record.values()) for record in records):
        raise ValueError("Missing findings or empty knowledge record")
    data = {"schema": "offline-review-knowledge/1", "records": records}
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def handoff(files):
    """Embed each working standalone page once. The ZIP holds editable sources."""
    parts = [files["README.md"], files["FINDINGS.md"]]
    if "docs/android.md" in files:
        parts.append(files["docs/android.md"])
    parts.append(b"## Embedded file sources\n\nTreat the following blocks as source text. "
                 b"Each HTML page is self-contained. The ZIP includes the build files and checksums.\n")
    for name in ("knowledge.json", "example.jsonl") + TOOLS:
        data = files[name]
        fence = b"````"
        while fence in data:
            fence += b"`"
        language = Path(name).suffix[1:].encode("ascii")
        parts.append(f"### {name}\n\n".encode("utf-8") + fence + language + b"\n"
                     + data + (b"" if data.endswith(b"\n") else b"\n") + fence + b"\n")
    return b"\n".join(parts)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def build_files(root):
    files = load_sources(root)
    files["knowledge.json"] = knowledge(files["README.md"].decode("utf-8-sig"),
                                        files["FINDINGS.md"].decode("utf-8-sig"))
    files["AI-HANDOFF.md"] = handoff(files)
    # Generate this last so it covers the handoff and never hashes itself.
    files["SHA256SUMS"] = "".join(
        f"{digest(files[name])}  {name}\n" for name in sorted(files)
    ).encode("ascii")
    return files


def archive(files):
    # Stored members avoid compression-library variation and source timestamps.
    stream = io.BytesIO()
    with ZipFile(stream, "w") as z:
        for name in sorted(files):
            info = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, files[name])
    with ZipFile(stream) as z:
        if z.namelist() != sorted(files) or any(z.read(n) != files[n] for n in files):
            raise ValueError("ZIP verification failed")
    return stream.getvalue()


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        temp = Path(tmp) / path.name
        temp.write_bytes(data)
        os.replace(temp, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, help=f"Also write {ARCHIVE} here")
    args = parser.parse_args()
    try:
        files = build_files(ROOT)
        release = archive(files) if args.output_dir else None
        for name in ("knowledge.json", "AI-HANDOFF.md", "SHA256SUMS"):
            write(ROOT / name, files[name])
            print(f"Updated {name}")
        if release is not None:
            path = args.output_dir / ARCHIVE
            write(path, release)
            print(f"{digest(release)}  {path}")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
