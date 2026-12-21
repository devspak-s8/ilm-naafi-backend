"""Ilm Nafi — Unsloth QLoRA SFT training (runs inside the Modal container).

Entry point: run_training(dataset_jsonl: str, config: dict | None) -> dict

The dataset JSONL is validated with validate_dataset.py. Only examples with
metadata.review_status == "approved" are trained on, unless allow_draft=True
(dry runs only). The resulting LoRA adapter is saved to the Modal volume and
optionally pushed to the Hugging Face Hub as a private repo.
"""

from __future__ import annotations

import dataclasses
import inspect
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_CONFIG: dict[str, Any] = {
    "model_name": "unsloth/Qwen2.5-7B-Instruct",
    "run_name": "sft",
    "max_seq_length": 2048,
    "load_in_4bit": True,
    "lora_r": 16,
    "lora_alpha": 32,
    "lora_dropout": 0.0,
    "learning_rate": 2e-4,
    "num_train_epochs": 1.0,
    "max_steps": 0,  # 0 = train for num_train_epochs
    "per_device_train_batch_size": 2,
    "gradient_accumulation_steps": 4,
    "warmup_steps": 5,
    "weight_decay": 0.001,
    "logging_steps": 1,
    "seed": 3407,
    "packing": False,
    "allow_draft": False,
    "push_to_hub": True,
    "hub_repo": "",  # "" -> <hf-user>/ilm-naafi-adapter; "name" -> <hf-user>/name
    "hub_private": True,
    "update_serve_config": False,
    "data_dir": "/data",
    "hf_cache": "/root/.cache/huggingface",
}

LORA_TARGET_MODULES = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
    "gate_proj",
    "up_proj",
    "down_proj",
]


def parse_dataset(dataset_jsonl: str, allow_draft: bool) -> tuple[list[dict[str, Any]], list[str]]:
    """Validate and filter a JSONL dataset. Returns (examples, errors)."""
    from validate_dataset import validate_example

    examples: list[dict[str, Any]] = []
    errors: list[str] = []
    seen: set[str] = set()

    for line_no, raw in enumerate(dataset_jsonl.splitlines(), start=1):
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


def run_training(dataset_jsonl: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = {**DEFAULT_CONFIG, **(config or {})}
    started = time.time()

    examples, errors = parse_dataset(dataset_jsonl, bool(cfg["allow_draft"]))
    if errors:
        raise ValueError("Dataset validation failed:\n" + "\n".join(errors[:50]))

    # Unsloth patches transformers/trl, so import it before them.
    import unsloth  # noqa: F401
    import torch
    from datasets import Dataset
    from trl import SFTConfig, SFTTrainer
    from unsloth import FastLanguageModel

    token = os.environ.get("HF_TOKEN")
    print(f"[train] loading model {cfg['model_name']} ...")
    # HF_TOKEN is already in the container env (Modal secret huggingface-write).
    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=cfg["model_name"],
        max_seq_length=int(cfg["max_seq_length"]),
        dtype=None,
        load_in_4bit=bool(cfg["load_in_4bit"]),
    )

    # Format each conversation with the model's own chat template.
    texts: list[dict[str, str]] = []
    for ex in examples:
        text = tokenizer.apply_chat_template(
            ex["messages"], tokenize=False, add_generation_prompt=False
        )
        texts.append({"text": text})
    train_dataset = Dataset.from_list(texts)

    model = FastLanguageModel.get_peft_model(
        model,
        r=int(cfg["lora_r"]),
        target_modules=LORA_TARGET_MODULES,
        lora_alpha=int(cfg["lora_alpha"]),
        lora_dropout=float(cfg["lora_dropout"]),
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=int(cfg["seed"]),
    )

    run_dir = Path(cfg["data_dir"]) / "checkpoints" / str(cfg["run_name"])
    run_dir.mkdir(parents=True, exist_ok=True)
    output_dir = run_dir / "trainer"

    # TRL renamed max_seq_length -> max_length (and tokenizer -> processing_class);
    # pick whichever this installed version supports.
    field_names = {f.name for f in dataclasses.fields(SFTConfig)}
    length_key = "max_length" if "max_length" in field_names else "max_seq_length"
    use_bf16 = bool(torch.cuda.is_available() and torch.cuda.is_bf16_supported())
    sft_kwargs: dict[str, Any] = {
        "output_dir": str(output_dir),
        "per_device_train_batch_size": int(cfg["per_device_train_batch_size"]),
        "gradient_accumulation_steps": int(cfg["gradient_accumulation_steps"]),
        "warmup_steps": int(cfg["warmup_steps"]),
        "learning_rate": float(cfg["learning_rate"]),
        "logging_steps": int(cfg["logging_steps"]),
        "optim": "adamw_8bit",
        "weight_decay": float(cfg["weight_decay"]),
        "lr_scheduler_type": "linear",
        "seed": int(cfg["seed"]),
        "report_to": "none",
        "save_strategy": "no",
        "dataset_text_field": "text",
        "packing": bool(cfg["packing"]),
        "bf16": use_bf16,
        "fp16": not use_bf16,
        length_key: int(cfg["max_seq_length"]),
    }
    if int(cfg["max_steps"]) > 0:
        sft_kwargs["max_steps"] = int(cfg["max_steps"])
    else:
        sft_kwargs["num_train_epochs"] = float(cfg["num_train_epochs"])

    trainer_params = inspect.signature(SFTTrainer.__init__).parameters
    trainer_kwargs: dict[str, Any] = {
        "model": model,
        "train_dataset": train_dataset,
        "args": SFTConfig(**sft_kwargs),
    }
    if "processing_class" in trainer_params:
        trainer_kwargs["processing_class"] = tokenizer
    elif "tokenizer" in trainer_params:
        trainer_kwargs["tokenizer"] = tokenizer

    print(
        f"[train] starting: run={cfg['run_name']} examples={len(examples)} "
        f"model={cfg['model_name']}"
    )
    trainer = SFTTrainer(**trainer_kwargs)
    train_result = trainer.train()
    metrics = dict(getattr(train_result, "metrics", {}) or {})
    print(f"[train] finished: {metrics}")

    # Save the LoRA adapter + tokenizer locally on the Modal volume.
    adapter_dir = run_dir / "adapter"
    adapter_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    status_counts: dict[str, int] = {}
    for ex in examples:
        key = ex["metadata"]["review_status"]
        status_counts[key] = status_counts.get(key, 0) + 1

    finished_at = datetime.now(timezone.utc).isoformat()
    meta: dict[str, Any] = {
        "run_name": cfg["run_name"],
        "base_model": cfg["model_name"],
        "finished_at": finished_at,
        "duration_seconds": round(time.time() - started, 1),
        "examples": len(examples),
        "review_status_counts": status_counts,
        "categories": _count(examples, "category"),
        "levels": _count(examples, "level"),
        "config": cfg,
        "metrics": metrics,
    }
    (run_dir / "run_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

    # Simple model card that travels with the adapter to the Hub.
    card = f"""---
base_model: {cfg['model_name']}
library_name: peft
tags:
  - ilm-naafi
  - islamic-learning
  - lora
---

# Ilm Nafi adapter — {cfg['run_name']}

LoRA adapter fine-tuned with Unsloth QLoRA from `{cfg['model_name']}`.

- Training examples: {len(examples)} ({status_counts})
- Categories: {meta['categories']}
- LoRA: r={cfg['lora_r']}, alpha={cfg['lora_alpha']}, dropout={cfg['lora_dropout']}
- Learning rate: {cfg['learning_rate']}, max_steps: {cfg['max_steps']}, epochs: {cfg['num_train_epochs']}
- Final metrics: {metrics}
- Finished at: {finished_at}

> Status: scaffold / dry-run artifact unless produced from scholar-approved data.
"""
    (adapter_dir / "README.md").write_text(card, encoding="utf-8")

    # Push the adapter to the Hugging Face Hub (private repo by default).
    pushed = False
    hub_repo = str(cfg["hub_repo"] or "")
    if cfg["push_to_hub"] and token:
        from huggingface_hub import HfApi

        api = HfApi(token=token)
        user = api.whoami()["name"]
        if not hub_repo:
            hub_repo = f"{user}/ilm-naafi-adapter"
        elif "/" not in hub_repo:
            hub_repo = f"{user}/{hub_repo}"
        api.create_repo(repo_id=hub_repo, private=bool(cfg["hub_private"]), exist_ok=True)
        api.upload_folder(
            folder_path=str(adapter_dir),
            repo_id=hub_repo,
            commit_message=f"Upload adapter ({cfg['run_name']})",
        )
        pushed = True
        print(f"[train] adapter pushed to https://huggingface.co/{hub_repo}")
    elif cfg["push_to_hub"] and not token:
        print("[train] WARNING: push_to_hub requested but HF_TOKEN is not set; skipped")

    if cfg["update_serve_config"] and pushed:
        serve_cfg = {
            "base_model": cfg["model_name"],
            "adapter_repo": hub_repo,
            "served_model_name": "ilm-naafi",
        }
        (Path(cfg["data_dir"]) / "serve_config.json").write_text(
            json.dumps(serve_cfg, indent=2), encoding="utf-8"
        )
        print("[train] updated /data/serve_config.json")

    return {
        "run_name": cfg["run_name"],
        "base_model": cfg["model_name"],
        "adapter_dir": str(adapter_dir),
        "hub_repo": hub_repo if pushed else None,
        "pushed": pushed,
        "examples": len(examples),
        "review_status_counts": status_counts,
        "metrics": metrics,
        "duration_seconds": meta["duration_seconds"],
    }


def _count(examples: list[dict[str, Any]], key: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for ex in examples:
        val = str(ex["metadata"].get(key, "unknown"))
        out[val] = out.get(val, 0) + 1
    return out
