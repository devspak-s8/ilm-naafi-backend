"""Ilm Nafi AI — Modal app: Unsloth QLoRA training + vLLM serving.

Deployed app: "ilm-naafi-ai"

Secrets (already created in the Modal workspace):
  - huggingface-write : HF_TOKEN (Hugging Face write token)
  - ilm-naafi-ai      : VLLM_API_KEY (bearer token for the vLLM endpoint)

Volumes:
  - ilm-naafi-hf-cache  -> /root/.cache/huggingface (model/adapter cache)
  - ilm-naafi-ai-data   -> /data (checkpoints, run metadata, serve_config.json)

Most users should drive this through ai/cli.py (see ai/README.md) rather than
calling Modal directly. To run this file directly:

  modal run modal_app.py            # CPU smoke test
  modal deploy modal_app.py         # deploy the vLLM server
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import modal

APP_NAME = "ilm-naafi-ai"
HF_CACHE = "/root/.cache/huggingface"
DATA_DIR = "/data"
VLLM_PORT = 8000

DEFAULT_BASE_MODEL = "unsloth/Qwen2.5-7B-Instruct"
DEFAULT_SERVED_NAME = "ilm-naafi"

app = modal.App(APP_NAME)

hf_cache_vol = modal.Volume.from_name("ilm-naafi-hf-cache", create_if_missing=True)
data_vol = modal.Volume.from_name("ilm-naafi-ai-data", create_if_missing=True)

hf_secret = modal.Secret.from_name("huggingface-write")  # HF_TOKEN
ai_secret = modal.Secret.from_name("ilm-naafi-ai")  # VLLM_API_KEY

# --- images -----------------------------------------------------------------

smoke_image = modal.Image.debian_slim(python_version="3.12").uv_pip_install(
    "huggingface_hub"
)

# Let `unsloth` pull its own compatible transformers/trl/torch/datasets pins.
# Requesting those packages explicitly makes uv resolve their newest versions
# and backtrack to an old unsloth that breaks on transformers 5.x
# ("NameError: name 'auto_docstring' is not defined").
train_image = (
    modal.Image.debian_slim(python_version="3.11")
    .uv_pip_install(
        "unsloth",
        "unsloth_zoo",
        "sentencepiece",
        "hf-transfer",
    )
    .env({"HF_HOME": HF_CACHE, "HF_XET_HIGH_PERFORMANCE": "1"})
    .add_local_python_source("train", "validate_dataset")
)

vllm_image = (
    modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
    .entrypoint([])
    .uv_pip_install("vllm", "huggingface_hub[hf_transfer]")
    .env(
        {
            "HF_HOME": HF_CACHE,
            "HF_XET_HIGH_PERFORMANCE": "1",
        }
    )
)


# --- functions --------------------------------------------------------------


@app.function(image=smoke_image, secrets=[hf_secret, ai_secret], timeout=120)
def smoke() -> dict[str, Any]:
    """Cheap CPU check that Modal, secrets and volumes are reachable."""
    return {
        "python": sys.version.split()[0],
        "hf_token_present": bool(os.environ.get("HF_TOKEN")),
        "vllm_api_key_present": bool(os.environ.get("VLLM_API_KEY")),
        "app": APP_NAME,
    }


@app.function(
    image=train_image,
    gpu="L4",
    volumes={HF_CACHE: hf_cache_vol, DATA_DIR: data_vol},
    secrets=[hf_secret],
    timeout=6 * 60 * 60,
    retries=modal.Retries(max_retries=2, initial_delay=5.0),
)
def train(dataset_jsonl: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Run Unsloth QLoRA SFT on the JSONL dataset text. Returns a summary dict."""
    from train import run_training

    result = run_training(dataset_jsonl, config)
    data_vol.commit()
    hf_cache_vol.commit()
    return result


@app.function(image=smoke_image, volumes={DATA_DIR: data_vol}, timeout=120)
def write_serve_config(config: dict[str, Any]) -> dict[str, Any]:
    """Write /data/serve_config.json (read by the vLLM server at startup)."""
    path = Path(DATA_DIR) / "serve_config.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(config, indent=2), encoding="utf-8")
    data_vol.commit()
    return config


@app.function(image=smoke_image, secrets=[hf_secret], timeout=120)
def delete_hf_repo(repo_id: str) -> dict[str, Any]:
    """Delete a Hugging Face model repo (used to clean up dry-run artifacts)."""
    from huggingface_hub import HfApi

    api = HfApi(token=os.environ["HF_TOKEN"])
    api.delete_repo(repo_id=repo_id, repo_type="model")
    return {"deleted": repo_id}


def _read_serve_config() -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "base_model": os.environ.get("ILM_BASE_MODEL", DEFAULT_BASE_MODEL),
        "adapter_repo": os.environ.get("ILM_ADAPTER_REPO", ""),
        "served_model_name": DEFAULT_SERVED_NAME,
        "max_model_len": 4096,
    }
    path = Path(DATA_DIR) / "serve_config.json"
    if path.exists():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg.update(loaded)
        except Exception as exc:  # never let a bad config crash the server silently
            print(f"[serve] ignoring invalid serve_config.json: {exc}")
    return cfg


# --- vLLM server ------------------------------------------------------------


@app.server(
    image=vllm_image,
    gpu="L4",
    volumes={HF_CACHE: hf_cache_vol, DATA_DIR: data_vol},
    secrets=[hf_secret, ai_secret],
    port=VLLM_PORT,
    startup_timeout=15 * 60,
    scaledown_window=15 * 60,
    target_concurrency=20,
    unauthenticated=True,
)
class Server:
    """OpenAI-compatible vLLM endpoint protected by VLLM_API_KEY."""

    @modal.enter()
    def start(self) -> None:
        cfg = _read_serve_config()
        base_model = str(cfg["base_model"])
        adapter_repo = str(cfg.get("adapter_repo") or "")
        served_name = str(cfg.get("served_model_name") or DEFAULT_SERVED_NAME)
        max_model_len = int(cfg.get("max_model_len") or 4096)
        api_key = os.environ.get("VLLM_API_KEY", "")
        token = os.environ.get("HF_TOKEN")

        cmd = [
            "vllm",
            "serve",
            base_model,
            "--host",
            "0.0.0.0",
            "--port",
            str(VLLM_PORT),
            "--max-model-len",
            str(max_model_len),
            "--gpu-memory-utilization",
            "0.90",
            "--served-model-name",
            f"{served_name}-base" if adapter_repo else served_name,
        ]
        if api_key:
            cmd += ["--api-key", api_key]

        if adapter_repo:
            from huggingface_hub import snapshot_download

            print(f"[serve] downloading LoRA adapter {adapter_repo} ...")
            adapter_dir = snapshot_download(repo_id=adapter_repo, token=token)
            cmd += [
                "--enable-lora",
                "--lora-modules",
                f"{served_name}={adapter_dir}",
                "--max-lora-rank",
                "32",
                "--max-loras",
                "4",
            ]

        # Never log the API key.
        display = [("***" if api_key and part == api_key else part) for part in cmd]
        print("[serve] launching:", " ".join(display), flush=True)
        self.process = subprocess.Popen(cmd)

    @modal.exit()
    def stop(self) -> None:
        proc = getattr(self, "process", None)
        if proc is not None:
            proc.terminate()


@app.local_entrypoint()
def main() -> None:
    print(smoke.remote())
