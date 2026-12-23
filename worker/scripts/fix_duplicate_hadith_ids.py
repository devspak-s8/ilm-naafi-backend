#!/usr/bin/env python3
"""One-off repair for the Sunnah.com cache SQL.

Some narrations share the same (collection, book, hadith number) but are
distinct hadiths (different chains/texts). The original id scheme collapsed
them on INSERT OR REPLACE. This rewrites the generated SQL so the 2nd, 3rd...
occurrence gets a #2/#3... suffix, preserving every narration. The importer
now does this at fetch time; this script repairs SQL generated before that.

Usage (from worker/):
  python scripts/fix_duplicate_hadith_ids.py
  node scripts/apply_sql.mjs .hadith-data --files <printed files>
"""

from __future__ import annotations

import collections
import re
import sys
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / ".hadith-data"
ROW_ID = re.compile(r"(?:\r?\n|VALUES )\((?P<q>')(?P<id>[a-z0-9]+:[^']*)(?P=q)")


def main() -> int:
    files = sorted(DATA_DIR.glob("*.sql"))
    counts: collections.Counter[str] = collections.Counter()
    changed: list[str] = []
    extra_rows = 0
    for path in files:
        text = path.read_text(encoding="utf-8")
        pieces: list[str] = []
        last = 0
        dirty = False
        for m in ROW_ID.finditer(text):
            row_id = m.group("id")
            counts[row_id] += 1
            if counts[row_id] == 1:
                continue
            new_id = f"{row_id}#{counts[row_id]}"
            pieces.append(text[last : m.start("id")])
            pieces.append(new_id)
            last = m.end("id")
            dirty = True
            extra_rows += 1
        if dirty:
            pieces.append(text[last:])
            path.write_text("".join(pieces), encoding="utf-8")
            changed.append(path.name)
    print(f"duplicate rows preserved: {extra_rows}")
    print(f"files rewritten: {len(changed)}")
    print(",".join(changed))
    return 0


if __name__ == "__main__":
    sys.exit(main())
