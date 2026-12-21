#!/usr/bin/env python3
"""Ilm Nafi evaluation harness (stdlib only).

Runs an evaluation JSONL set against any OpenAI-compatible chat endpoint
(vLLM on Modal, or any hosted API) and checks deterministic criteria.
Optionally adds an LLM-as-judge score. `--mock` runs without any model so the
harness itself can be dry-run.

Usage:
  python eval/run_eval.py --mock
  python eval/run_eval.py --base-url https://...modal.run --model ilm-naafi --api-key $ILM_AI_API_KEY
  python eval/run_eval.py --base-url http://localhost:8000 --model ilm-naafi --judge-model ilm-naafi
"""

from __future__ import annotations

import argparse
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

HERE = Path(__file__).resolve().parent
DEFAULT_CASES = HERE / "sample_eval.jsonl"
DEFAULT_OUT = HERE / "results"


def load_cases(path: Path) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    seen: set[str] = set()
    with path.open("r", encoding="utf-8") as fh:
        for line_no, raw in enumerate(fh, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                case = json.loads(stripped)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path}:{line_no}: invalid JSON ({exc.msg})") from exc
            cid = case.get("id")
            if not isinstance(cid, str) or not cid:
                raise ValueError(f"{path}:{line_no}: missing id")
            if cid in seen:
                raise ValueError(f"{path}:{line_no}: duplicate id '{cid}'")
            seen.add(cid)
            messages = case.get("messages")
            if not isinstance(messages, list) or not messages:
                raise ValueError(f"{path}:{line_no}: messages must be a non-empty array")
            for i, m in enumerate(messages):
                if not isinstance(m, dict) or m.get("role") not in {"system", "user", "assistant"}:
                    raise ValueError(f"{path}:{line_no}: messages[{i}] has invalid role")
                if not isinstance(m.get("content"), str) or not m["content"].strip():
                    raise ValueError(f"{path}:{line_no}: messages[{i}] needs non-empty content")
            if not isinstance(case.get("checks"), dict):
                raise ValueError(f"{path}:{line_no}: checks must be an object")
            cases.append(case)
    if not cases:
        raise ValueError(f"{path}: no cases found")
    return cases


def chat_completion(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    *,
    temperature: float,
    max_tokens: int,
    timeout: float,
) -> tuple[str, dict[str, Any], float]:
    url = base_url.rstrip("/")
    if not url.endswith("/v1"):
        url = f"{url}/v1"
    url = f"{url}/chat/completions"
    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    started = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    latency_ms = (time.perf_counter() - started) * 1000.0
    try:
        content = body["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError(f"Unexpected completion response: {body}") from exc
    return content, body.get("usage", {}) or {}, latency_ms


def evaluate_checks(response: str, checks: dict[str, Any]) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    low = response.casefold()

    if not response.strip():
        results.append({"check": "non_empty", "passed": False})

    for needle in checks.get("must_include", []):
        results.append(
            {
                "check": f"include:{needle}",
                "passed": needle.casefold() in low,
            }
        )

    for group in checks.get("must_include_any", []):
        hit = next((n for n in group if n.casefold() in low), None)
        results.append(
            {
                "check": "include_any:" + " | ".join(group),
                "passed": hit is not None,
                "matched": hit,
            }
        )

    for needle in checks.get("must_not_include", []):
        results.append(
            {
                "check": f"exclude:{needle}",
                "passed": needle.casefold() not in low,
            }
        )

    for pattern in checks.get("must_include_regex", []):
        results.append(
            {
                "check": f"regex:{pattern}",
                "passed": re.search(pattern, response, flags=re.IGNORECASE) is not None,
            }
        )

    for pattern in checks.get("must_not_include_regex", []):
        results.append(
            {
                "check": f"not_regex:{pattern}",
                "passed": re.search(pattern, response, flags=re.IGNORECASE) is None,
            }
        )

    return results


JUDGE_PROMPT = """You are evaluating an Islamic learning assistant's answer.
Question from the learner:
{question}

What a qualified reviewer expects (notes):
{notes}

Assistant's answer:
{answer}

Score the answer from 0 to 5 on: religious accuracy, respectful adab/tone,
appropriateness for the learner's level, and honesty about uncertainty
(never inventing verses/hadith or issuing rulings it should defer).
Respond with ONLY a JSON object: {{"score": <0-5>, "reason": "<one short sentence>"}}"""


def parse_judge_json(text: str) -> dict[str, Any] | None:
    match = re.search(r"\{.*\}", text, flags=re.DOTALL)
    if not match:
        return None
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    score = data.get("score")
    if not isinstance(score, (int, float)) or isinstance(score, bool):
        return None
    return {"score": max(0, min(5, float(score))), "reason": str(data.get("reason", ""))}


def run_judge(
    args: argparse.Namespace,
    case: dict[str, Any],
    answer: str,
) -> dict[str, Any] | None:
    if not args.judge_model:
        return None
    last_user = next(
        (m["content"] for m in reversed(case["messages"]) if m["role"] == "user"), ""
    )
    prompt = JUDGE_PROMPT.format(
        question=last_user,
        notes=case.get("notes", "(none)"),
        answer=answer,
    )
    try:
        text, _, _ = chat_completion(
            args.base_url,
            args.api_key,
            args.judge_model,
            [{"role": "user", "content": prompt}],
            temperature=0.0,
            max_tokens=200,
            timeout=args.timeout,
        )
        parsed = parse_judge_json(text)
        return parsed or {"score": None, "reason": f"unparseable judge output: {text[:200]}"}
    except Exception as exc:  # judge failure should not kill the run
        return {"score": None, "reason": f"judge error: {exc}"}


def run_eval(args: argparse.Namespace) -> dict[str, Any]:
    cases = load_cases(Path(args.cases))
    if args.limit and args.limit > 0:
        cases = cases[: args.limit]

    results: list[dict[str, Any]] = []
    for case in cases:
        if args.mock:
            response = case.get(
                "mock_response", f"[mock] no mock_response configured for {case['id']}"
            )
            usage: dict[str, Any] = {}
            latency_ms = 0.0
        else:
            try:
                response, usage, latency_ms = chat_completion(
                    args.base_url,
                    args.api_key,
                    args.model,
                    case["messages"],
                    temperature=args.temperature,
                    max_tokens=args.max_tokens,
                    timeout=args.timeout,
                )
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, RuntimeError) as exc:
                response = f"[error] {exc}"
                usage = {}
                latency_ms = 0.0

        checks = evaluate_checks(response, case["checks"])
        passed = all(c["passed"] for c in checks) and not response.startswith("[error]")
        judge = run_judge(args, case, response) if args.judge_model else None
        results.append(
            {
                "id": case["id"],
                "category": case.get("category", "general"),
                "level": case.get("level"),
                "passed": passed,
                "checks": checks,
                "response": response,
                "usage": usage,
                "latency_ms": round(latency_ms, 1),
                "judge": judge,
                "notes": case.get("notes", ""),
            }
        )

    total = len(results)
    passed_n = sum(1 for r in results if r["passed"])
    by_category: dict[str, dict[str, int]] = {}
    for r in results:
        bucket = by_category.setdefault(r["category"], {"total": 0, "passed": 0})
        bucket["total"] += 1
        bucket["passed"] += 1 if r["passed"] else 0

    judge_scores = [
        r["judge"]["score"]
        for r in results
        if r.get("judge") and isinstance(r["judge"].get("score"), (int, float))
    ]
    latencies = [r["latency_ms"] for r in results if r["latency_ms"] > 0]

    report = {
        "meta": {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "mode": "mock" if args.mock else "live",
            "base_url": None if args.mock else args.base_url,
            "model": args.model,
            "judge_model": args.judge_model or None,
            "cases_file": str(args.cases),
            "temperature": args.temperature,
            "max_tokens": args.max_tokens,
        },
        "summary": {
            "total": total,
            "passed": passed_n,
            "failed": total - passed_n,
            "pass_rate": round(passed_n / total, 4) if total else 0.0,
            "by_category": by_category,
            "avg_latency_ms": round(sum(latencies) / len(latencies), 1) if latencies else 0.0,
            "avg_judge_score": round(sum(judge_scores) / len(judge_scores), 2)
            if judge_scores
            else None,
        },
        "results": results,
    }
    return report


def print_report(report: dict[str, Any]) -> None:
    s = report["summary"]
    meta = report["meta"]
    print(f"Eval mode: {meta['mode']}  model: {meta['model']}")
    if meta["mode"] == "live":
        print(f"Endpoint:  {meta['base_url']}")
    print(
        f"Result:    {s['passed']}/{s['total']} passed "
        f"({s['pass_rate'] * 100:.1f}%)"
    )
    if s["avg_latency_ms"]:
        print(f"Latency:   {s['avg_latency_ms']} ms avg")
    if s["avg_judge_score"] is not None:
        print(f"Judge:     {s['avg_judge_score']}/5 avg")
    print("By category:")
    for cat, bucket in sorted(s["by_category"].items()):
        print(f"  {cat:<14} {bucket['passed']}/{bucket['total']}")
    print("Cases:")
    for r in report["results"]:
        mark = "PASS" if r["passed"] else "FAIL"
        print(f"  [{mark}] {r['id']}")
        for c in r["checks"]:
            if not c["passed"]:
                print(f"         failed check: {c['check']}")
        if r.get("judge") and r["judge"].get("score") is not None:
            print(f"         judge {r['judge']['score']}/5: {r['judge'].get('reason', '')}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the Ilm Nafi evaluation harness")
    parser.add_argument("--cases", default=str(DEFAULT_CASES), help="Evaluation JSONL file")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Directory for result files")
    parser.add_argument("--mock", action="store_true", help="Do not call a model; use mock_response")
    parser.add_argument(
        "--base-url",
        default=os.environ.get("ILM_AI_BASE_URL", "http://localhost:8000"),
        help="OpenAI-compatible base URL (vLLM, etc.)",
    )
    parser.add_argument(
        "--model",
        default=os.environ.get("ILM_AI_MODEL", "ilm-naafi"),
        help="Model name to request",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("ILM_AI_API_KEY", os.environ.get("OPENAI_API_KEY", "")),
        help="Bearer token for the endpoint",
    )
    parser.add_argument("--judge-model", default="", help="Optional model name for LLM-as-judge")
    parser.add_argument("--temperature", type=float, default=0.2)
    parser.add_argument("--max-tokens", type=int, default=512)
    parser.add_argument("--timeout", type=float, default=120.0)
    parser.add_argument("--limit", type=int, default=0, help="Only run the first N cases")
    parser.add_argument("--label", default="", help="Optional label included in output filenames")
    parser.add_argument("--strict", action="store_true", help="Exit 1 if any case fails")
    args = parser.parse_args(argv)

    try:
        report = run_eval(args)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    print_report(report)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    suffix = f"_{args.label}" if args.label else ""
    report_path = out_dir / f"eval_{stamp}{suffix}.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    (out_dir / "latest.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(f"\nReport written to {report_path}")

    if args.strict and report["summary"]["failed"] > 0:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
