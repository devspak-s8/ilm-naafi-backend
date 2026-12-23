#!/usr/bin/env python3
"""Import hadith from the Sunnah.com API into Cloudflare D1 (offline cache).

Sunnah.com's API terms ask integrators not to proxy the API from a production app
and to build their own cache instead. This script is that cache builder: it runs
locally, respects the rate limit, and emits chunked SQL for `wrangler d1 execute`.

Usage (from worker/):
  set SUNNAH_API_KEY=...            # or export on bash
  python scripts/import_hadith.py --collections nawawi40
  python scripts/import_hadith.py --collections bukhari muslim
  python scripts/import_hadith.py --all --out .hadith-data

Then apply, in filename order:
  npx wrangler d1 execute ilm-naafi-db --remote --file=.hadith-data/bukhari_001.sql

Notes:
  - Resumable: completed books are recorded in .hadith-data/state.json.
  - Idempotent: rows use INSERT OR REPLACE on a stable id.
  - Polite: 4 requests/second ceiling and backoff on 429.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE = "https://api.sunnah.com/v1"
MAJOR = ["bukhari", "muslim", "abudawud", "tirmidhi", "nasai", "ibnmajah"]
SHORT = ["nawawi40", "qudsi40", "shahwaliullah40", "adab", "shamail"]

# D1 rejects a single SQL statement over ~100 KB, so bound rows per INSERT and
# statements per file independently.
ROWS_PER_STATEMENT = 30
STATEMENTS_PER_FILE = 8

# Fallback display names if the API metadata is missing (some collection detail
# endpoints return an empty object; the /collections list is the reliable source).
TITLES = {
    "bukhari": "Sahih al-Bukhari",
    "muslim": "Sahih Muslim",
    "abudawud": "Sunan Abu Dawud",
    "tirmidhi": "Jami` at-Tirmidhi",
    "nasai": "Sunan an-Nasa'i",
    "ibnmajah": "Sunan Ibn Majah",
    "nawawi40": "An-Nawawi's 40 Hadith",
    "qudsi40": "40 Hadith Qudsi",
    "shahwaliullah40": "40 Hadith of Shah Waliullah",
    "riyadussalihin": "Riyad as-Salihin",
    "adab": "Al-Adab Al-Mufrad",
    "shamail": "Shamail Muhammadiyah",
}

TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"[ \t]+")
MULTI_NL = re.compile(r"\n{3,}")


def strip_html(value: str | None) -> str | None:
    if not value:
        return value
    text = value.replace("</p>", "\n").replace("<br>", "\n").replace("<br/>", "\n")
    text = TAG_RE.sub("", text)
    text = html.unescape(text)
    text = WS_RE.sub(" ", text)
    text = MULTI_NL.sub("\n\n", text)
    return text.strip()


def sql_str(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value)
    # NUL bytes break SQLite literals; strip other control chars except newline/tab.
    text = text.replace("\x00", "").translate(
        {c: None for c in map(chr, range(1, 32)) if c not in "\n\t"}
    )
    return "'" + text.replace("'", "''") + "'"


class Client:
    def __init__(self, key: str, rps: float = 4.0) -> None:
        self.key = key
        self.min_interval = 1.0 / rps
        self._last = 0.0

    def get(self, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        query = ""
        if params:
            from urllib.parse import urlencode

            query = "?" + urlencode({k: v for k, v in params.items() if v is not None})
        url = f"{BASE}{path}{query}"
        for attempt in range(5):
            wait = self.min_interval - (time.time() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            req = urllib.request.Request(
                url,
                headers={"x-api-key": self.key, "accept": "application/json"},
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as exc:
                # 403 shows up as a transient edge throttle on this API, not just 429.
                if exc.code in (403, 429, 500, 502, 503, 504):
                    delay = 2 ** attempt
                    print(
                        f"  HTTP {exc.code}, retrying in {delay}s ({attempt + 1}/5)",
                        file=sys.stderr,
                    )
                    time.sleep(delay)
                    continue
                body = exc.read()[:300].decode("utf-8", "replace")
                raise RuntimeError(f"HTTP {exc.code} for {url}: {body}") from exc
            except (urllib.error.URLError, OSError, json.JSONDecodeError) as exc:
                # Connection resets surface as OSError mid-read, and a truncated
                # body surfaces as JSONDecodeError. Both are worth retrying.
                if attempt == 4:
                    raise
                delay = 2 ** attempt
                print(
                    f"  network error ({exc.__class__.__name__}), retrying in {delay}s",
                    file=sys.stderr,
                )
                time.sleep(delay)
                continue
        raise RuntimeError(f"gave up on {url}")


def localised(items: list[dict[str, Any]] | None, lang: str) -> str | None:
    for item in items or []:
        if item.get("lang") == lang:
            return item.get("title") or item.get("name")
    return None


def fetch_books(client: Client, collection: str) -> list[dict[str, Any]]:
    books: list[dict[str, Any]] = []
    page = 1
    while True:
        payload = client.get(f"/collections/{collection}/books", {"limit": 100, "page": page})
        books.extend(payload.get("data") or [])
        if not payload.get("next"):
            break
        page = int(payload["next"])
    return books


def fetch_book_hadiths(
    client: Client, collection: str, book: str, limit: int = 50
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    page = 1
    while True:
        payload = client.get(
            f"/collections/{collection}/books/{book}/hadiths",
            {"limit": limit, "page": page},
        )
        data = payload.get("data") or []
        rows.extend(data)
        if not payload.get("next") or not data:
            break
        page = int(payload["next"])
        if page > 500:  # safety valve
            break
    return rows


def build_statements(
    collection: str,
    meta: dict[str, Any],
    title_en: str,
    title_ar: str | None,
    books: list[dict[str, Any]],
    now: str,
) -> tuple[list[str], list[str], list[str]]:
    """Return (collection_sql, books_sql, hadith_insert_prefixes)."""
    intro = None
    for entry in meta.get("collection") or []:
        if entry.get("lang") == "en":
            intro = entry.get("shortIntro")
            break

    collection_sql = (
        "INSERT OR REPLACE INTO hadith_collections"
        "(name,title_en,title_ar,intro_en,total_hadith,imported_at) VALUES ("
        f"{sql_str(collection)},{sql_str(title_en)},{sql_str(title_ar)},"
        f"{sql_str(intro)},{meta.get('totalHadith') or 'NULL'},{sql_str(now)});"
    )

    book_sql = [
        "INSERT OR REPLACE INTO hadith_books"
        "(collection,book_number,name_en,name_ar,hadith_start,hadith_end,hadith_count,imported_at)"
        f" VALUES ({sql_str(collection)},{sql_str(str(b.get('bookNumber')))},"
        f"{sql_str(localised(b.get('book'), 'en'))},{sql_str(localised(b.get('book'), 'ar'))},"
        f"{b.get('hadithStartNumber') or 'NULL'},{b.get('hadithEndNumber') or 'NULL'},"
        f"{b.get('numberOfHadith') or 'NULL'},{sql_str(now)});"
        for b in books
    ]
    return [collection_sql], book_sql, []


def hadith_values(
    collection: str, row: dict[str, Any], title_en: str, now: str, row_id: str | None = None
) -> str:
    entries = row.get("hadith") or []
    english = next((e for e in entries if e.get("lang") == "en"), None)
    arabic = next((e for e in entries if e.get("lang") == "ar"), None)
    book_number = str(row.get("bookNumber"))
    number = str(row.get("hadithNumber"))
    if row_id is None:
        row_id = f"{collection}:{book_number}:{number}"
    grades = None
    if english and english.get("grades"):
        grades = json.dumps(english["grades"], ensure_ascii=False)
    elif arabic and arabic.get("grades"):
        grades = json.dumps(arabic["grades"], ensure_ascii=False)
    return (
        "("
        f"{sql_str(row_id)},{sql_str(collection)},{sql_str(book_number)},{sql_str(number)},"
        f"{sql_str(strip_html(arabic.get('body') if arabic else None))},"
        f"{sql_str(strip_html(english.get('body') if english else None))},"
        f"{sql_str(grades)},"
        f"{sql_str((arabic or english or {}).get('chapterNumber'))},"
        f"{sql_str(strip_html((english or arabic or {}).get('chapterTitle')))}"
        f",{sql_str(f'{title_en} {number}')},{sql_str(now)})"
    )


INSERT_PREFIX = (
    "INSERT OR REPLACE INTO hadiths"
    "(id,collection,book_number,hadith_number,arabic,english,grades,"
    "chapter_number,chapter_title_en,reference,imported_at) VALUES "
)


def write_chunk(out_dir: Path, name: str, index: int, statements: list[str]) -> Path:
    # No explicit BEGIN/COMMIT: D1 rejects SQL transactions and wraps uploads itself.
    path = out_dir / f"{name}_{index:03d}.sql"
    path.write_text("\n".join(statements) + "\n", encoding="utf-8")
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cache Sunnah.com hadith into D1 SQL")
    parser.add_argument("--collections", nargs="*", default=[], help="Collection names")
    parser.add_argument("--all", action="store_true", help="All six major collections")
    parser.add_argument("--short", action="store_true", help="Short/smaller collections")
    parser.add_argument("--out", default=".hadith-data", help="Output directory for SQL")
    parser.add_argument("--rps", type=float, default=4.0, help="Requests per second ceiling")
    parser.add_argument(
        "--page-size", type=int, default=100, help="Hadith per request (50-200 observed)"
    )
    parser.add_argument("--force", action="store_true", help="Re-import books already done")
    args = parser.parse_args(argv)

    names: list[str] = list(args.collections)
    if args.all:
        names += MAJOR
    if args.short:
        names += SHORT
    names = list(dict.fromkeys(names))  # dedupe, keep order
    if not names:
        parser.error("nothing to do: pass --collections, --all or --short")

    key = os.environ.get("SUNNAH_API_KEY", "").strip()
    if not key:
        print("error: set SUNNAH_API_KEY in the environment", file=sys.stderr)
        return 2

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    state_path = out_dir / "state.json"
    state: dict[str, Any] = (
        json.loads(state_path.read_text(encoding="utf-8")) if state_path.exists() else {}
    )
    done: set[str] = set(state.get("done_books", []))
    client = Client(key, rps=args.rps)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    written: list[Path] = []
    request_count = 0

    # The /collections list is the reliable source of titles and totals; the
    # per-collection detail endpoint returns an empty object for some entries.
    catalogue: dict[str, Any] = {}
    try:
        listing = client.get("/collections", {"limit": 100})
        request_count += 1
        catalogue = {entry["name"]: entry for entry in listing.get("data") or []}
    except Exception as exc:
        print(f"warning: could not fetch collection catalogue: {exc}", file=sys.stderr)

    for collection in names:
        print(f"\n=== {collection} ===")
        meta = catalogue.get(collection) or {}
        if not meta:
            try:
                meta = (client.get(f"/collections/{collection}").get("data") or {})
                request_count += 1
            except Exception:
                meta = {}
        title_en = localised(meta.get("collection"), "en") or TITLES.get(collection, collection)
        title_ar = localised(meta.get("collection"), "ar")
        books = fetch_books(client, collection)
        request_count += max(1, (len(books) + 99) // 100)
        print(f"  {title_en}: totalHadith={meta.get('totalHadith')} books={len(books)}")

        coll_sql, book_sql, _ = build_statements(
            collection, meta, title_en, title_ar, books, now
        )
        pending: list[str] = []
        index = 0
        seen_ids: dict[str, int] = {}
        for book in books:
            book_number = str(book.get("bookNumber"))
            key_ = f"{collection}:{book_number}"
            if key_ in done and not args.force:
                continue
            rows = fetch_book_hadiths(client, collection, book_number, limit=args.page_size)
            request_count += 1
            values: list[str] = []
            for row in rows:
                if not row.get("hadith"):
                    continue
                # Some narrations share a hadith number inside the same book
                # (different chains/texts). Keep every one: suffix 2nd+ rows.
                base_id = f"{collection}:{row.get('bookNumber')}:{row.get('hadithNumber')}"
                occurrence = seen_ids.get(base_id, 0) + 1
                seen_ids[base_id] = occurrence
                row_id = base_id if occurrence == 1 else f"{base_id}#{occurrence}"
                values.append(hadith_values(collection, row, title_en, now, row_id))
            # Chunk by serialised size, not row count: some hadith bodies are very
            # long, so a fixed row count could produce a statement over D1's limit.
            buffer: list[str] = []
            buffer_bytes = 0
            for value in values:
                size = len(value.encode("utf-8"))
                if buffer and buffer_bytes + size > 60_000:
                    pending.append(INSERT_PREFIX + ",\n".join(buffer) + ";")
                    buffer, buffer_bytes = [], 0
                buffer.append(value)
                buffer_bytes += size
            if buffer:
                pending.append(INSERT_PREFIX + ",\n".join(buffer) + ";")
            done.add(key_)
            state["done_books"] = sorted(done)
            state_path.write_text(json.dumps(state, indent=2), encoding="utf-8")
            print(f"  book {book_number}: {len(values)} hadith")

        # Collection + book metadata go in the first file of this run.
        meta_statements = coll_sql + book_sql
        if meta_statements:
            index += 1
            written.append(write_chunk(out_dir, collection, index, meta_statements))
        for start in range(0, len(pending), STATEMENTS_PER_FILE):
            index += 1
            written.append(
                write_chunk(out_dir, collection, index, pending[start : start + STATEMENTS_PER_FILE])
            )
        print(f"  wrote {len([p for p in written if p.name.startswith(collection)])} file(s)")

    print(f"\nRequests used this run: {request_count}")
    print(f"SQL files in {out_dir.resolve()}:")
    for path in written:
        print(f"  {path.name}  ({path.stat().st_size // 1024} KB)")
    print(
        "\nApply them in order, e.g.:\n"
        f"  npx wrangler d1 execute ilm-naafi-db --remote --file={written[0] if written else '.hadith-data/x.sql'}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
