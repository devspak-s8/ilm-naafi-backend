# Ghost Muraja'ah — Review Brief for Ustaz Abdurahman

**Project:** Ilm Nafi (علم نافع)  
**Date:** 25 December 2026  
**Purpose:** A short overview so Ustaz can see what we are building and evaluate the first prototype before we define training materials, correction standards, or a full syllabus.

---

## 1. What we are building

**Ghost Muraja'ah** is an AI-assisted Qur'an revision companion. A learner recites from memory, and the system is intended to:

- listen to the recitation and follow along with the expected Qur'an passage;
- identify apparent mistakes, omitted words or skipped verses;
- notice hesitation, restarts, or long pauses;
- give a calm correction prompt or guide the learner back to the right place.

The learner is still revising with a teacher. The tool is meant to help between lessons, especially for learners who do not always have a qualified teacher available.

## 2. What this first version is not

- It is **not** a replacement for a qualified Qur'an teacher.
- It does **not** issue religious rulings or fatwas.
- It does **not** claim to be a final authority on tajweed, qira'at, or whether a recitation is accepted.
- It will **not** grade detailed tajweed rules unless Ustaz defines which checks are appropriate and how they should be described.
- When it is unsure, the intended behaviour is to say so and refer the learner to a teacher.

## 3. Current prototype scope (open to Ustaz's correction)

*Confirmed by the project owner for the first prototype; Ustaz can confirm or change any point.*

- **Riwayah:** Hafs 'an Asim.
- **Reference text:** Uthmani mushaf text with verse boundaries; the prototype uses all 114 surahs / 6,236 ayahs from the local Hafs reference, selectable by surah and ayah range (including a full surah).
- **First learner group:** anyone revising Qur'an by memory; the first review recordings can begin with short surahs / Juz 'Amma if convenient, while the prototype accepts any valid surah/ayah range.
- **Practice mode:** recitation from memory, one ayah, a short passage, or a longer range up to a full surah.
- **Feedback language:** English prototype wording for now; exact wording is pending Ustaz's review. Arabic, French, Yoruba, and Hausa feedback can follow later.

## 4. How the first prototype works

1. The learner records a recitation of a known passage.
2. Speech recognition produces a text transcript.
3. The system aligns the transcript with the expected Qur'an text and verse boundaries.
4. The system highlights possible differences, omissions, or hesitation for review.
5. It returns a simple result:
   - **Correct / no obvious issue**
   - **Possible word or letter difference**
   - **Missing or extra word**
   - **Skipped ayah or passage**
   - **Hesitation / restart**
   - **Uncertain / background noise — refer to teacher**

This is a prototype. It is not a trained tajweed model. The purpose of showing it first is to learn from Ustaz what the system should and should not be allowed to conclude.

**Current status:** A private prototype endpoint now exists (`POST /murajaah/check`) and has been smoke-tested on Al-Fatihah. It is not public, and no training or Flutter learner UI has started. The project owner will arrange sample recordings and share the prototype output with Ustaz for review.

## 5. What we would value from Ustaz

1. Confirm or correct the proposed scope above.
2. Review a small set of sample recitations and the prototype's output.
3. Advise on when the AI should:
   - correct immediately,
   - wait until the ayah ends,
   - give a hint or prompt,
   - or refer the learner to a teacher.
4. Suggest respectful correction wording and any red lines.
5. Help us define basic error categories before we prepare larger training data.
6. Advise on how his contribution should be acknowledged and whether any review arrangement or compensation is appropriate.

## 6. Voice recordings and privacy

- Review recordings will only be used for evaluation and development with the speaker's permission.
- We will not publish recordings or share them publicly without consent.
- Recordings involving children will not be used without parental/guardian consent.
- Ustaz will be told exactly which recordings he is reviewing and how they will be stored.

## 7. Proposed next meeting

A **30–45 minute review session** where we:

1. walk through 8–10 sample recitations and system outputs;
2. ask Ustaz to mark what is a real mistake, what is acceptable, and what the AI should have said;
3. agree the first error categories and red lines;
4. agree what to build or collect next.
