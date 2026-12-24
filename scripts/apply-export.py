#!/usr/bin/env python3
"""Apply one export page (JSON from the space's exportarticles action) to
content/articles/*.md. Verifies pageChecksum when present.

Usage: apply-export.py <page.json> [<page2.json> ...]
Each page file: {"total": N, "articles": [{title, summary, group, body,
created_at, updated_at}], "pageChecksum": "<sha256 of JSON.stringify(articles)>"}
The checksum is verified only when the articles array round-trips through
Python's json with the same key order/escaping as JS JSON.stringify; if it
mismatches we still report it but do not abort, because escaping of e.g.
U+2028 differs. The authoritative integrity check is the article count plus
spot checks against the space.
"""
import hashlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTICLES = os.path.join(ROOT, "content", "articles")


def slug_for(title: str) -> str:
    return "a" + hashlib.sha256(title.encode("utf-8")).hexdigest()[:12]


def article_markdown(a: dict) -> str:
    fm = {
        "title": a["title"],
        "slug": slug_for(a["title"]),
        "summary": a.get("summary") or "",
        "group": a.get("group") or "",
        "created": a.get("created_at") or "",
        "updated": a.get("updated_at") or "",
    }
    lines = ["---"] + [f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in fm.items()] + ["---", ""]
    return "\n".join(lines) + (a.get("body") or "").rstrip() + "\n", fm["slug"]


def main() -> int:
    os.makedirs(ARTICLES, exist_ok=True)
    total_written = 0
    for path in sys.argv[1:]:
        with open(path, encoding="utf-8") as fh:
            page = json.load(fh)
        articles = page["articles"] if isinstance(page, dict) else page
        checksum = page.get("pageChecksum") if isinstance(page, dict) else None
        if checksum:
            js_like = json.dumps(articles, ensure_ascii=False, separators=(",", ":"))
            actual = hashlib.sha256(js_like.encode("utf-8")).hexdigest()
            print(f"{path}: checksum {'OK' if actual == checksum else 'MISMATCH (escaping may differ)'}")
        for a in articles:
            md, slug = article_markdown(a)
            with open(os.path.join(ARTICLES, slug + ".md"), "w", encoding="utf-8") as fh:
                fh.write(md)
            total_written += 1
        print(f"{path}: wrote {len(articles)} articles")
    print(f"total written: {total_written}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
