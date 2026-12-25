/**
 * Ghost Muraja'ah prototype: Arabic normalization and Qur'an alignment.
 *
 * This is intentionally a conservative, word/sequence checker, not a tajweed
 * grader. It compares an ASR transcript with the expected Uthmani ayah text
 * and returns candidate issues for a teacher to review. Nothing here is a
 * religious ruling.
 */

export type MurajaahStatus = "no_obvious_issue" | "possible_issue" | "unclear";

export interface ReferenceAyah {
	ayah: number;
	text: string;
}

export interface ExpectedToken {
	ayah: number;
	wordIndex: number;
	word: string;
	normalized: string;
}

export interface HeardToken {
	word: string;
	normalized: string;
	start?: number;
	end?: number;
	avgLogprob?: number;
}

export type MurajaahIssueType =
	| "possible_word_difference"
	| "missing_word"
	| "extra_word"
	| "skipped_ayah"
	| "possible_hesitation";

export interface MurajaahIssue {
	type: MurajaahIssueType;
	ayah: number;
	word_index?: number;
	expected?: string;
	heard?: string;
	pause_ms?: number;
	confidence: number;
}

export interface AssessInput {
	surah: {
		number: number;
		name: string;
		arabic_name: string;
		english_name: string;
		ayah_count: number;
	};
	ayahFrom: number;
	ayahTo: number;
	ayahs: ReferenceAyah[];
	heard: HeardToken[];
	transcript: string;
	asr: {
		model: string;
		language?: string;
		languageProbability?: number;
		durationSeconds?: number;
		confidence: number;
	};
}

type AlignOp =
	| { kind: "match"; e: number; h: number }
	| { kind: "sub"; e: number; h: number }
	| { kind: "del"; e: number }
	| { kind: "ins"; h: number };

/** Character classes that carry recitation marks rather than word identity. */
const ARABIC_MARKS_RE =
	/[\u0610-\u061A\u064B-\u065F\u06D6-\u06ED\u0640\u06DD\u06DE\uFEFF\u200B-\u200F]/g;

/**
 * Loose orthographic normalization used only for candidate matching.
 * Uthmani rasm and ordinary Arabic script differ in alef/hamza/taa marbuta
 * and optional long-vowel letters; treating those as equivalent first keeps
 * the prototype from raising false alarms. Fuzzy word matching below catches
 * the remaining rasm/script differences such as الصلوة / الصلاة.
 */
export function normalizeArabic(input: string): string {
	let s = input.normalize("NFKC");
	s = s.replace(ARABIC_MARKS_RE, "");
	s = s.replace(/\u0670/g, "\u0627"); // dagger alif -> ا (e.g. مَٰلِكِ -> مالك)
	s = s.replace(/[\u0622\u0623\u0625\u0671\u0672\u0673\u0675]/g, "\u0627"); // alef forms -> ا
	s = s.replace(/\u0624/g, "\u0648"); // ؤ -> و
	s = s.replace(/\u0626/g, "\u064A"); // ئ -> ي
	s = s.replace(/\u0649/g, "\u064A"); // ى -> ي
	s = s.replace(/\u0629/g, "\u0647"); // ة -> ه
	s = s.replace(/\u0621/g, ""); // standalone hamza is often omitted by ASR
	s = s.replace(/[^\u0621-\u064A]/g, ""); // Arabic letters only
	return s;
}

export function buildExpectedTokens(ayahs: ReferenceAyah[]): ExpectedToken[] {
	const out: ExpectedToken[] = [];
	for (const ayah of ayahs) {
		let wordIndex = 0;
		for (const raw of ayah.text.split(/\s+/)) {
			const word = raw.trim();
			if (!word) continue;
			const normalized = normalizeArabic(word);
			if (!normalized) continue;
			wordIndex += 1;
			out.push({ ayah: ayah.ayah, wordIndex, word, normalized });
		}
	}
	return out;
}

const WEAK_LETTERS = new Set(["\u0627", "\u0648", "\u064A", "\u0647"]); // ا و ي ه

/**
 * Limited orthographic matching for Uthmani rasm differences (for example
 * الصلوة/الصلاة, العالمين/العلمين, الرحمن/الرحمان). Only weak/long-vowel
 * letters and taa-marbuta may differ; a consonant change such as
 * العالمين/الظالمين is a real word difference and must not be hidden.
 * Short words (two letters or fewer) require an exact normalized match.
 */
export function wordsAreSimilar(a: string, b: string): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	const minLen = Math.min(a.length, b.length);
	if (minLen < 3) return false;
	const maxLen = Math.max(a.length, b.length);
	const maxEdits = maxLen >= 6 ? 2 : 1;
	const prev = new Array<number>(b.length + 1).fill(Infinity);
	const cur = new Array<number>(b.length + 1).fill(Infinity);
	prev[0] = 0;
	for (let j = 1; j <= b.length; j++) {
		prev[j] = WEAK_LETTERS.has(b[j - 1]) ? prev[j - 1] + 1 : Infinity;
	}
	for (let i = 1; i <= a.length; i++) {
		const ac = a[i - 1];
		cur[0] = WEAK_LETTERS.has(ac) ? prev[0] + 1 : Infinity;
		for (let j = 1; j <= b.length; j++) {
			const bc = b[j - 1];
			let best = Infinity;
			if (ac === bc) best = prev[j - 1];
			else if (WEAK_LETTERS.has(ac) && WEAK_LETTERS.has(bc)) best = prev[j - 1] + 1;
			if (WEAK_LETTERS.has(ac) && prev[j] < Infinity) best = Math.min(best, prev[j] + 1);
			if (WEAK_LETTERS.has(bc) && cur[j - 1] < Infinity) best = Math.min(best, cur[j - 1] + 1);
			cur[j] = best > maxEdits ? Infinity : best;
		}
		for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
	}
	return prev[b.length] <= maxEdits;
}

const GAP_COST = 2;
const SUB_COST = 3;
const INF = 1_000_000_000;

/**
 * Banded Needleman-Wunsch alignment on normalized words. A substitution is
 * cheaper than a delete+insert pair, so a wrong word is reported as a word
 * difference rather than two unrelated edits.
 */
function alignWords(expected: ExpectedToken[], heard: HeardToken[]): AlignOp[] {
	const n = expected.length;
	const m = heard.length;
	if (n === 0) return heard.map((_, h) => ({ kind: "ins", h }) as AlignOp);
	if (m === 0) return expected.map((_, e) => ({ kind: "del", e }) as AlignOp);

	const band = Math.max(64, Math.abs(n - m) + 32);
	const full = 2 * band + 1 >= m + 1;
	const width = full ? m + 1 : 2 * band + 1;
	const dp = new Int32Array((n + 1) * width);
	dp.fill(INF);

	const index = (i: number, j: number): number => {
		if (i < 0 || j < 0 || i > n || j > m) return -1;
		if (!full && Math.abs(i - j) > band) return -1;
		if (full) return i * width + j;
		return i * width + (j - (i - band));
	};
	const get = (i: number, j: number): number => {
		const k = index(i, j);
		return k < 0 ? INF : dp[k];
	};
	const set = (i: number, j: number, value: number): void => {
		const k = index(i, j);
		if (k >= 0) dp[k] = value;
	};
	const isMatch = (eIdx: number, hIdx: number): boolean =>
		wordsAreSimilar(expected[eIdx].normalized, heard[hIdx].normalized);

	set(0, 0, 0);
	for (let j = 1; j <= Math.min(m, band); j++) set(0, j, j * GAP_COST);

	for (let i = 1; i <= n; i++) {
		const jStart = Math.max(0, i - band);
		const jEnd = Math.min(m, i + band);
		for (let j = jStart; j <= jEnd; j++) {
			let best = INF;
			if (j === 0) {
				best = i * GAP_COST;
			} else {
				const diag = get(i - 1, j - 1);
				if (diag < INF) {
					const value = diag + (isMatch(i - 1, j - 1) ? 0 : SUB_COST);
					if (value < best) best = value;
				}
				const up = get(i - 1, j);
				if (up < INF) {
					const value = up + GAP_COST;
					if (value < best) best = value;
				}
				const left = get(i, j - 1);
				if (left < INF) {
					const value = left + GAP_COST;
					if (value < best) best = value;
				}
			}
			set(i, j, best);
		}
	}

	const ops: AlignOp[] = [];
	let i = n;
	let j = m;
	while (i > 0 || j > 0) {
		const cur = get(i, j);
		if (i > 0 && j > 0) {
			const diag = get(i - 1, j - 1);
			if (diag < INF && isMatch(i - 1, j - 1) && cur === diag) {
				ops.push({ kind: "match", e: i - 1, h: j - 1 });
				i -= 1;
				j -= 1;
				continue;
			}
		}
		// On ties, consume gaps before a substitution so trailing extra words
		// stay on the inserted side instead of pulling a later word into the
		// wrong substitution slot.
		if (i > 0 && cur === get(i - 1, j) + GAP_COST) {
			ops.push({ kind: "del", e: i - 1 });
			i -= 1;
			continue;
		}
		if (j > 0 && cur === get(i, j - 1) + GAP_COST) {
			ops.push({ kind: "ins", h: j - 1 });
			j -= 1;
			continue;
		}
		if (i > 0 && j > 0) {
			const diag = get(i - 1, j - 1);
			if (diag < INF && cur === diag + SUB_COST) {
				ops.push({ kind: "sub", e: i - 1, h: j - 1 });
				i -= 1;
				j -= 1;
				continue;
			}
		}
		// Defensive fallback; should be unreachable for a valid DP table.
		if (i > 0 && j > 0) {
			ops.push({ kind: "sub", e: i - 1, h: j - 1 });
			i -= 1;
			j -= 1;
		} else if (i > 0) {
			ops.push({ kind: "del", e: i - 1 });
			i -= 1;
		} else {
			ops.push({ kind: "ins", h: j - 1 });
			j -= 1;
		}
	}
	ops.reverse();
	return ops;
}

function round2(value: number): number {
	return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function issueConfidence(base: number, factor: number, min = 0.1, max = 0.95): number {
	return round2(clamp(base * factor, min, max));
}

const MAX_ISSUES = 50;
const HESITATION_PAUSE_SECONDS = 4;

export function assessMurajaah(input: AssessInput): Record<string, unknown> {
	const expected = buildExpectedTokens(input.ayahs);
	const heard = input.heard;
	const asrConfidence = Number.isFinite(input.asr.confidence)
		? clamp(input.asr.confidence, 0, 1)
		: 0.5;

	const transcript = input.transcript.trim();
	const base = {
		prototype: true,
		surah: input.surah,
		ayah_from: input.ayahFrom,
		ayah_to: input.ayahTo,
		passage: input.ayahs.map((a) => ({
			surah: input.surah.number,
			ayah: a.ayah,
			text: a.text,
		})),
		reference_attribution: "Qur'an text: Hafs, King Fahd Complex (via QuranEnc.com)",
		transcript,
		asr: {
			model: input.asr.model,
			language: input.asr.language ?? null,
			language_probability:
				typeof input.asr.languageProbability === "number"
					? round2(input.asr.languageProbability)
					: null,
			duration_seconds:
				typeof input.asr.durationSeconds === "number"
					? round2(input.asr.durationSeconds)
					: null,
			confidence: round2(asrConfidence),
		},
	};

	const emptyResult = (
		status: MurajaahStatus,
		message: string,
		issues: MurajaahIssue[] = [],
		issuesTruncated = false,
	): Record<string, unknown> => ({
		...base,
		status,
		issues,
		issues_truncated: issuesTruncated,
		needs_teacher_review: true,
		message,
		metrics: {
			expected_words: expected.length,
			heard_words: heard.length,
			matched_words: 0,
			substituted_words: 0,
			missing_words: 0,
			extra_words: 0,
			match_ratio: 0,
		},
	});

	if (expected.length === 0) {
		return emptyResult(
			"unclear",
			"Prototype check: the reference text for this passage is unavailable. Please try another passage or ask your teacher.",
		);
	}
	if (!transcript || heard.length === 0) {
		return emptyResult(
			"unclear",
			"Prototype check: no clear recitation was detected. Please re-record in a quieter place or ask your teacher.",
		);
	}

	const ops = alignWords(expected, heard);

	let matchedCount = 0;
	let substitutedCount = 0;
	let deletedCount = 0;
	let insertedCount = 0;
	const perAyah = new Map<number, { total: number; alignedAny: number; deleted: number }>();
	for (const word of expected) {
		const current = perAyah.get(word.ayah) ?? { total: 0, alignedAny: 0, deleted: 0 };
		current.total += 1;
		perAyah.set(word.ayah, current);
	}
	for (const op of ops) {
		if (op.kind === "match") {
			matchedCount += 1;
			const w = expected[op.e];
			const cur = perAyah.get(w.ayah)!;
			cur.alignedAny += 1;
		} else if (op.kind === "sub") {
			substitutedCount += 1;
			const w = expected[op.e];
			const cur = perAyah.get(w.ayah)!;
			cur.alignedAny += 1;
		} else if (op.kind === "del") {
			deletedCount += 1;
			const w = expected[op.e];
			const cur = perAyah.get(w.ayah)!;
			cur.deleted += 1;
		} else {
			insertedCount += 1;
		}
	}

	const skippedAyahs = new Set<number>();
	for (const [ayah, stats] of perAyah) {
		if (stats.total > 0 && stats.alignedAny === 0 && stats.deleted === stats.total) {
			skippedAyahs.add(ayah);
		}
	}

	const expectedContextAt: Array<{ ayah: number; wordIndex: number } | null> = new Array(
		ops.length + 1,
	).fill(null);
	for (let i = ops.length - 1; i >= 0; i--) {
		const op = ops[i];
		expectedContextAt[i] =
			op.kind === "ins"
				? expectedContextAt[i + 1]
				: { ayah: expected[op.e].ayah, wordIndex: expected[op.e].wordIndex };
	}

	const ayahText = new Map<number, string>();
	for (const a of input.ayahs) ayahText.set(a.ayah, a.text);

	const issues: MurajaahIssue[] = [];
	const skippedEmitted = new Set<number>();
	const heardAlignment: Array<{ ayah: number; wordIndex: number } | undefined> = new Array(
		heard.length,
	).fill(undefined);
	let lastExpectedContext: { ayah: number; wordIndex: number } | null = null;

	for (let i = 0; i < ops.length; i++) {
		const op = ops[i];
		if (op.kind === "match") {
			const e = expected[op.e];
			lastExpectedContext = { ayah: e.ayah, wordIndex: e.wordIndex };
			heardAlignment[op.h] = lastExpectedContext;
			continue;
		}
		if (op.kind === "sub") {
			const e = expected[op.e];
			const h = heard[op.h];
			lastExpectedContext = { ayah: e.ayah, wordIndex: e.wordIndex };
			heardAlignment[op.h] = lastExpectedContext;
			issues.push({
				type: "possible_word_difference",
				ayah: e.ayah,
				word_index: e.wordIndex,
				expected: e.word,
				heard: h.word,
				confidence: issueConfidence(asrConfidence, 0.9),
			});
			continue;
		}
		if (op.kind === "del") {
			const e = expected[op.e];
			lastExpectedContext = { ayah: e.ayah, wordIndex: e.wordIndex };
			if (skippedAyahs.has(e.ayah)) {
				if (!skippedEmitted.has(e.ayah)) {
					skippedEmitted.add(e.ayah);
					issues.push({
						type: "skipped_ayah",
						ayah: e.ayah,
						expected: ayahText.get(e.ayah),
						confidence: issueConfidence(asrConfidence, 0.8),
					});
				}
			} else {
				issues.push({
					type: "missing_word",
					ayah: e.ayah,
					word_index: e.wordIndex,
					expected: e.word,
					confidence: issueConfidence(asrConfidence, 0.7),
				});
			}
			continue;
		}
		// insertion / extra heard word
		const h = heard[op.h];
		const ctx = lastExpectedContext ?? expectedContextAt[i + 1];
		issues.push({
			type: "extra_word",
			ayah: ctx?.ayah ?? input.ayahFrom,
			word_index: ctx?.wordIndex,
			heard: h.word,
			confidence: issueConfidence(asrConfidence, 0.6),
		});
	}

	// Candidate hesitations: only long pauses between two aligned adjacent words
	// of the same ayah. Pauses at ayah ends are normal and are ignored.
	for (let h = 0; h + 1 < heard.length; h++) {
		const a = heardAlignment[h];
		const b = heardAlignment[h + 1];
		if (!a || !b || a.ayah !== b.ayah || b.wordIndex !== a.wordIndex + 1) continue;
		const start = heard[h].end;
		const end = heard[h + 1].start;
		if (typeof start !== "number" || typeof end !== "number") continue;
		if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
		const gap = end - start;
		if (gap < HESITATION_PAUSE_SECONDS) continue;
		issues.push({
			type: "possible_hesitation",
			ayah: b.ayah,
			word_index: b.wordIndex,
			pause_ms: Math.round(gap * 1000),
			confidence: issueConfidence(asrConfidence, 0.5, 0.1, 0.5),
		});
	}

	issues.sort((a, b) => {
		if (a.ayah !== b.ayah) return a.ayah - b.ayah;
		return (a.word_index ?? 0) - (b.word_index ?? 0);
	});
	const issuesTruncated = issues.length > MAX_ISSUES;
	const returnedIssues = issues.slice(0, MAX_ISSUES);

	const matchRatio = matchedCount / expected.length;
	const metrics = {
		expected_words: expected.length,
		heard_words: heard.length,
		matched_words: matchedCount,
		substituted_words: substitutedCount,
		missing_words: deletedCount,
		extra_words: insertedCount,
		match_ratio: round2(matchRatio),
	};

	if (expected.length >= 5 && matchRatio < 0.25) {
		return {
			...base,
			status: "unclear",
			issues: [],
			issues_truncated: false,
			needs_teacher_review: true,
			message:
				"Prototype check: the audio did not align closely enough with the selected passage. Please check the selected surah and ayah range, re-record, or ask your teacher.",
			metrics,
		};
	}

	let status: MurajaahStatus;
	let message: string;
	if (asrConfidence < 0.3) {
		status = "unclear";
		message =
			"Prototype check: the speech recognition was not confident enough to check this recording reliably. Please re-record in a quieter place or ask your teacher.";
	} else if (returnedIssues.length === 0) {
		status = "no_obvious_issue";
		message =
			"Prototype check: no obvious word or sequence difference was detected in the selected passage. This is not a tajweed grade or a religious ruling; please confirm with your teacher.";
	} else {
		status = "possible_issue";
		message =
			"Prototype check: possible word or sequence differences were detected in the selected passage. Please repeat it and check with your teacher. This is not a final judgement.";
	}

	return {
		...base,
		status,
		issues: returnedIssues,
		issues_truncated: issuesTruncated,
		needs_teacher_review: status !== "no_obvious_issue",
		message,
		metrics,
	};
}
