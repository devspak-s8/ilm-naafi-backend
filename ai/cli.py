#!/usr/bin/env python3
"""Ilm Nafi AI — local control CLI (run with the ai/.venv Python).

Examples (from the ai/ directory):
  python cli.py smoke
  python cli.py validate sample_data/sft_sample.jsonl
  python cli.py dryrun
  python cli.py train --dataset data/sft.jsonl --run-name sft-v1 --update-serve-config
  python cli.py eval --base-url https://...modal.run --model ilm-naafi
  python cli.py deploy
  python cli.py stop

Secrets live in Modal, never in this repo:
  huggingface-write -> HF_TOKEN
  ilm-naafi-ai      -> VLLM_API_KEY (also stored in ai/.env.local, gitignored)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

AI_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(AI_DIR))


def call_remote(fn: Any, *args: Any) -> Any:
    """Call a Modal function from a plain script (ephemeral app run)."""
    import asyncio

    import modal_app

    async def _go() -> Any:
        async with modal_app.app.run():
            return await fn.remote.aio(*args)

    return asyncio.run(_go())


def load_env_local() -> None:
    env_file = AI_DIR / ".env.local"
    if not env_file.exists():
        return
    # utf-8-sig: tolerate a BOM (PowerShell's Set-Content -Encoding UTF8 adds one).
    for line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def modal_cli(args: list[str], *, check: bool = True, timeout: float | None = None) -> str:
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    proc = subprocess.run(
        [sys.executable, "-m", "modal", *args],
        cwd=str(AI_DIR),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    out = (proc.stdout or "") + (proc.stderr or "")
    if check and proc.returncode != 0:
        raise RuntimeError(f"modal {' '.join(args)} failed ({proc.returncode}):\n{out}")
    return out


def read_api_key() -> str:
    load_env_local()
    key = os.environ.get("VLLM_API_KEY", "")
    if not key:
        raise RuntimeError(
            "VLLM_API_KEY not found. It is in Modal secret 'ilm-naafi-ai' "
            "and should be in ai/.env.local."
        )
    return key


def http_json(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    payload: Any = None,
    timeout: float = 60.0,
) -> tuple[int, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", **(headers or {})},
        method=method,
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, json.loads(raw) if raw else None


def wait_for_server(url: str, api_key: str, timeout_s: float = 900.0) -> dict[str, Any]:
    base = url.rstrip("/")
    deadline = time.time() + timeout_s
    last = "no response yet"
    while time.time() < deadline:
        try:
            status, body = http_json(
                "GET",
                f"{base}/v1/models",
                headers={"Authorization": f"Bearer {api_key}"},
                timeout=30,
            )
            if status == 200:
                return body
        except urllib.error.HTTPError as exc:
            last = f"HTTP {exc.code}"
            if exc.code == 401:
                raise RuntimeError("server rejected VLLM_API_KEY (401)") from exc
        except Exception as exc:  # connection refused / 503 while booting
            last = str(exc)
        time.sleep(5)
    raise RuntimeError(f"server not ready after {timeout_s:.0f}s ({last})")


def chat(url: str, api_key: str, model: str, prompt: str, max_tokens: int = 64) -> str:
    base = url.rstrip("/")
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0.2,
    }
    last_exc: Exception | None = None
    for _ in range(6):
        try:
            _, body = http_json(
                "POST",
                f"{base}/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                payload=payload,
                timeout=180,
            )
            return body["choices"][0]["message"]["content"] or ""
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 503:
                time.sleep(5)
                continue
            raise
        except Exception as exc:
            last_exc = exc
            time.sleep(5)
    raise RuntimeError(f"chat request failed: {last_exc}")


def get_server_url(deploy_output: str = "") -> str | None:
    try:
        import modal_app

        url = modal_app.Server.get_url()
        if url:
            return str(url).rstrip("/")
    except Exception:
        pass
    matches = re.findall(r"https://[^\s\"']+\.modal\.(?:run|direct)", deploy_output)
    return matches[-1].rstrip("/") if matches else None


# --- commands ---------------------------------------------------------------


def cmd_smoke(args: argparse.Namespace) -> int:
    import modal_app

    print(json.dumps(call_remote(modal_app.smoke), indent=2))
    return 0


def cmd_validate(args: argparse.Namespace) -> int:
    import validate_dataset

    argv = [args.dataset]
    if args.require_approved:
        argv.append("--require-approved")
    if args.json:
        argv.append("--json")
    return validate_dataset.main(argv)


def cmd_train(args: argparse.Namespace) -> int:
    import modal_app
    import validate_dataset

    dataset_path = Path(args.dataset)
    if not dataset_path.is_absolute():
        dataset_path = AI_DIR / dataset_path
    if not dataset_path.exists():
        print(f"error: dataset not found: {dataset_path}", file=sys.stderr)
        return 1

    require_approved = not args.allow_draft
    errors, stats = validate_dataset.validate_file(dataset_path, require_approved=require_approved)
    print("Local dataset validation:")
    print(json.dumps(stats, indent=2))
    if errors:
        print("Dataset validation failed:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    cfg = {
        "model_name": args.model_name,
        "run_name": args.run_name,
        "max_seq_length": args.max_seq_length,
        "lora_r": args.lora_r,
        "lora_alpha": args.lora_alpha,
        "learning_rate": args.learning_rate,
        "num_train_epochs": args.epochs,
        "max_steps": args.max_steps,
        "per_device_train_batch_size": args.batch_size,
        "gradient_accumulation_steps": args.grad_accum,
        "warmup_steps": args.warmup_steps,
        "allow_draft": args.allow_draft,
        "push_to_hub": not args.no_push,
        "hub_repo": args.hub_repo,
        "hub_private": not args.hub_public,
        "update_serve_config": args.update_serve_config,
    }
    print(f"Submitting Modal training job (model={args.model_name}, run={args.run_name}) ...")
    result = call_remote(modal_app.train, dataset_path.read_text(encoding="utf-8"), cfg)
    print(json.dumps(result, indent=2))
    return 0


def cmd_eval(args: argparse.Namespace) -> int:
    cmd = [sys.executable, str(AI_DIR / "eval" / "run_eval.py"), *args.eval_args]
    return subprocess.call(cmd)


def cmd_serve_config(args: argparse.Namespace) -> int:
    import modal_app

    cfg = {
        "base_model": args.base_model,
        "adapter_repo": args.adapter_repo,
        "served_model_name": args.served_model_name,
        "max_model_len": args.max_model_len,
    }
    print(json.dumps(call_remote(modal_app.write_serve_config, cfg), indent=2))
    return 0


def cmd_deploy(args: argparse.Namespace) -> int:
    out = modal_cli(["deploy", "modal_app.py"])
    print(out)
    url = get_server_url(out)
    if url:
        print(f"Server URL: {url}")
    return 0


def cmd_url(args: argparse.Namespace) -> int:
    url = get_server_url()
    if not url:
        print("No deployed server found (run: python cli.py deploy)")
        return 1
    print(url)
    return 0


def cmd_stop(args: argparse.Namespace) -> int:
    print(modal_cli(["app", "stop", "ilm-naafi-ai"], check=False))
    return 0


def cmd_dryrun(args: argparse.Namespace) -> int:
    """End-to-end tiny dry run: validate -> mock eval -> train tiny -> push adapter
    -> deploy vLLM with adapter -> live chat + eval -> clean up."""
    import modal_app
    import validate_dataset

    sample = AI_DIR / "sample_data" / "sft_sample.jsonl"
    results_dir = AI_DIR / "eval" / "results"

    print("=" * 70)
    print("[1/6] Local dataset validation")
    print("=" * 70)
    errors, stats = validate_dataset.validate_file(sample)
    print(json.dumps(stats, indent=2))
    if errors:
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print()
    print("=" * 70)
    print("[2/6] Local eval harness (mock mode)")
    print("=" * 70)
    rc = subprocess.call(
        [
            sys.executable,
            str(AI_DIR / "eval" / "run_eval.py"),
            "--mock",
            "--out",
            str(results_dir),
            "--label",
            "dryrun-mock",
        ]
    )
    if rc != 0:
        print("Mock eval harness failed", file=sys.stderr)
        return rc

    print()
    print("=" * 70)
    print("[3/6] Tiny QLoRA training on Modal (Unsloth, Qwen2.5-0.5B, 2 steps)")
    print("=" * 70)
    tiny_cfg = {
        "model_name": "unsloth/Qwen2.5-0.5B-Instruct",
        "run_name": "dryrun-tiny",
        "max_seq_length": 512,
        "lora_r": 8,
        "lora_alpha": 16,
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 1,
        "warmup_steps": 1,
        "max_steps": 2,
        "learning_rate": 2e-4,
        "allow_draft": True,
        "push_to_hub": True,
        "hub_repo": "ilm-naafi-dryrun-adapter",
        "hub_private": True,
        "update_serve_config": False,
    }
    train_result = call_remote(modal_app.train, sample.read_text(encoding="utf-8"), tiny_cfg)
    print(json.dumps(train_result, indent=2))
    adapter_repo = train_result.get("hub_repo")
    if not train_result.get("pushed") or not adapter_repo:
        print("HF Hub push did not happen; aborting", file=sys.stderr)
        return 1

    url = None
    try:
        print()
        print("=" * 70)
        print("[4/6] Writing dry-run serve config + deploying vLLM server on Modal")
        print("=" * 70)
        call_remote(
            modal_app.write_serve_config,
            {
                "base_model": tiny_cfg["model_name"],
                "adapter_repo": adapter_repo,
                "served_model_name": "ilm-naafi",
                "max_model_len": 1024,
            },
        )
        deploy_out = modal_cli(["deploy", "modal_app.py"])
        print(deploy_out)
        url = get_server_url(deploy_out)
        if not url:
            print("Could not determine deployed server URL", file=sys.stderr)
            return 1
        print(f"Server URL: {url}")

        print()
        print("=" * 70)
        print("[5/6] Testing the live endpoint (models, chat, eval harness)")
        print("=" * 70)
        api_key = read_api_key()
        models = wait_for_server(url, api_key)
        model_ids = [m.get("id") for m in models.get("data", [])]
        print(f"Models served: {model_ids}")
        if "ilm-naafi" not in model_ids:
            print("WARNING: expected model 'ilm-naafi' (adapter) in /v1/models", file=sys.stderr)
        reply = chat(url, api_key, "ilm-naafi", "Say hello in one short sentence.")
        print(f"Chat reply: {reply[:200]!r}")

        print()
        print("Running the eval harness against the live endpoint "
              "(tiny 0.5B model trained 2 steps - low scores are expected) ...")
        subprocess.call(
            [
                sys.executable,
                str(AI_DIR / "eval" / "run_eval.py"),
                "--base-url",
                url,
                "--model",
                "ilm-naafi",
                "--api-key",
                api_key,
                "--max-tokens",
                "128",
                "--out",
                str(results_dir),
                "--label",
                "dryrun-live",
            ]
        )
        print()
        print("=" * 70)
        print("[6/6] Cleanup")
        print("=" * 70)
    finally:
        try:
            call_remote(
                modal_app.write_serve_config,
                {
                    "base_model": modal_app.DEFAULT_BASE_MODEL,
                    "adapter_repo": "",
                    "served_model_name": "ilm-naafi",
                    "max_model_len": 4096,
                },
            )
            print("  restored default serve config (Qwen2.5-7B-Instruct, no adapter)")
        except Exception as exc:
            print(f"  warning: could not restore serve config: {exc}")

        if args.keep_artifacts:
            print("  keeping dry-run artifacts (--keep-artifacts)")
        else:
            try:
                call_remote(modal_app.delete_hf_repo, adapter_repo)
                print(f"  deleted dry-run adapter repo: {adapter_repo}")
            except Exception as exc:
                print(f"  warning: could not delete dry-run adapter repo: {exc}")
            try:
                modal_cli(["app", "stop", modal_app.APP_NAME], check=False)
                print("  stopped Modal app")
            except Exception as exc:
                print(f"  warning: could not stop app: {exc}")

    print()
    print("Dry run complete: dataset -> train -> HF Hub -> vLLM -> eval all proven.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Ilm Nafi AI control CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("smoke", help="CPU smoke test on Modal (secrets, app)")
    p.set_defaults(func=cmd_smoke)

    p = sub.add_parser("validate", help="Validate a dataset JSONL locally")
    p.add_argument("dataset")
    p.add_argument("--require-approved", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_validate)

    p = sub.add_parser("train", help="Submit a QLoRA training job to Modal")
    p.add_argument("--dataset", required=True)
    p.add_argument("--model-name", default="unsloth/Qwen2.5-7B-Instruct")
    p.add_argument("--run-name", default="sft")
    p.add_argument("--max-seq-length", type=int, default=2048)
    p.add_argument("--lora-r", type=int, default=16)
    p.add_argument("--lora-alpha", type=int, default=32)
    p.add_argument("--learning-rate", type=float, default=2e-4)
    p.add_argument("--epochs", type=float, default=1.0)
    p.add_argument("--max-steps", type=int, default=0)
    p.add_argument("--batch-size", type=int, default=2)
    p.add_argument("--grad-accum", type=int, default=4)
    p.add_argument("--warmup-steps", type=int, default=5)
    p.add_argument("--allow-draft", action="store_true", help="Dry runs only: train on draft examples too")
    p.add_argument("--no-push", action="store_true", help="Do not push the adapter to Hugging Face")
    p.add_argument("--hub-repo", default="", help="HF repo name (default <user>/ilm-naafi-adapter)")
    p.add_argument("--hub-public", action="store_true", help="Make the HF repo public")
    p.add_argument("--update-serve-config", action="store_true", help="Point the server at this adapter")
    p.set_defaults(func=cmd_train)

    p = sub.add_parser("eval", help="Run the eval harness (args forwarded to eval/run_eval.py)")
    p.add_argument("eval_args", nargs=argparse.REMAINDER)
    p.set_defaults(func=cmd_eval)

    p = sub.add_parser("serve-config", help="Write /data/serve_config.json for the vLLM server")
    p.add_argument("--base-model", default="unsloth/Qwen2.5-7B-Instruct")
    p.add_argument("--adapter-repo", default="")
    p.add_argument("--served-model-name", default="ilm-naafi")
    p.add_argument("--max-model-len", type=int, default=4096)
    p.set_defaults(func=cmd_serve_config)

    p = sub.add_parser("deploy", help="Deploy the vLLM server to Modal")
    p.set_defaults(func=cmd_deploy)

    p = sub.add_parser("url", help="Print the deployed server URL")
    p.set_defaults(func=cmd_url)

    p = sub.add_parser("stop", help="Stop the deployed Modal app")
    p.set_defaults(func=cmd_stop)

    p = sub.add_parser("dryrun", help="End-to-end tiny dry run of the whole pipeline")
    p.add_argument("--keep-artifacts", action="store_true", help="Keep the dry-run adapter repo and deployed app")
    p.set_defaults(func=cmd_dryrun)

    return parser


def main(argv: list[str] | None = None) -> int:
    load_env_local()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except KeyboardInterrupt:
        print("Interrupted", file=sys.stderr)
        return 130
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
