# Ghost Muraja'ah — MVP Starting Plan

**Immediate goal:** Put a small working prototype and a clear review pack in front of Ustaz Abdurahman, learn his standards, and only then prepare training data or fine-tune a model.

---

## 1. What we do first

Do **not** start by training a specialised model. Start with a narrow, reviewable prototype.

### Step 1 - Confirmed prototype scope (open to Ustaz's correction)

Confirmed by the project owner:

- riwayah: Hafs 'an Asim
- text: Uthmani Qur'an text with ayah boundaries
- coverage: all 114 surahs / 6,236 ayahs available; any valid surah/ayah range can be checked (up to a full surah)
- mode: recitation from memory, one ayah or a longer passage at a time
- output: candidate issues with confidence, not definitive religious judgements
- feedback language: English prototype wording for now, pending Ustaz review

**Current status (25 Dec 2026):** Step 3's private prototype endpoint `POST /murajaah/check` is live and smoke-tested on Al-Fatihah; audio is not stored. Steps 2 and 4-5 remain: collect consented recordings and prepare the Ustaz review pack. No training or Flutter UI has started.

### Step 2 — Prepare 8–12 consented test recordings

Cover the scenarios in `02-review-form.md`: correct recitation, wrong word, missing word, skipped ayah, hesitation, restart, accent, noise, ambiguity, and a new-Muslim learner profile.

Do not use synthetic/acted mistakes as the only evidence. Use real consented recordings where possible, and label them clearly.

### Step 3 — Build the smallest useful demo

Pipeline:

```text
audio file
  -> speech recognition
  -> align transcript to expected Qur'an ayah text
  -> compare words/sequence
  -> assign confidence
  -> return candidate issue + short prompt
```

For the first demo, the output should be a plain structured result, for example:

```json
{
  "surah": 1,
  "ayah_from": 1,
  "ayah_to": 7,
  "transcript": "...",
  "status": "possible_issue",
  "issues": [
    {
      "type": "possible_word_difference",
      "ayah": 2,
      "expected": "...",
      "heard": "...",
      "confidence": 0.72
    }
  ],
  "needs_teacher_review": true,
  "message": "I may have heard a difference in ayah 2. Please repeat it or check with your teacher."
}
```

Exact wording must be reviewed by Ustaz before we use it with real learners.

### Step 4 — Build the review pack

For each test clip, include:

1. the short audio clip (private link);
2. expected passage;
3. system transcript;
4. system result;
5. a copy of the blank feedback section from `02-review-form.md`.

### Step 5 — Hold the Ustaz review session

Use a 30–45 minute agenda:

1. explain the goal and limits (5 min);
2. play clips and show outputs (15 min);
3. ask Ustaz to label what is correct, wrong, or uncertain (15 min);
4. agree scope, error categories, red lines, and next step (10 min).

---

## 2. Technical starting point in the Ilm Nafi backend

The backend already has:

- local Qur'an surah/ayah text and verse boundaries;
- Quran audio and reference recitations;
- Cloudflare Worker + D1 + AI binding infrastructure;
- moderation and safety patterns that should be reused for any user-generated audio/text.

The first prototype is a **separate, private/internal flow**, not a public production feature yet. Implemented shape:

```text
POST /murajaah/check
  input: audio file (or base64) + surah + optional ayah range
  output: transcript, passage, candidate issues, confidence, needs_teacher_review
```

Current implementation choices:

- Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo`) with Arabic, VAD, and the expected passage as initial prompt;
- local `quran_ayahs` reference (all 114 surahs / 6,236 ayahs), with `quranenc_arabic_text` fallback;
- Arabic normalization plus conservative weak-letter matching and banded word alignment, returning candidate issues only;
- audio and transcript are held in memory only and not stored;
- access requires a logged-in Bearer token or an internal Worker token; 20 requests/min per IP;
- transcript is checked as `ai_output` through the existing moderation pipeline before return;
- unclear/empty audio returns `status: "unclear"`, not invented errors;
- results carry `prototype: true` and `reference_attribution` for the Hafs text.

No learner audio or transcript is exposed publicly. Review recordings still need explicit consent and private handling.

---

## 3. What success looks like for the first review

We are not trying to prove the AI is a tajweed judge. We want to show that:

- it can follow a correct recitation without constant false alarms;
- it can flag obvious omissions or skipped passages;
- it does not pretend to be certain when audio is unclear;
- it gives Ustaz a useful review workflow;
- Ustaz agrees on the next set of rules and data to collect.

Suggested measures for the internal test set:

- correct alignment on clean, correct recordings;
- clear-error detection rate;
- false-alarm rate (must be low before learner use);
- whether uncertainty is correctly surfaced;
- Ustaz's judgment on whether the feedback wording is respectful and sound.

---

## 4. Decisions still needed from Ustaz before building further

1. Are Hafs 'an Asim, the Uthmani text, and the broad all-Quran coverage suitable for v1? (Owner has confirmed these for the prototype.)
2. What error categories and tajweed limits should the review cover, and which mistakes must always be referred to a teacher?
3. Should the AI interrupt during recitation, or wait until the ayah/passage ends?
4. Is the English prototype wording acceptable, and which languages should follow next?
5. How will recordings be stored, how long, and who can access them?
6. What role, credit, and arrangement will Ustaz have?

---

## 5. What not to do yet

- Do not start training a specialised model from scratch.
- Do not build the full Flutter UI before Ustaz approves the output format.
- Do not describe the tool as a tajweed grader or a religious authority.
- Do not collect large datasets before the first review defines what counts as an error.
- Do not publish sample recordings or use children's voices without consent.
