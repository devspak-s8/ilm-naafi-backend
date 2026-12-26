/**
 * Curated full-adhan audio recordings for in-app playback.
 *
 * Every entry is a real, verified MP3 stream from Wikimedia Commons under CC0
 * 1.0 (public-domain dedication). These are community-contributed previews,
 * not mosque/official recordings and not approved for prayer alerts. The owner
 * or Ustaz must approve recordings for production use. Notification sounds must
 * still be bundled inside the Flutter app; only the "Time to pray" screen
 * streams these files.
 *
 * Verification date: 2026-12-26. Re-check source URLs, licenses, duration and
 * file size before changing or adding entries. Never invent recordings or URLs.
 */
export const ADHAN_AUDIO_REVIEW_STATUS = "pending_ustaz_review";
export const ADHAN_AUDIO_REVIEW_NOTE =
	"Community-contributed CC0 recordings for preview only. They have not been reviewed by Ustaz for tajweed, completeness, or suitability for prayer alerts; owner/Ustaz-approved recordings remain required for production alerts.";
export const ADHAN_AUDIO_NOTIFICATION_NOTE =
	"Push notification sounds cannot stream a full adhan. The Flutter app must bundle its approved alert sounds; these recordings are for in-app playback only.";

export interface AdhanAudioRecord {
	id: string;
	title: string;
	reciter: string | null;
	contributor: string;
	description: string;
	language: "ar";
	format: "mp3";
	mime_type: "audio/mpeg";
	duration_ms: number;
	file_size_bytes: number;
	provider: "wikimedia_commons";
	source_url: string;
	source_file: string;
	license: "CC0 1.0";
	license_url: string;
	attribution: string;
	review_status: typeof ADHAN_AUDIO_REVIEW_STATUS;
	alert_eligible: false;
	verified_at: string;
	filename: string;
	/** Internal upstream MP3 URL; never returned by the public API. */
	upstream_url: string;
}

export const ADHAN_AUDIO: readonly AdhanAudioRecord[] = [
	{
		id: "aaqib-azeez-adhan",
		title: "Adhan by Aaqib Azeez",
		reciter: "Aaqib Azeez",
		contributor: "Atcovi",
		description: "The Muslim call to prayer (adhan), recited by Aaqib Azeez.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 86518,
		file_size_bytes: 1448294,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:The_Adhan_-_Muslim_Call_to_Prayer_-_Aaqib_Azeez.mp3",
		source_file: "The_Adhan_-_Muslim_Call_to_Prayer_-_Aaqib_Azeez.mp3",
		license: "CC0 1.0",
		license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
		attribution: "Recited by Aaqib Azeez; uploaded by Atcovi. CC0 1.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-aaqib-azeez.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/7/7d/The_Adhan_-_Muslim_Call_to_Prayer_-_Aaqib_Azeez.mp3",
	},
	{
		id: "beautiful-adhan",
		title: "Beautiful Adhan",
		reciter: null,
		contributor: "Adam-synagda",
		description: "Community-contributed adhan recording.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 154018,
		file_size_bytes: 1781329,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Beautiful_adhan.ogg",
		source_file: "Beautiful_adhan.ogg",
		license: "CC0 1.0",
		license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
		attribution: "Adam-synagda. CC0 1.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "beautiful-adhan.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/b/b0/Beautiful_adhan.ogg/Beautiful_adhan.ogg.mp3",
	},
	{
		id: "adhan-announcement",
		title: "Adhan (short recording)",
		reciter: null,
		contributor: "Aishatu98",
		description: "Community-contributed adhan announcement that prayer is about to start.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 42098,
		file_size_bytes: 644332,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Adhan.ogg",
		source_file: "Adhan.ogg",
		license: "CC0 1.0",
		license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
		attribution: "Aishatu98. CC0 1.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-announcement.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/e/e7/Adhan.ogg/Adhan.ogg.mp3",
	},
];

export function findAdhanAudio(id: string): AdhanAudioRecord | null {
	return ADHAN_AUDIO.find((recording) => recording.id === id) ?? null;
}

export function publicAdhanAudio(recording: AdhanAudioRecord, apiBaseURL: string) {
	const { upstream_url: _upstreamURL, ...metadata } = recording;
	return {
		...metadata,
		audio_url: `${apiBaseURL.replace(/\/+$/, "")}/prayer/adhan/${recording.id}/audio`,
	};
}
