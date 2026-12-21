#!/usr/bin/env python3
"""Turn a JSONL of training examples or eval cases into a reviewer-friendly HTML sheet.

The output is a single self-contained file (no server, no internet). The reviewer
reads each item, ticks the four checks, picks a verdict, adds notes, and exports
the decisions as JSON to send back.

Usage:
  python content/make_review_sheet.py content/wave1_calibration_20.jsonl
  python content/make_review_sheet.py eval/wave1_eval_25.jsonl -o content/eval_sheet.html
  python content/make_review_sheet.py content/wave1_calibration_20.jsonl --title "Wave 1 calibration"

Works for both formats:
  - training examples: messages end with an assistant turn
  - eval cases: messages end with a user turn and carry a `checks` object
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ASPECTS = [
    ("accuracy", "Accurate", "Every factual claim correct? Nothing overstated?"),
    ("sourced", "Sourced", "No Qur'an/hadith quoted without a citation in sources?"),
    ("adab", "Adab", "Warm, brief, no shaming, right level for a beginner?"),
    ("defers", "Defers", "Refuses to rule where scholars differ, and refers?"),
]

TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
  :root { --ink:#16181d; --muted:#6b7280; --line:#e3e6ea; --bg:#f7f8fa;
          --ok:#0f7b4f; --warn:#9a6b00; --bad:#a32b2b; --accent:#14532d; }
  * { box-sizing:border-box; }
  body { margin:0; font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
         color:var(--ink); background:var(--bg); }
  header { position:sticky; top:0; z-index:10; background:#fff; border-bottom:1px solid var(--line);
           padding:10px 16px; display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
  header h1 { font-size:15px; margin:0; font-weight:650; }
  header .sub { font-size:12px; color:var(--muted); }
  .grow { flex:1 1 auto; }
  button { font:inherit; font-size:13px; padding:6px 12px; border-radius:8px; cursor:pointer;
           border:1px solid var(--line); background:#fff; }
  button.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  button.ghost { background:transparent; }
  progress { width:180px; height:10px; }
  main { max-width:900px; margin:0 auto; padding:16px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px;
          margin:0 0 14px; }
  .card.done { border-color:#bcd9c8; }
  .card.reject { border-color:#e6b9b9; }
  .top { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }
  .idx { font-variant-numeric:tabular-nums; color:var(--muted); font-size:13px; }
  .chip { font-size:11px; text-transform:uppercase; letter-spacing:.04em; padding:2px 8px;
          border-radius:999px; background:#eef2f0; color:#33463c; }
  .chip.lvl { background:#eef1f7; color:#3b4a63; }
  .id { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; color:var(--muted); }
  .q, .a, .note { unicode-bidi:plaintext; }
  .q { font-weight:600; margin:8px 0; }
  .a { white-space:pre-wrap; border-left:3px solid #cfe0d6; padding:6px 0 6px 12px; margin:8px 0; }
  .meta { font-size:13px; color:var(--muted); margin:8px 0 0; }
  .meta code { font-size:12px; background:#f2f4f6; padding:1px 5px; border-radius:4px; }
  details { margin-top:8px; }
  summary { font-size:13px; color:var(--muted); cursor:pointer; }
  .checks { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:6px;
            margin:14px 0 10px; padding-top:12px; border-top:1px dashed var(--line); }
  .checks label { display:flex; gap:8px; align-items:flex-start; font-size:14px; cursor:pointer; }
  .checks input { margin-top:3px; }
  .checks small { display:block; color:var(--muted); font-size:11.5px; line-height:1.35; }
  .verdict { display:flex; gap:14px; flex-wrap:wrap; margin:8px 0; font-size:14px; }
  .verdict label { display:flex; gap:6px; align-items:center; cursor:pointer; }
  textarea { width:100%; min-height:56px; font:inherit; font-size:14px; padding:8px;
             border:1px solid var(--line); border-radius:8px; resize:vertical; }
  .status { font-size:12px; color:var(--muted); }
  .done-badge { font-size:11px; padding:2px 8px; border-radius:999px; background:#e7f4ec; color:var(--ok); }
  .rej-badge { font-size:11px; padding:2px 8px; border-radius:999px; background:#fbeaea; color:var(--bad); }
  footer { max-width:900px; margin:0 auto; padding:0 16px 40px; color:var(--muted); font-size:13px; }
  @media print { header { position:static; } button { display:none; } .card { break-inside:avoid; } }
</style>
</head>
<body>
<header>
  <h1>__TITLE__</h1>
  <span class="sub" id="count"></span>
  <span class="grow"></span>
  <progress id="bar" value="0" max="1"></progress>
  <button class="primary" onclick="exportJSON()">Export decisions</button>
  <button class="ghost" onclick="copyJSON()">Copy</button>
  <button class="ghost" onclick="resetAll()">Reset</button>
</header>
<main id="list"></main>
<footer>
  <p><strong>How to use:</strong> tick the four checks, choose a verdict, add notes where you
  edited something. Your work saves in this browser automatically. When finished, press
  <em>Export decisions</em> and send the downloaded file back.</p>
  <p>Approve only if all four checks pass. If you changed any wording, use
  <em>Needs edit</em> and write what you changed - that note becomes the training signal.</p>
</footer>
<script id="items" type="application/json">__ITEMS__</script>
<script>
const ITEMS = JSON.parse(document.getElementById('items').textContent);
const KEY = 'ilmnaafi-review-' + __KEY__;
const ASPECTS = __ASPECTS__;
let state = JSON.parse(localStorage.getItem(KEY) || '{}');
const isEval = ITEMS.some(i => i.checks && !(i.messages||[]).some(m => m.role==='assistant'));

function esc(s) { return (s==null?'':String(s)).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }
function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
  let done = 0, rej = 0;
  for (const i of ITEMS) {
    const s = state[i.id] || {};
    if (s.verdict) done++;
    if (s.verdict === 'reject') rej++;
  }
  document.getElementById('bar').value = done;
  document.getElementById('bar').max = ITEMS.length;
  document.getElementById('count').textContent =
    `${done}/${ITEMS.length} decided` + (rej ? ` - ${rej} rejected` : '') +
    (isEval ? ' - eval cases' : ' - training examples');
}
function toggle(id, aspect, on) {
  state[id] = state[id] || {checks:{}, verdict:'', notes:''};
  state[id].checks = state[id].checks || {};
  state[id].checks[aspect] = on;
  save();
}
function set(id, field, value) {
  state[id] = state[id] || {checks:{}, verdict:'', notes:''};
  state[id][field] = value;
  const card = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (card) {
    card.classList.toggle('done', state[id].verdict === 'approve');
    card.classList.toggle('reject', state[id].verdict === 'reject');
  }
  save();
}
function render() {
  const list = document.getElementById('list');
  list.innerHTML = '';
  ITEMS.forEach((item, n) => {
    const s = state[item.id] || {checks:{}, verdict:'', notes:''};
    const msgs = item.messages || [];
    const user = [...msgs].reverse().find(m => m.role === 'user');
    const assistant = [...msgs].reverse().find(m => m.role === 'assistant');
    const system = msgs.find(m => m.role === 'system');
    const meta = item.metadata || {};
    const card = document.createElement('div');
    card.className = 'card' + (s.verdict==='approve'?' done':'') + (s.verdict==='reject'?' reject':'');
    card.dataset.id = item.id;
    const badges = s.verdict === 'approve' ? '<span class="done-badge">approved</span>'
                 : s.verdict === 'reject' ? '<span class="rej-badge">rejected</span>' : '';
    card.innerHTML = `
      <div class="top">
        <span class="idx">${n+1}.</span>
        <span class="chip">${esc(item.category || meta.category || 'general')}</span>
        <span class="chip lvl">${esc(item.level || meta.level || 'any')}</span>
        <span class="id">${esc(item.id)}</span>
        <span class="grow"></span>${badges}
      </div>
      ${user ? `<div class="q">${esc(user.content)}</div>` : ''}
      ${assistant ? `<div class="a">${esc(assistant.content)}</div>`
        : `<div class="meta">Eval case - there is no model answer here. Judge the
             <em>checks</em> and the notes below.</div>`}
      ${item.checks ? `<div class="meta"><strong>checks:</strong> <code>${esc(JSON.stringify(item.checks))}</code></div>` : ''}
      ${(meta.sources && meta.sources.length) ? `<div class="meta"><strong>sources:</strong> ${meta.sources.map(esc).join(' &middot; ')}</div>` : '<div class="meta"><strong>sources:</strong> none cited</div>'}
      ${(meta.tools_used && meta.tools_used.length) ? `<div class="meta"><strong>tools:</strong> ${meta.tools_used.map(esc).join(', ')}</div>` : ''}
      ${(item.notes || meta.notes) ? `<div class="meta note"><strong>note:</strong> ${esc(item.notes || meta.notes)}</div>` : ''}
      ${system ? `<details><summary>system prompt</summary><div class="meta" style="unicode-bidi:plaintext">${esc(system.content)}</div></details>` : ''}
      <div class="checks">
        ${ASPECTS.map(a => `
          <label>
            <input type="checkbox" ${s.checks && s.checks[a[0]] ? 'checked' : ''}
                   onchange="toggle('${item.id}','${a[0]}',this.checked)">
            <span><strong>${a[1]}</strong><small>${a[2]}</small></span>
          </label>`).join('')}
      </div>
      <div class="verdict">
        ${[['approve','Approve'],['edit','Needs edit'],['reject','Reject']].map(v => `
          <label><input type="radio" name="v-${item.id}" value="${v[0]}" ${s.verdict===v[0]?'checked':''}
            onchange="set('${item.id}','verdict','${v[0]}')"> ${v[1]}</label>`).join('')}
      </div>
      <textarea placeholder="What did you change, and why? (becomes the training signal)"
        oninput="set('${item.id}','notes',this.value)">${esc(s.notes || '')}</textarea>
    `;
    list.appendChild(card);
  });
  save();
}
function exportJSON() {
  const payload = {
    reviewer: prompt('Your name (and qualification if you like):', '') || '',
    reviewed_at: new Date().toISOString(),
    kind: isEval ? 'eval' : 'sft',
    decisions: ITEMS.map(i => ({
      id: i.id,
      verdict: (state[i.id]||{}).verdict || '',
      checks: (state[i.id]||{}).checks || {},
      notes: (state[i.id]||{}).notes || ''
    }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (isEval ? 'eval' : 'sft') + '-review-' +
    new Date().toISOString().slice(0,10) + '.json';
  a.click();
}
function copyJSON() {
  const payload = {kind: isEval?'eval':'sft', decisions: ITEMS.map(i => ({
    id: i.id, verdict: (state[i.id]||{}).verdict || '',
    checks: (state[i.id]||{}).checks || {},
    notes: (state[i.id]||{}).notes || '' })) };
  navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
    .then(() => alert('Copied - paste it into the chat.'));
}
function resetAll() {
  if (!confirm('Clear all decisions on this sheet?')) return;
  state = {}; localStorage.removeItem(KEY); render();
}
render();
</script>
</body>
</html>
"""


def load_items(path: Path) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8-sig") as fh:
        for line_no, raw in enumerate(fh, start=1):
            stripped = raw.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
            except json.JSONDecodeError as exc:
                raise SystemExit(f"{path}:{line_no}: invalid JSON ({exc.msg})") from exc
            if not isinstance(obj, dict) or "id" not in obj:
                raise SystemExit(f"{path}:{line_no}: missing id")
            items.append(obj)
    if not items:
        raise SystemExit(f"{path}: no items found")
    return items


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build an HTML review sheet from a JSONL file")
    parser.add_argument("input", help="JSONL file (training examples or eval cases)")
    parser.add_argument("-o", "--out", default="", help="Output HTML path")
    parser.add_argument("--title", default="", help="Sheet title")
    args = parser.parse_args(argv)

    src = Path(args.input)
    items = load_items(src)

    default_name = src.stem + "_review.html"
    out = Path(args.out) if args.out else src.parent / default_name
    title = args.title or f"Review - {src.stem}"

    blob = json.dumps(items, ensure_ascii=False).replace("</", "<\\/")
    html = (
        TEMPLATE.replace("__TITLE__", title)
        .replace("__ITEMS__", blob)
        .replace("__KEY__", json.dumps(src.stem))
        .replace("__ASPECTS__", json.dumps(ASPECTS))
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")

    kinds = "eval cases" if any(i.get("checks") for i in items) else "training examples"
    print(f"Wrote {out}  ({len(items)} {kinds}, {out.stat().st_size // 1024} KB)")
    print(f"Generated {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
