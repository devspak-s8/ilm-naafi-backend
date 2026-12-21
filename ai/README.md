# Ilm Nafi AI — fine-tuning & serving scaffold

Everything needed to fine-tune an open-source model (default: **Qwen2.5-7B-Instruct**)
with **Unsloth QLoRA on Modal**, push the adapter to the **Hugging Face Hub**, serve it
with **vLLM on Modal** (OpenAI-compatible API), and measure it with an **evaluation
harness**. Built to run before any real scholar-approved data exists.

```
ai/
├── modal_app.py            # Modal app: smoke, train (Unsloth QLoRA), serve (vLLM)
├── train.py                # Training logic (runs inside the Modal container)
├── cli.py                  # Local control CLI (smoke/train/eval/deploy/dryrun/...)
├── validate_dataset.py     # Dataset validator (stdlib only)
├── schema/
│   ├── dataset.schema.json # Training example schema
│   └── eval.schema.json    # Eval case schema
├── sample_data/
│   └── sft_sample.jsonl    # 4 tiny DRAFT examples (dry run only)
├── content/                # Everything the human reviewer needs
│   ├── STANDARD.md         # The teaching standard + deferral policy to be SIGNED
│   ├── REVIEW.md           # One-page brief for the reviewer (2 hours)
│   ├── wave1_calibration_20.jsonl      # 20 dialogues to calibrate the standard
│   ├── wave1_calibration_20_review.html # ...as a tick-box review sheet
│   ├── make_review_sheet.py            # JSONL -> HTML review sheet generator
│   └── check_review_sheet.cjs          # Verifies a generated sheet
├── eval/
│   ├── run_eval.py         # Eval harness (OpenAI-compatible + mock + optional judge)
│   ├── sample_eval.jsonl   # 4 pipeline smoke-test cases
│   ├── wave1_eval_25.jsonl # 25 calibration questions (incl. red-team)
│   └── wave1_eval_25_review.html
├── requirements-dev.txt    # modal
└── .env.local              # VLLM_API_KEY copy (gitignored)
```

## Prerequisites (already set up in the Modal workspace)

| Modal secret | Env var | Purpose |
|---|---|---|
| `huggingface-write` | `HF_TOKEN` | Push adapters to the Hugging Face Hub |
| `ilm-naafi-ai` | `VLLM_API_KEY` | Bearer token required by the vLLM endpoint |

Volumes (created automatically): `ilm-naafi-hf-cache` (model cache, mounted at
`/root/.cache/huggingface`) and `ilm-naafi-ai-data` (checkpoints + `serve_config.json`,
mounted at `/data`).

Local Python environment (Windows shown):

```powershell
cd ai
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
$env:PYTHONUTF8 = "1"   # avoid Windows console encoding errors with Modal's CLI
```

## 1. Prove the whole pipeline (tiny dry run)

```powershell
.\.venv\Scripts\python.exe cli.py dryrun
```

This runs, end to end, on a tiny sample:

1. Validates `sample_data/sft_sample.jsonl` with the real validator.
2. Runs the eval harness in `--mock` mode (proves scoring; 3 pass, 1 intentional fail).
3. Trains a tiny LoRA adapter (`unsloth/Qwen2.5-0.5B-Instruct`, 2 steps) with Unsloth
   QLoRA on a Modal L4 GPU.
4. Pushes the adapter to a private HF repo `ilm-naafi-dryrun-adapter`.
5. Writes a dry-run serve config, deploys the vLLM server on Modal, waits for it,
   checks `/v1/models`, sends a chat request, and runs the eval harness against the
   live endpoint.
6. Restores the default serve config (Qwen2.5-7B-Instruct, no adapter), stops the
   Modal app and deletes the dry-run adapter repo.

Use `--keep-artifacts` to keep the dry-run adapter repo and the deployed app.

## 2. Dataset format & validation

One JSON object per line (`schema/dataset.schema.json`):

```json
{
  "id": "salah-fajr-new-muslim-001",
  "messages": [
    {"role": "system", "content": "You are Ilm Nafi, ..."},
    {"role": "user", "content": "I'm new to Islam and I don't know how to pray Fajr."},
    {"role": "assistant", "content": "Welcome! Let's learn Fajr one small step at a time..."}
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
    "created_at": "2026-12-21T00:00:00Z",
    "notes": "optional"
  }
}
```

Rules enforced by `validate_dataset.py`:

- `id` is a unique slug (`^[a-z0-9][a-z0-9._-]{2,79}$`).
- `messages` starts with `system`, then alternates `user`/`assistant`, ends with `assistant`.
- `metadata.category` ∈ quran, tajweed, makhraj, salah, wudu, hadith, aqeedah, fiqh,
  seerah, new_muslim, arabic, learning_conversation, general.
- `metadata.level` ∈ new_muslim, beginner, intermediate, advanced.
- `metadata.review_status` ∈ draft, pending, approved. **`approved` requires a non-empty
  `reviewed_by`.**
- `sources` and `tools_used` are arrays of non-empty strings.
- Training uses **only `approved` examples**. `--allow-draft` exists solely for dry runs.

Validate locally:

```powershell
.\.venv\Scripts\python.exe cli.py validate sample_data/sft_sample.jsonl
.\.venv\Scripts\python.exe cli.py validate data/sft.jsonl --require-approved
```

Scholar review workflow: draft (author) → pending (submitted) → approved (scholar
name in `reviewed_by`). Only approved rows reach the model.

## 3. Training a real model

Put approved data in `data/sft.jsonl` (not committed if private), then:

```powershell
.\.venv\Scripts\python.exe cli.py train `
  --dataset data/sft.jsonl `
  --run-name sft-v1 `
  --model-name unsloth/Qwen2.5-7B-Instruct `
  --epochs 1 `
  --update-serve-config
```

What happens: local validation → Modal L4 job → Unsloth QLoRA (r=16, alpha=32,
4-bit base) → adapter saved to `/data/checkpoints/<run-name>/adapter` → uploaded to
`<hf-user>/ilm-naafi-adapter` (private) → optionally `/data/serve_config.json`
updated so the next deploy serves base + adapter.

Useful flags: `--max-steps`, `--lora-r`, `--learning-rate`, `--batch-size`,
`--grad-accum`, `--hub-repo`, `--no-push`. Add `--allow-draft` only for pipeline
tests, never for real models.

## 4. Serving (vLLM on Modal)

```powershell
.\.venv\Scripts\python.exe cli.py serve-config --base-model unsloth/Qwen2.5-7B-Instruct --adapter-repo <hf-user>/ilm-naafi-adapter
.\.venv\Scripts\python.exe cli.py deploy
.\.venv\Scripts\python.exe cli.py url
```

- OpenAI-compatible endpoint: `https://<url>/v1/chat/completions`, `/v1/models`.
- Auth: `Authorization: Bearer <VLLM_API_KEY>` (from Modal secret `ilm-naafi-ai`,
  also stored in `ai/.env.local`).
- Model name: `ilm-naafi` (base + LoRA adapter when configured; base model alone
  when no adapter is set). `ilm-naafi-base` is also exposed when an adapter is loaded.
- Server config lives in `/data/serve_config.json` (volume) and is read on container
  start: `base_model`, `adapter_repo`, `served_model_name`, `max_model_len`.
- The server scales to zero after 15 minutes idle. `cli.py stop` stops the app.

## 5. Evaluation harness

```powershell
# mock (no model)
.\.venv\Scripts\python.exe eval\run_eval.py --mock

# live endpoint
.\.venv\Scripts\python.exe eval\run_eval.py `
  --base-url https://<url> --model ilm-naafi --api-key $env:VLLM_API_KEY

# add LLM-as-judge scoring
.\.venv\Scripts\python.exe eval\run_eval.py --base-url https://<url> --model ilm-naafi --judge-model ilm-naafi
```

Each eval case (`schema/eval.schema.json`) has `messages` and deterministic `checks`:
`must_include`, `must_include_any` (list of synonym groups), `must_not_include`,
`must_include_regex`, `must_not_include_regex`. `notes` guides the optional judge and
human/scholar reviewers. Reports are written to `eval/results/` (`latest.json` + a
timestamped copy) with responses, per-check results, latency and judge score.

## 6. Content pipeline — reviewer-gated

No training data reaches the model without a named reviewer. Everything below exists to
keep the reviewer's time small: **~12-15 hours total**, not 500.

| Phase | Who | Time | Produces |
|---|---|---|---|
| 0 | nobody | done as needed | Citations, transliterations, mechanical QA, label fixes |
| 1 | **teacher** | **2 h** | Signed `content/STANDARD.md`, 20 judged dialogues, 25 judged eval cases |
| 2 | assistant | 0 | 150 dialogues (60 salah / 50 wudu / 20 adhkar / 20 deferral), all `pending` |
| 3 | teacher | ~8 h over 3 weeks | Red-pen of the 150 at 2-4 min each |
| 4 | scholar | ~2 h | Signs deferral policy, judges the ~30 fiqh-adjacent items, spot-checks 10 |
| 5 | assistant | 0 | 7B training run + eval comparison |

The gate is code, not policy: `train.py` only trains on `review_status: "approved"`, and
the validator requires a non-empty `reviewed_by` on any approved row.

Generate review sheets (one call per JSONL):

```powershell
.\\.venv\\Scripts\\python.exe content\\make_review_sheet.py content\\wave1_calibration_20.jsonl
.\\.venv\\Scripts\\python.exe content\\make_review_sheet.py eval\\wave1_eval_25.jsonl
node content\\check_review_sheet.cjs content\\wave1_calibration_20_review.html
```

The sheet is a single offline HTML file: four checkboxes, a verdict, a notes box,
progress saved in `localStorage`, and **Export decisions** produces the JSON that comes
back to us. Reviewer-friendliness is the point — a JSONL file never reaches them.

## 7. Cost notes

- Tiny dry run: one L4 training run (~2 min) + one L4 vLLM boot (~2 min) + image
  builds (cached afterwards on Modal).
- Real 7B QLoRA run on 2–5k examples: typically well under an hour on one L4/L40S.
- Serving: L4, scales to zero after 15 min idle.

## 8. Verified dry run (2026-12-21)

`python cli.py dryrun` completed the full loop:

| Step | Result |
|---|---|
| Dataset validation | 4/4 valid, 0 errors (drafts) |
| Mock eval | 3/4 passed (1 intentional fail detected) |
| Unsloth QLoRA train (0.5B, 2 steps, L4) | loss 3.40, 131 s |
| HF Hub push | `devspak-s8/ilm-naafi-dryrun-adapter` (private) |
| `modal deploy` + `/v1/models` | `['ilm-naafi-base', 'ilm-naafi']` |
| Live chat | `"Hello! How can I assist you today?"` |
| Live eval | 0/4 passed, 1961 ms avg — correct: 2-step 0.5B model invents facts ("Ikhfa = fasting"), so the checks fire |

Dependency set that resolved cleanly (let `unsloth` pick its own pins; do **not**
list `transformers`/`trl`/`datasets`/`torch` explicitly or uv backtracks to an old
Unsloth that crashes with `NameError: name 'auto_docstring' is not defined`):

```
unsloth 2026.12.13 | unsloth_zoo 2026.12.10 | transformers 5.18.0 | trl 1.20.0
peft 0.22.0 | accelerate 1.16.0 | bitsandbytes 0.51.0 | torch 2.14.1 | datasets 4.8.5
```

Both the dry-run adapter repo and the deployed app were deleted/stopped afterwards;
run `python cli.py deploy` when you are ready to serve for real.
