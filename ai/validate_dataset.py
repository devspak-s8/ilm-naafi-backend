#!/usr/bin/env python3
"""Validate an Ilm Nafi SFT dataset in JSONL format (stdlib only).

Each line is one training example (see schema/dataset.schema.json):

  {
    "id": "salah-fajr-new-muslim-001",
    "messages": [
      {"role": "system", "content": "..."},
      {"role": "user", "content": "..."},
      {"role": "assistant", "content": "..."}
    ],
    "metadata": {
      "category": "salah",
      "level": "new_muslim",
      "language": "en",
      "review_status": "draft",
      "reviewed_by": null,
      "sources": [],
      "tools_used": [],
      "license": "CC-BY-4.0",
      "created_at": "2026-12-21T00:00:00Z"
    }
  }

Usage:
  python validate_dataset.py sample_data/sft_sample.jsonl
  python validate_dataset.py data/sft.jsonl --require-approved
  python validate_dataset.py data/sft.jsonl --json

Exit code 0 when there are no errors, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

CATEGORIES = {
    "quran",
    "tajweed",
    "makhraj",
    "salah",
    "wudu",
    "adhkar",
    "hadith",
    "aqeedah",
    "fiqh",
    "seerah",
    "new_muslim",
    "arabic",
    "learning_conversation",
    "safety",
    "general",
}
LEVELS = {"new_muslim", "beginner", "intermediate", "advanced"}
REVIEW_STATUSES = {"draft", "pending", "approved"}
ROLES = {"system", "user", "assistant"}

ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,79}$")
LANGUAGE_RE = re.compile(r"^[a-z]{2,3}(-[A-Za-z0-9]+)*$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")

MAX_MESSAGE_CHARS = 12000
MIN_MESSAGES = 3  # system + user + assistant

REQUIRED_METADATA = [
    "category",
    "level",
    "language",
    "review_status",
    "sources",
    "tools_used",
    "license",
    "created_at",
]
ALLOWED_METADATA = set(REQUIRED_METADATA) | {"reviewed_by", "notes", "consent"}


def validate_example(obj: Any, *, require_approved: bool = False) -> list[str]:
    """Return a list of human-readable errors for one example (empty = valid)."""
    errors: list[str] = []

    if not isinstance(obj, dict):
        return ["example must be a JSON object"]

    # -- id ------------------------------------------------------------------
    ex_id = obj.get("id")
    if not isinstance(ex_id, str) or not ID_RE.match(ex_id):
        errors.append("id must be a slug matching ^[a-z0-9][a-z0-9._-]{2,79}$")

    # -- messages ------------------------------------------------------------
    messages = obj.get("messages")
    if not isinstance(messages, list):
        errors.append("messages must be an array")
    else:
        if len(messages) < MIN_MESSAGES:
            errors.append(f"messages must have at least {MIN_MESSAGES} turns (system, user, assistant)")
        roles: list[str] = []
        for i, msg in enumerate(messages):
            if not isinstance(msg, dict):
                errors.append(f"messages[{i}] must be an object")
                roles.append("?")
                continue
            role = msg.get("role")
            content = msg.get("content")
            if role not in ROLES:
                errors.append(f"messages[{i}].role must be one of {sorted(ROLES)}")
            else:
                roles.append(role)
            if not isinstance(content, str) or not content.strip():
                errors.append(f"messages[{i}].content must be a non-empty string")
            elif len(content) > MAX_MESSAGE_CHARS:
                errors.append(
                    f"messages[{i}].content is {len(content)} chars (max {MAX_MESSAGE_CHARS})"
                )
            extra = set(msg) - {"role", "content"}
            if extra:
                errors.append(f"messages[{i}] has unknown keys: {sorted(extra)}")

        if roles:
            if roles[0] != "system":
                errors.append("messages[0] must have role 'system'")
            if roles[-1] != "assistant":
                errors.append("messages[-1] must have role 'assistant'")
            # After the system turn: user, assistant, user, assistant, ...
            expected = "user"
            for i, role in enumerate(roles[1:], start=1):
                if role != expected:
                    errors.append(
                        f"messages[{i}] must have role '{expected}' (turns must alternate user/assistant)"
                    )
                    break
                expected = "assistant" if expected == "user" else "user"
            if len(roles) < MIN_MESSAGES or roles.count("user") < 1 or roles.count("assistant") < 1:
                errors.append("need at least one user turn and one assistant turn")

    # -- metadata ------------------------------------------------------------
    meta = obj.get("metadata")
    if not isinstance(meta, dict):
        errors.append("metadata must be an object")
    else:
        for key in REQUIRED_METADATA:
            if key not in meta:
                errors.append(f"metadata.{key} is required")
        unknown = set(meta) - ALLOWED_METADATA
        if unknown:
            errors.append(f"metadata has unknown keys: {sorted(unknown)}")

        if "category" in meta and meta["category"] not in CATEGORIES:
            errors.append(f"metadata.category must be one of {sorted(CATEGORIES)}")
        if "level" in meta and meta["level"] not in LEVELS:
            errors.append(f"metadata.level must be one of {sorted(LEVELS)}")
        if "language" in meta and (
            not isinstance(meta["language"], str) or not LANGUAGE_RE.match(meta["language"])
        ):
            errors.append("metadata.language must be a BCP-47-like tag (e.g. 'en', 'ar', 'ha')")
        if "review_status" in meta and meta["review_status"] not in REVIEW_STATUSES:
            errors.append(
                f"metadata.review_status must be one of {sorted(REVIEW_STATUSES)}"
            )

        reviewed_by = meta.get("reviewed_by")
        if reviewed_by is not None and not isinstance(reviewed_by, str):
            errors.append("metadata.reviewed_by must be a string or null")
        if meta.get("review_status") == "approved":
            if not isinstance(reviewed_by, str) or not reviewed_by.strip():
                errors.append("metadata.reviewed_by is required when review_status is 'approved'")

        for list_key in ("sources", "tools_used"):
            val = meta.get(list_key)
            if not isinstance(val, list) or not all(
                isinstance(x, str) and x.strip() for x in val
            ):
                errors.append(f"metadata.{list_key} must be an array of non-empty strings")

        if "license" in meta and (not isinstance(meta["license"], str) or not meta["license"].strip()):
            errors.append("metadata.license must be a non-empty string")
        if "created_at" in meta and (
            not isinstance(meta["created_at"], str) or not DATE_RE.match(meta["created_at"])
        ):
            errors.append("metadata.created_at must start with YYYY-MM-DD")
        if "notes" in meta and not isinstance(meta["notes"], str):
            errors.append("metadata.notes must be a string")
        if "consent" in meta:
            consent = meta["consent"]
            if not isinstance(consent, dict) or consent.get("source") not in {
                "authored",
                "user_consented",
            }:
                errors.append(
                    "metadata.consent.source must be 'authored' or 'user_consented'"
                )
        if require_approved and meta.get("review_status") != "approved":
            errors.append(
                f"review_status is '{meta.get('review_status')}' but --require-approved was set"
            )

    return errors


def validate_records(
    records: list[tuple[int, Any]], *, require_approved: bool = False
) -> tuple[list[str], dict[str, Any]]:
    """Validate (line_no, obj) pairs. Returns (errors, stats)."""
    errors: list[str] = []
    seen_ids: dict[str, int] = {}
    by_category: Counter[str] = Counter()
    by_level: Counter[str] = Counter()
    by_status: Counter[str] = Counter()
    total_messages = 0
    assistant_chars = 0
    valid_count = 0

    for line_no, obj in records:
        ex_errors = validate_example(obj, require_approved=require_approved)
        ex_id = obj.get("id") if isinstance(obj, dict) else None
        if isinstance(ex_id, str):
            if ex_id in seen_ids:
                ex_errors.append(
                    f"duplicate id '{ex_id}' (first seen on line {seen_ids[ex_id]})"
                )
            else:
                seen_ids[ex_id] = line_no
        if ex_errors:
            for err in ex_errors:
                errors.append(f"line {line_no}: {err}")
            continue
        valid_count += 1
        meta = obj["metadata"]
        by_category[meta["category"]] += 1
        by_level[meta["level"]] += 1
        by_status[meta["review_status"]] += 1
        total_messages += len(obj["messages"])
        assistant_chars += sum(
            len(m["content"]) for m in obj["messages"] if m["role"] == "assistant"
        )

    stats = {
        "records": len(records),
        "valid": valid_count,
        "errors": len(errors),
        "by_category": dict(sorted(by_category.items())),
        "by_level": dict(sorted(by_level.items())),
        "by_review_status": dict(sorted(by_status.items())),
        "total_messages": total_messages,
        "assistant_chars": assistant_chars,
    }
    return errors, stats


def validate_file(
    path: str | Path, *, require_approved: bool = False
) -> tuple[list[str], dict[str, Any]]:
    """Read a JSONL file and validate every line."""
    errors: list[str] = []
    records: list[tuple[int, Any]] = []
    file_path = Path(path)
    if not file_path.exists():
        return [f"file not found: {file_path}"], {"records": 0, "valid": 0, "errors": 1}

    with file_path.open("r", encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError as exc:
                errors.append(f"line {line_no}: invalid JSON ({exc.msg})")
                continue
            records.append((line_no, obj))

    rec_errors, stats = validate_records(records, require_approved=require_approved)
    errors.extend(rec_errors)
    stats["errors"] = len(errors)
    return errors, stats


def load_valid_examples(
    path: str | Path, *, allow_draft: bool = False
) -> tuple[list[dict[str, Any]], list[str]]:
    """Load examples for training. Returns (examples, errors).

    Only `approved` examples are returned unless allow_draft=True.
    """
    errors: list[str] = []
    examples: list[dict[str, Any]] = []
    file_path = Path(path)
    if not file_path.exists():
        return [], [f"file not found: {file_path}"]

    seen: set[str] = set()
    with file_path.open("r", encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError as exc:
                errors.append(f"line {line_no}: invalid JSON ({exc.msg})")
                continue
            ex_errors = validate_example(obj)
            if ex_errors:
                errors.extend(f"line {line_no}: {e}" for e in ex_errors)
                continue
            if obj["id"] in seen:
                errors.append(f"line {line_no}: duplicate id '{obj['id']}'")
                continue
            seen.add(obj["id"])
            if not allow_draft and obj["metadata"]["review_status"] != "approved":
                continue
            examples.append(obj)

    if not errors and not examples:
        errors.append(
            "no usable examples: dataset has no 'approved' records "
            "(pass allow_draft=True for dry runs only)"
        )
    return examples, errors


def _print_report(path: str, stats: dict[str, Any], errors: list[str]) -> None:
    print(f"Dataset: {path}")
    print(f"  records:          {stats.get('records', 0)}")
    print(f"  valid:            {stats.get('valid', 0)}")
    print(f"  errors:           {len(errors)}")
    print(f"  by category:      {stats.get('by_category', {})}")
    print(f"  by level:         {stats.get('by_level', {})}")
    print(f"  by review status: {stats.get('by_review_status', {})}")
    print(f"  total messages:   {stats.get('total_messages', 0)}")
    print(f"  assistant chars:  {stats.get('assistant_chars', 0)}")
    if errors:
        print("\nErrors:")
        for err in errors:
            print(f"  - {err}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate an Ilm Nafi SFT JSONL dataset")
    parser.add_argument("path", help="Path to the JSONL dataset")
    parser.add_argument(
        "--require-approved",
        action="store_true",
        help="Treat non-approved examples as errors (use for real training runs)",
    )
    parser.add_argument("--json", action="store_true", help="Print a JSON report")
    args = parser.parse_args(argv)

    errors, stats = validate_file(args.path, require_approved=args.require_approved)
    if args.json:
        print(json.dumps({"path": args.path, "stats": stats, "errors": errors}, indent=2))
    else:
        _print_report(args.path, stats, errors)
    return 0 if not errors else 1


if __name__ == "__main__":
    sys.exit(main())
