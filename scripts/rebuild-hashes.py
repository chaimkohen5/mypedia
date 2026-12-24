#!/usr/bin/env python3
"""Rebuild sync/hashes.json from content/articles/*.md.

hashes.json records, per slug, the title and SHA-256 of the file content as
last exported from the Muse space. Before a later export overwrites a file,
the sync procedure compares the current GitHub file content against this
record: if GitHub's copy differs from the recorded hash (and from the new
export), someone improved the article via commit/PR and the export must stop
for that file until the improvement is imported back into the space.
"""
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTICLES = os.path.join(ROOT, "content", "articles")
OUT = os.path.join(ROOT, "sync", "hashes.json")


def main() -> int:
    records = {}
    titles = {}
    for name in sorted(os.listdir(ARTICLES)):
        if not name.endswith(".md"):
            continue
        slug = name[:-3]
        raw = open(os.path.join(ARTICLES, name), "rb").read()
        m = re.search(rb'^title: ("(?:[^"\\]|\\.)*")', raw, re.M)
        title = json.loads(m.group(1).decode("utf-8")) if m else slug
        if title in titles:
            print(f"DUPLICATE TITLE: {title} in {titles[title]} and {name}", file=sys.stderr)
            return 1
        titles[title] = name
        records[slug] = {"title": title, "sha256": hashlib.sha256(raw).hexdigest()}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(records, fh, ensure_ascii=False, indent=1, sort_keys=True)
        fh.write("\n")
    print(f"hashes.json: {len(records)} articles")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
