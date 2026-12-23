#!/usr/bin/env python3
"""Build local D1 SQL from HadeethEnc.com SQLite exports.

Source: https://hadeethenc.com (free, no API key; bulk downloads per language).
Terms: preserve the text verbatim, credit HadeethEnc.com clearly, keep version
metadata, keep translations free, sync with the latest update, report
translation issues to the publisher.

The exports are downloaded to .content-data/hadeethenc/<lang>.zip (unzipped
next to it) for the languages we ship: ar, en, fr, ha, yo.

Output: chunked, idempotent SQL files in .content-data/sql_hadeethenc/.
Apply with: node scripts/apply_sql.mjs .content-data/sql_hadeethenc

Usage (from worker/):
  python scripts/import_hadeethenc.py            # all languages
  python scripts/import_hadeethenc.py en ha
"""

from __future__ import annotations

import json
import sqlite3
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / ".content-data" / "hadeethenc"
OUT_DIR = ROOT / ".content-data" / "sql_hadeethenc"

MAX_STATEMENT_BYTES = 55_000
STATEMENTS_PER_FILE = 8

LANGUAGES = {
    "ar": "Arabic",
    "en": "English",
    "fr": "French",
    "ha": "Hausa",
    "yo": "Yoruba",
}

SOURCE_URL = "https://hadeethenc.com/{lang}/browse/hadith/{id}"


def log(msg: str) -> None:
    print(msg, flush=True)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sql_str(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value).replace("\x00", "")
    return "'" + text.replace("'", "''") + "'"


def open_db(lang: str) -> sqlite3.Connection:
    db = DATA_DIR / lang / f"{lang}.sqlite"
    if not db.exists():
        zp = DATA_DIR / f"{lang}.zip"
        if not zp.exists():
            raise FileNotFoundError(f"missing {zp}; download it first")
        zipfile.ZipFile(zp).extractall(DATA_DIR / lang)
    return sqlite3.connect(db)


def chunk_statements(insert_prefix: str, rows: list[list[str]]) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    size = 0

    def flush() -> None:
        nonlocal buf, size
        if buf:
            statements.append(insert_prefix + ",\n".join(buf) + ";")
            buf, size = [], 0

    for cols in rows:
        row = "(" + ", ".join(cols) + ")"
        rb = len(row.encode("utf-8")) + 2
        if buf and size + rb > MAX_STATEMENT_BYTES:
            flush()
        buf.append(row)
        size += rb
    flush()
    return statements


def write_files(prefix: str, statements: list[str]) -> list[Path]:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob(f"{prefix}_*.sql"):
        old.unlink()
    written: list[Path] = []
    for i in range(0, len(statements), STATEMENTS_PER_FILE):
        idx = i // STATEMENTS_PER_FILE + 1
        path = OUT_DIR / f"{prefix}_{idx:03d}.sql"
        path.write_text("\n".join(statements[i : i + STATEMENTS_PER_FILE]) + "\n", encoding="utf-8")
        written.append(path)
    return written


def import_lang(lang: str, now: str) -> tuple[int, int, int]:
    con = open_db(lang)
    con.row_factory = sqlite3.Row
    cols = {r[1] for r in con.execute("PRAGMA table_info(hadeeths)")}
    is_ar = "words_meanings" in cols

    categories = con.execute("SELECT id, title, num, parent_id FROM categories ORDER BY id").fetchall()
    hadeeths = con.execute("SELECT * FROM hadeeths ORDER BY id").fetchall()
    links = con.execute("SELECT category_id, hadeeth_id FROM category_hadeeth ORDER BY category_id, hadeeth_id").fetchall()

    ar_versions = sorted({int(r["version" if is_ar else "ar_version"] or 0) for r in hadeeths})
    source_key = f"hadeethenc:{lang}"
    title = f"Encyclopedia of Translated Prophetic Hadiths — {LANGUAGES.get(lang, lang)}"
    attribution = "Source: HadeethEnc.com"
    license_note = (
        "Show text and explanation verbatim and in full; credit HadeethEnc.com with each hadith; "
        "translation stays free; sync with the latest export; report issues to the publisher."
    )
    source_stmt = (
        "INSERT OR REPLACE INTO content_sources "
        "(source_key, provider, kind, language_code, title, version, attribution, source_url, license_note, item_count, last_checked_at, imported_at) VALUES ("
        + ", ".join([
            sql_str(source_key), sql_str("HadeethEnc.com"), sql_str("hadith_explanation"), sql_str(lang),
            sql_str(title), sql_str(None), sql_str(attribution),
            sql_str(f"https://hadeethenc.com/{lang}/home"), sql_str(license_note),
            str(len(hadeeths)), sql_str(now), sql_str(now),
        ])
        + ");"
    )

    cat_rows = [
        [
            sql_str(lang), str(int(r["id"])), sql_str(r["title"]), str(int(r["num"] or 0)),
            str(int(r["parent_id"] or 0)), sql_str(now),
        ]
        for r in categories
    ]
    cat_prefix = (
        "INSERT OR REPLACE INTO hadeethenc_categories "
        "(language, category_id, title, num, parent_id, imported_at) VALUES "
    )

    had_rows: list[list[str]] = []
    bad_hints = 0
    for r in hadeeths:
        def col(name: str):
            return r[name] if name in r.keys() else None

        hints = col("hints")
        if hints:
            try:
                json.loads(hints)
            except Exception:  # noqa: BLE001
                bad_hints += 1
        version_val = col("version") if is_ar else col("ar_version")
        had_rows.append([
            sql_str(lang), str(int(r["id"])), sql_str(col("title")), sql_str(r["hadeeth"]),
            sql_str(col("explanation")), sql_str(hints), sql_str(col("hadeeth_ar")),
            sql_str(col("grade")), sql_str(col("attribution")),
            sql_str(int(r["tarteeb"]) if col("tarteeb") is not None else None),
            sql_str(col("reference")), sql_str(col("words_meanings")),
            sql_str(int(version_val) if version_val is not None else None),
            sql_str(now),
        ])
    had_prefix = (
        "INSERT OR REPLACE INTO hadeethenc_hadeeths "
        "(language, id, title, hadeeth, explanation, hints, hadeeth_ar, grade, attribution, tarteeb, reference, words_meanings, ar_version, imported_at) VALUES "
    )

    link_rows = [
        [sql_str(lang), str(int(r["category_id"])), str(int(r["hadeeth_id"]))]
        for r in links
    ]
    link_prefix = (
        "INSERT OR REPLACE INTO hadeethenc_category_hadeeth "
        "(language, category_id, hadeeth_id) VALUES "
    )

    statements = [source_stmt]
    statements += chunk_statements(cat_prefix, cat_rows)
    statements += chunk_statements(had_prefix, had_rows)
    statements += chunk_statements(link_prefix, link_rows)
    files = write_files(f"hadeethenc_{lang}", statements)
    con.close()
    log(
        f"{lang}: {len(hadeeths)} hadeeths, {len(categories)} categories, {len(links)} links, "
        f"ar_version={ar_versions}, {len(files)} file(s)" + (f", {bad_hints} non-JSON hints" if bad_hints else "")
    )
    return len(hadeeths), len(categories), len(files)


def main() -> int:
    wanted = [a for a in sys.argv[1:] if not a.startswith("-")] or list(LANGUAGES)
    unknown = set(wanted) - set(LANGUAGES)
    if unknown:
        log(f"unknown languages: {sorted(unknown)}")
        return 2
    now = now_iso()
    rows = cats = files = 0
    for lang in wanted:
        r, c, f = import_lang(lang, now)
        rows += r
        cats += c
        files += f
    log(f"\nTOTAL: {len(wanted)} languages, {rows} hadeeths, {cats} categories, {files} SQL files in {OUT_DIR}")
    log("Apply: node scripts/apply_sql.mjs .content-data/sql_hadeethenc")
    return 0


if __name__ == "__main__":
    sys.exit(main())
