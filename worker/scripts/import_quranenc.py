#!/usr/bin/env python3
"""Build local D1 SQL from QuranEnc.com translations and tafsirs.

Source: https://quranenc.com (free, no API key). Terms: text verbatim and in
full, "Source: QuranEnc.com" + publication name + version number shown with it,
Al-Mukhtasar credited to Tafsir Center, Al-Muyassar to King Fahd Complex,
latest version checked before each release, errors reported to the publisher.

Inputs (already downloaded into .content-data/quranenc/):
  <key>/<key>.sqlite   official bulk SQLite export (table translations)
  or, for keys with no bulk file (e.g. arabic_nafahat), fetched from the public
  API per sura and cached under .content-data/quranenc/api/<key>/.

Output: chunked, idempotent SQL files in .content-data/sql_quranenc/.
Apply with: node scripts/apply_sql.mjs .content-data/sql_quranenc

Usage (from worker/):
  python scripts/import_quranenc.py               # all configured sources
  python scripts/import_quranenc.py english_saheeh arabic_yaseer
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / ".content-data" / "quranenc"
OUT_DIR = ROOT / ".content-data" / "sql_quranenc"
API = "https://quranenc.com/api/v1"

# Prefer IPv4: this host intermittently stalls on IPv6 connects.
_orig_getaddrinfo = __import__("socket").getaddrinfo


def _ipv4_first(*args: Any, **kwargs: Any):
    res = _orig_getaddrinfo(*args, **kwargs)
    return sorted(res, key=lambda r: 0 if r[0] == 2 else 1)


__import__("socket").getaddrinfo = _ipv4_first

# key, kind, language, title, version, credit (who the attribution names)
SOURCES: list[dict[str, str]] = [
    # English translations
    {"key": "english_rwwad", "kind": "translation", "lang": "en", "title": "English Translation - Rowwad Translation Center", "version": "1.0.22", "credit": "QuranEnc.com"},
    {"key": "english_saheeh", "kind": "translation", "lang": "en", "title": "English Translation - Noor International Center (Saheeh International)", "version": "1.1.2", "credit": "QuranEnc.com"},
    {"key": "english_hilali_khan", "kind": "translation", "lang": "en", "title": "English Translation - Hilali and Khan", "version": "1.1.3", "credit": "QuranEnc.com"},
    {"key": "english_yacob", "kind": "translation", "lang": "en", "title": "English Translation - Abdullah Hasan Yaqoub", "version": "1.0.2", "credit": "QuranEnc.com"},
    # French
    {"key": "french_rashid", "kind": "translation", "lang": "fr", "title": "French Translation - Rachid Maach", "version": "1.0.6", "credit": "QuranEnc.com"},
    {"key": "french_hameedullah", "kind": "translation", "lang": "fr", "title": "French Translation - Muhammad Hamidullah", "version": "1.0.5", "credit": "QuranEnc.com"},
    {"key": "french_montada", "kind": "translation", "lang": "fr", "title": "French Translation - Noor International Center (Dr. Nabil Rudwan)", "version": "1.0.0", "credit": "QuranEnc.com"},
    # Yoruba / Hausa
    {"key": "yoruba_mikail", "kind": "translation", "lang": "yo", "title": "Yoruba Translation - Abu Rahimah Mikael", "version": "1.0.11", "credit": "QuranEnc.com"},
    {"key": "hausa_gummi", "kind": "translation", "lang": "ha", "title": "Hausa Translation - Abu Bakr Gumi", "version": "1.2.3", "credit": "QuranEnc.com"},
    # Arabic tafsirs
    {"key": "arabic_yaseer", "kind": "tafsir", "lang": "ar", "title": "Al-Yaseer in At-Tafseer", "version": "1.0.22", "credit": "QuranEnc.com"},
    {"key": "arabic_nafahat", "kind": "tafsir", "lang": "ar", "title": "Al-Nafahat Al-Makkiyyah, by Muhammad bin Salih Al-Shawi", "version": "1.0.0", "credit": "QuranEnc.com"},
    {"key": "arabic_moyassar", "kind": "tafsir", "lang": "ar", "title": "At-Tafsir Al-Muyassar", "version": "1.0.1", "credit": "King Fahd Complex"},
    {"key": "arabic_mokhtasar", "kind": "tafsir", "lang": "ar", "title": "Al-Mukhtasar in Interpreting the Noble Quran", "version": "1.0.0", "credit": "Tafsir Center for Quranic Studies"},
    # French tafsir
    {"key": "french_mokhtasar", "kind": "tafsir", "lang": "fr", "title": "Al-Mukhtasar in Interpreting the Noble Quran (French)", "version": "1.0.0", "credit": "Tafsir Center for Quranic Studies"},
]

# Not imported: english_waleed — the publisher marks it "in progress, not
# complete" and 3,675 of 6,236 ayat are empty in the current export.
# arabic_saadi is not served by quranenc.com's API/SQLite exports (hosted
# separately); left for a later pass rather than scraped.

MAX_STATEMENT_BYTES = 55_000  # D1 rejects statements near 100 KB
STATEMENTS_PER_FILE = 8


def log(msg: str) -> None:
    print(msg, flush=True)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sql_str(value: Any) -> str:
    if value is None:
        return "NULL"
    text = str(value).replace("\x00", "")
    return "'" + text.replace("'", "''") + "'"


def upsert_source(s: dict[str, str], count: int, now: str) -> str:
    attribution = f"Source: {s['credit']} — {s['title']}, version {s['version']}"
    cols = "source_key, provider, kind, language_code, title, version, attribution, source_url, license_note, item_count, last_checked_at, imported_at"
    vals = [
        sql_str(f"quranenc:{s['key']}"),
        sql_str("QuranEnc.com"),
        sql_str(s["kind"]),
        sql_str(s["lang"]),
        sql_str(s["title"]),
        sql_str(s["version"]),
        sql_str(attribution),
        sql_str(f"https://quranenc.com/en/browse/{s['key']}"),
        sql_str("Use verbatim and in full; credit shown with the text; check the latest version before each release; report errors to the publisher."),
        str(count),
        sql_str(now),
        sql_str(now),
    ]
    return f"INSERT OR REPLACE INTO content_sources ({cols}) VALUES ({', '.join(vals)});"


def http_json(url: str, timeout: int = 60) -> Any:
    last_exc: Exception | None = None
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "IlmNafi-importer/1.0", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            time.sleep(min(2 ** attempt, 30))
    raise RuntimeError(f"failed {url}: {last_exc}")


def expected_ayah_counts() -> dict[int, int]:
    """Ayah counts per sura, taken from any complete bulk SQLite export."""
    ref = DATA_DIR / "english_saheeh" / "english_saheeh.sqlite"
    if not ref.exists():
        for cand in DATA_DIR.glob("*/*.sqlite"):
            ref = cand
            break
    con = sqlite3.connect(ref)
    rows = con.execute("SELECT sura, COUNT(*) FROM translations GROUP BY sura").fetchall()
    con.close()
    return {int(s): int(n) for s, n in rows}


def fetch_api_translation(key: str, counts: dict[int, int]) -> list[tuple[int, int, str, str | None]]:
    cache_dir = DATA_DIR / "api" / key
    cache_dir.mkdir(parents=True, exist_ok=True)

    def fetch_sura(sura: int) -> None:
        out = cache_dir / f"{sura:03d}.json"
        if out.exists() and out.stat().st_size > 50:
            return
        data = http_json(f"{API}/translation/sura/{key}/{sura}")
        out.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    suras = sorted(counts)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for i, _ in enumerate(pool.map(fetch_sura, suras), 1):
            if i % 20 == 0 or i == len(suras):
                log(f"  fetched {key} sura {i}/{len(suras)}")

    rows: list[tuple[int, int, str, str | None]] = []
    for sura in suras:
        data = json.loads((cache_dir / f"{sura:03d}.json").read_text(encoding="utf-8"))
        result = data.get("result") or []
        if len(result) != counts[sura]:
            raise RuntimeError(f"{key} sura {sura}: got {len(result)} ayat, expected {counts[sura]}")
        for item in result:
            rows.append((int(item["sura"]), int(item["aya"]), str(item["translation"]), item.get("footnotes") or None))
    return rows


def read_bulk(key: str) -> list[tuple[int, int, str, str | None]]:
    db = DATA_DIR / key / f"{key}.sqlite"
    con = sqlite3.connect(db)
    rows = con.execute("SELECT sura, aya, translation, footnotes FROM translations ORDER BY sura, aya").fetchall()
    con.close()
    return [(int(s), int(a), str(t), f or None) for s, a, t, f in rows]


INS_PREFIX = (
    "INSERT OR REPLACE INTO quran_ayah_translations "
    "(translation_key, surah, ayah, text, footnotes, source_version, imported_at) VALUES "
)


def build_rows_sql(key: str, version: str, rows: list[tuple[int, int, str, str | None]], now: str) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    size = 0

    def flush() -> None:
        nonlocal buf, size
        if buf:
            statements.append(INS_PREFIX + ",\n".join(buf) + ";")
            buf, size = [], 0

    for sura, aya, text, footnotes in rows:
        row = "(" + ", ".join([
            sql_str(key), str(sura), str(aya), sql_str(text), sql_str(footnotes), sql_str(version), sql_str(now),
        ]) + ")"
        rb = len(row.encode("utf-8")) + 2
        if buf and size + rb > MAX_STATEMENT_BYTES:
            flush()
        buf.append(row)
        size += rb
    flush()
    return statements


def build_arabic_sql(now: str) -> list[str]:
    """Uthmanic Hafs text from Hafs_20.zip, aligned to (surah, ayah)."""
    csv_path = DATA_DIR / "hafs20" / "Quran_text.csv"
    if not csv_path.exists():
        log("note: .content-data/quranenc/hafs20/Quran_text.csv not found; skipping arabic text")
        return []
    import csv

    rows: list[list[str]] = []
    with csv_path.open(encoding="utf-8-sig", newline="") as fh:
        for rec in csv.DictReader(fh):
            rows.append([sql_str(int(rec["sura"])), sql_str(int(rec["aya"])), sql_str(rec["uthmani"]), sql_str(now)])
    if len(rows) != 6236:
        log(f"WARNING arabic text has {len(rows)} rows, expected 6236 — skipping")
        return []
    statements = chunk_rows(
        "INSERT OR REPLACE INTO quranenc_arabic_text (surah, ayah, text, imported_at) VALUES ",
        rows,
    )
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("arabic_text_*.sql"):
        old.unlink()
    for i in range(0, len(statements), STATEMENTS_PER_FILE):
        idx = i // STATEMENTS_PER_FILE + 1
        (OUT_DIR / f"arabic_text_{idx:03d}.sql").write_text(
            "\n".join(statements[i : i + STATEMENTS_PER_FILE]) + "\n", encoding="utf-8"
        )
    log(f"arabic_text: {len(rows)} ayat (Hafs_20), {len(statements)} statement(s)")
    return statements


def chunk_rows(prefix: str, rows: list[list[str]]) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    size = 0

    def flush() -> None:
        nonlocal buf, size
        if buf:
            statements.append(prefix + ",\n".join(buf) + ";")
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


def write_files(key: str, statements: list[str]) -> list[Path]:
    out_dir = OUT_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob(f"{key}_*.sql"):
        old.unlink()
    written: list[Path] = []
    for i in range(0, len(statements), STATEMENTS_PER_FILE):
        idx = i // STATEMENTS_PER_FILE + 1
        path = out_dir / f"{key}_{idx:03d}.sql"
        path.write_text("\n".join(statements[i : i + STATEMENTS_PER_FILE]) + "\n", encoding="utf-8")
        written.append(path)
    return written


def check_live_versions(sources: list[dict[str, str]]) -> None:
    """Warn when the public list reports a newer version than our config."""
    try:
        data = http_json(f"{API}/translations/list")
        live = {t["key"]: t for t in data.get("translations") or []}
    except Exception as exc:  # noqa: BLE001
        log(f"warning: could not check live version list: {exc}")
        return
    for s in sources:
        rec = live.get(s["key"])
        if rec and rec.get("version") and rec["version"] != s["version"]:
            log(f"WARNING {s['key']}: live version {rec['version']} != configured {s['version']} (using live)")
            s["version"] = rec["version"]
        elif rec and rec.get("title"):
            # keep our descriptive title but note the published one
            pass


def main() -> int:
    if "--arabic-only" in sys.argv:
        build_arabic_sql(now_iso())
        return 0
    wanted = [a for a in sys.argv[1:] if not a.startswith("-")]
    sources = [s for s in SOURCES if not wanted or s["key"] in wanted]
    if not sources:
        log("no matching sources")
        return 2
    unknown = set(wanted) - {s["key"] for s in SOURCES}
    if unknown:
        log(f"unknown keys: {sorted(unknown)}")
        return 2

    counts = expected_ayah_counts()
    if sum(counts.values()) != 6236:
        log(f"warning: reference ayah count is {sum(counts.values())}, expected 6236")
    check_live_versions(sources)
    now = now_iso()
    build_arabic_sql(now)
    total_rows = 0
    total_files = 0
    for s in sources:
        key = s["key"]
        if (DATA_DIR / key / f"{key}.sqlite").exists():
            rows = read_bulk(key)
            origin = "sqlite export"
        else:
            log(f"fetching {key} from API (no bulk sqlite)")
            rows = fetch_api_translation(key, counts)
            origin = "api"
        if len(rows) != 6236:
            log(f"ERROR {key}: {len(rows)} rows, expected 6236 — skipping")
            continue
        empty = sum(1 for r in rows if not r[2] or not r[2].strip())
        if empty:
            log(f"WARNING {key}: {empty} empty translations")
        stmts = [upsert_source(s, len(rows), now)] + build_rows_sql(key, s["version"], rows, now)
        files = write_files(key, stmts)
        total_rows += len(rows)
        total_files += len(files)
        attribution = f"Source: {s['credit']} — {s['title']}, version {s['version']}"
        log(f"{key}: {len(rows)} ayat ({origin}), {len(files)} file(s) | {attribution}")
    log(f"\nTOTAL: {len(sources)} sources, {total_rows} rows, {total_files} SQL files in {OUT_DIR}")
    log("Apply: node scripts/apply_sql.mjs .content-data/sql_quranenc")
    return 0


if __name__ == "__main__":
    sys.exit(main())
