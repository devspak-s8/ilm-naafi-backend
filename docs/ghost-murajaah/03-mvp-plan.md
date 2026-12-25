# Ghost Muraja'ah — MVP Starting Plan

**Immediate goal:** Put a small working prototype and a clear review pack in front of Ustaz Abdurahman, learn his standards, and only then prepare training data or fine-tune a model.

---

## 1. What we do first

Do **not** start by training a specialised model. Start with a narrow, reviewable prototype.

### Step 1 — Lock the demo scope

Default proposal, to be confirmed with Ustaz:

- riwayah: Hafs 'an Asim
- text: Uthmani Qur'an text with ayah boundaries
- passages: short surahs / Juz 'Amma first
- mode: one ayah or a short passage at a time, recited from memory
- output: candidate issues with confidence, not definitive religious judgements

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

The first prototype should be added as a **separate, private/internal flow**, not a public production feature yet. Proposed API shape (not final):

```text
POST /murajaah/check
  input: audio file + surah id + ayah range
  output: transcript, alignment, candidate issues, confidence, needs_teacher_review
```

For the first pass:

- use an existing speech-recognition model through the Worker AI binding;
- use the local Qur'an text as the expected reference;
- do not store audio longer than needed for the review;
- require consent and keep review records private;
- do not expose any learner audio or transcript publicly.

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

## 4. Decisions needed before building further

1. Which riwayah and tajweed level should v1 target?
2. Which learners and surahs should be in the first version?
3. Should the AI interrupt during recitation, or wait until the ayah/passage ends?
4. What language should prompts be in?
5. Which mistakes must always be referred to a teacher?
6. How will recordings be stored, how long, and who can access them?
7. What role, credit, and arrangement will Ustaz have?

---

## 5. What not to do yet

- Do not start training a specialised model from scratch.
- Do not build the full Flutter UI before Ustaz approves the output format.
- Do not describe the tool as a tajweed grader or a religious authority.
- Do not collect large datasets before the first review defines what counts as an error.
- Do not publish sample recordings or use children's voices without consent.
