/**
 * Prayer time calculation (no external API, no runtime dependency).
 *
 * Port of the standard PrayTimes algorithm (Hamid Zarrabi-Zadeh), which is the
 * same solar-position maths used by most adhan libraries. All instants are
 * computed in UTC and only formatted into the user's IANA timezone at the end,
 * so DST is handled by Intl rather than by hand.
 *
 * Correctness matters more than elegance here: a wrong Fajr time during Ramadan
 * loses users permanently. scripts/check_prayer.mjs diffs this against an
 * independent implementation across cities, dates and methods.
 */

export type PrayerMethod = "MWL" | "ISNA" | "EGYPT" | "MAKKAH" | "KARACHI";
export type AsrSchool = "standard" | "hanafi";
export type HighLatitudeRule = "none" | "middle_of_night" | "angle_based" | "one_seventh";

export type PrayerName = "fajr" | "sunrise" | "dhuhr" | "asr" | "maghrib" | "isha";

const DEG = Math.PI / 180;
const MINUTE = 60_000;

interface MethodPreset {
	/** Sun depression angle for Fajr in degrees. */
	fajr: number;
	/** Sun depression angle for Isha in degrees, or a fixed offset from Maghrib. */
	isha: number;
	ishaMinutes?: number;
}

const METHODS: Record<PrayerMethod, MethodPreset> = {
	MWL: { fajr: 18, isha: 17 },
	ISNA: { fajr: 15, isha: 15 },
	EGYPT: { fajr: 19.5, isha: 17.5 },
	MAKKAH: { fajr: 18.5, isha: 0, ishaMinutes: 90 },
	KARACHI: { fajr: 18, isha: 18 },
};

export interface PrayerInput {
	latitude: number;
	longitude: number;
	/** Local calendar date at the location, YYYY-MM-DD. */
	date: string;
	method?: PrayerMethod;
	asr?: AsrSchool;
	highLatitude?: HighLatitudeRule;
	/** Metres above sea level; affects sunrise/sunset by a few seconds. */
	elevation?: number;
	/** Minutes before Fajr for the imsak (suhoor end) marker. Default 0. */
	imsakOffset?: number;
}

export interface PrayerTimes {
	imsak: Date;
	fajr: Date;
	sunrise: Date;
	dhuhr: Date;
	asr: Date;
	maghrib: Date;
	isha: Date;
}

// --- astronomy ---------------------------------------------------------------

const fixAngle = (a: number) => ((a % 360) + 360) % 360;
const fixHour = (a: number) => ((a % 24) + 24) % 24;
const sin = (d: number) => Math.sin(d * DEG);
const cos = (d: number) => Math.cos(d * DEG);
const tan = (d: number) => Math.tan(d * DEG);
const arcsin = (x: number) => Math.asin(x) / DEG;
const arccos = (x: number) => Math.acos(x) / DEG;
const arctan2 = (y: number, x: number) => Math.atan2(y, x) / DEG;
const arccot = (x: number) => Math.atan(1 / x) / DEG;

function julian(year: number, month: number, day: number): number {
	let y = year;
	let m = month;
	if (m <= 2) {
		y -= 1;
		m += 12;
	}
	const a = Math.floor(y / 100);
	const b = 2 - a + Math.floor(a / 4);
	return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
}

function sunPosition(jd: number): { declination: number; equation: number } {
	const d = jd - 2451545.0;
	const g = fixAngle(357.529 + 0.98560028 * d);
	const q = fixAngle(280.459 + 0.98564736 * d);
	const l = fixAngle(q + 1.915 * sin(g) + 0.02 * sin(2 * g));
	const e = 23.439 - 0.00000036 * d;
	let ra = arctan2(cos(e) * sin(l), cos(l)) / 15;
	ra = fixHour(ra);
	const declination = arcsin(sin(e) * sin(l));
	const equation = q / 15 - ra;
	return { declination, equation };
}

/** Hours (UTC) of solar noon for the given julian day fraction. */
function midDay(jd: number, t: number): number {
	const { equation } = sunPosition(jd + t);
	return fixHour(12 - equation);
}

/** Hours (UTC) when the sun is at `angle` below the horizon. */
function sunAngleTime(
	jd: number,
	latitude: number,
	angle: number,
	t: number,
	direction: "ccw" | "cw",
): number {
	const { declination } = sunPosition(jd + t);
	const noon = midDay(jd, t);
	const numerator = -sin(angle) - sin(declination) * sin(latitude);
	const denominator = cos(declination) * cos(latitude);
	const ratio = numerator / denominator;
	if (ratio > 1 || ratio < -1) return Number.NaN; // sun never reaches this angle
	const t2 = (1 / 15) * arccos(ratio);
	return noon + (direction === "ccw" ? -t2 : t2);
}

function asrTime(jd: number, latitude: number, factor: number, t: number): number {
	const { declination } = sunPosition(jd + t);
	const angle = -arccot(factor + tan(Math.abs(latitude - declination)));
	return sunAngleTime(jd, latitude, angle, t, "cw");
}

function riseSetAngle(elevation: number): number {
	return 0.833 + 0.0347 * Math.sqrt(Math.max(0, elevation));
}

function timeDiff(a: number, b: number): number {
	return fixHour(b - a);
}

// --- high latitude adjustment ------------------------------------------------

function nightPortion(angle: number, night: number, rule: HighLatitudeRule): number {
	if (rule === "angle_based") return (1 / 60) * angle * night;
	if (rule === "one_seventh") return (1 / 7) * night;
	return 0.5 * night; // middle_of_night
}

function adjustHighLatTime(
	time: number,
	base: number,
	angle: number,
	night: number,
	direction: -1 | 1,
	rule: HighLatitudeRule,
): number {
	const portion = nightPortion(angle, night, rule);
	const diff = direction === -1 ? timeDiff(time, base) : timeDiff(base, time);
	if (Number.isNaN(time) || diff > portion) {
		return base + direction * portion;
	}
	return time;
}

// --- public API --------------------------------------------------------------

/**
 * Compute prayer times as UTC instants for a location and local calendar date.
 * Throws on invalid input; returns NaN-based times only in extreme polar cases
 * (callers should treat a NaN as "cannot compute").
 */
export function computePrayerTimes(input: PrayerInput): PrayerTimes {
	const { latitude, longitude, date } = input;
	if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
		throw new Error("latitude must be between -90 and 90");
	}
	if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
		throw new Error("longitude must be between -180 and 180");
	}
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
	if (!match) throw new Error("date must be YYYY-MM-DD");
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);

	const method = METHODS[input.method ?? "MWL"];
	if (!method) throw new Error("unknown method");
	const asrFactor = input.asr === "hanafi" ? 2 : 1;
	const rule: HighLatitudeRule = input.highLatitude ?? "middle_of_night";
	const elevation = input.elevation ?? 0;
	const jd = julian(year, month, day) - longitude / (15 * 24);

	// Initial guesses (fractions of a day), then refine — same iteration scheme
	// as PrayTimes: each pass uses the previous pass's times as the sun position.
	let f = { fajr: 5 / 24, sunrise: 6 / 24, dhuhr: 12 / 24, asr: 13 / 24, maghrib: 18 / 24, isha: 18 / 24 };
	let t = { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 };
	for (let i = 0; i < 2; i += 1) {
		t = {
			fajr: sunAngleTime(jd, latitude, method.fajr, f.fajr, "ccw"),
			sunrise: sunAngleTime(jd, latitude, riseSetAngle(elevation), f.sunrise, "ccw"),
			dhuhr: midDay(jd, f.dhuhr),
			asr: asrTime(jd, latitude, asrFactor, f.asr),
			maghrib: sunAngleTime(jd, latitude, riseSetAngle(elevation), f.maghrib, "cw"),
			isha:
				method.ishaMinutes !== undefined
					? 0 // filled in below, relative to maghrib
					: sunAngleTime(jd, latitude, method.isha, f.isha, "cw"),
		};
		f = {
			fajr: (Number.isNaN(t.fajr) ? f.fajr * 24 : t.fajr) / 24,
			sunrise: (Number.isNaN(t.sunrise) ? f.sunrise * 24 : t.sunrise) / 24,
			dhuhr: (Number.isNaN(t.dhuhr) ? f.dhuhr * 24 : t.dhuhr) / 24,
			asr: (Number.isNaN(t.asr) ? f.asr * 24 : t.asr) / 24,
			maghrib: (Number.isNaN(t.maghrib) ? f.maghrib * 24 : t.maghrib) / 24,
			isha: (Number.isNaN(t.isha) ? f.isha * 24 : t.isha) / 24,
		};
	}

	let { fajr, sunrise, dhuhr, asr, maghrib, isha } = t;

	if (method.ishaMinutes !== undefined) {
		isha = maghrib + method.ishaMinutes / 60;
	}

	// High-latitude correction: if an angle-based time does not exist (or the
	// night portion is implausible), fall back to a fraction of the night.
	if (rule !== "none" && !Number.isNaN(sunrise) && !Number.isNaN(maghrib)) {
		const night = timeDiff(maghrib, sunrise);
		fajr = adjustHighLatTime(fajr, sunrise, method.fajr, night, -1, rule);
		// A fixed offset from Maghrib is not angle based, so it is never adjusted.
		if (method.ishaMinutes === undefined) {
			isha = adjustHighLatTime(isha, maghrib, method.isha, night, 1, rule);
		}
	}

	const midnightUtc = Date.UTC(year, month - 1, day);
	// The algorithm returns solar hours; converting to UTC needs the longitude
	// correction (hours = solar - longitude/15). Without it, results are only
	// correct on the Greenwich meridian — which is exactly what the Aladhan
	// diff caught: London passed, everywhere else was off by lng/15.
	const toDate = (hours: number) =>
		Number.isNaN(hours)
			? new Date(Number.NaN)
			: new Date(midnightUtc + (hours - longitude / 15) * 3600_000);

	const imsakMinutes = input.imsakOffset ?? 0;
	const fajrDate = toDate(fajr);

	return {
		imsak: new Date(fajrDate.getTime() - imsakMinutes * MINUTE),
		fajr: fajrDate,
		sunrise: toDate(sunrise),
		dhuhr: toDate(dhuhr),
		asr: toDate(asr),
		maghrib: toDate(maghrib),
		isha: toDate(isha),
	};
}

// --- timezone helpers --------------------------------------------------------

/** True when the string is an IANA timezone this runtime recognises. */
export function isValidTimezone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-GB", { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}

/** YYYY-MM-DD for an instant in an IANA timezone. */
export function localDate(date: Date, timezone: string): string {
	return new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		timeZone: timezone,
	}).format(date);
}

/** HH:MM (24h) for an instant in an IANA timezone. */
export function localTime(date: Date, timezone: string): string {
	return new Intl.DateTimeFormat("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
		timeZone: timezone,
	})
		.format(date)
		.replace(/^24:/, "00:");
}

/** Minutes since local midnight for an instant, in an IANA timezone. */
export function minutesIntoDay(date: Date, timezone: string): number {
	const hhmm = localTime(date, timezone);
	const [h, m] = hhmm.split(":").map(Number);
	return h * 60 + m;
}

/** Ordered list of the five prayers with their instants. */
export function orderedPrayers(times: PrayerTimes): { name: PrayerName; at: Date }[] {
	return [
		{ name: "fajr", at: times.fajr },
		{ name: "sunrise", at: times.sunrise },
		{ name: "dhuhr", at: times.dhuhr },
		{ name: "asr", at: times.asr },
		{ name: "maghrib", at: times.maghrib },
		{ name: "isha", at: times.isha },
	];
}

/** The next prayer after `now` (only the five obligatory ones). */
export function nextPrayer(times: PrayerTimes, now: Date): { name: PrayerName; at: Date } | null {
	const names: PrayerName[] = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
	for (const name of names) {
		const at = times[name];
		if (at.getTime() > now.getTime()) return { name, at };
	}
	return null;
}

export const PRAYER_METHODS = Object.keys(METHODS) as PrayerMethod[];
export const PRAYER_NAMES: PrayerName[] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
