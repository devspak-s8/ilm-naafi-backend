/**
 * Curated full-adhan audio recordings for in-app playback.
 *
 * Every entry is a real, verified MP3 stream from Wikimedia Commons or the
 * Internet Archive under an open license or public-domain dedication/status.
 * These are community/archive recordings, not official mosque releases and not
 * approved for prayer alerts. The owner or Ustaz must approve recordings for
 * production use. Notification sounds must still be bundled inside the Flutter
 * app; only the "Time to pray" screen streams these files.
 *
 * Verification date: 2026-12-26. Re-check source URLs, licenses, duration and
 * file size before changing or adding entries. Never invent recordings or URLs.
 */
export const ADHAN_AUDIO_REVIEW_STATUS = "pending_ustaz_review";
export const ADHAN_AUDIO_REVIEW_NOTE =
	"Open-licensed and public-domain recordings for preview only. They have not been reviewed by Ustaz for tajweed, completeness, or suitability for prayer alerts; owner/Ustaz-approved recordings remain required for production alerts.";
export const ADHAN_AUDIO_NOTIFICATION_NOTE =
	"Push notification sounds cannot stream a full adhan. The Flutter app must bundle its approved alert sounds; these recordings are for in-app playback only.";

export type AdhanAudioProvider = "wikimedia_commons" | "internet_archive";
export type AdhanPrayer = "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";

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
	provider: AdhanAudioProvider;
	source_url: string;
	source_file: string;
	source_format: "mp3" | "ogg" | "wav";
	/** True when the MP3 is a Wikimedia transcode of an OGG/WAV source file. */
	transcoded: boolean;
	/** Prayer this recording belongs to when the source identifies it. */
	prayer: AdhanPrayer | null;
	notes: string;
	license: string;
	license_url: string;
	attribution: string;
	review_status: typeof ADHAN_AUDIO_REVIEW_STATUS;
	alert_eligible: false;
	verified_at: string;
	filename: string;
	/** Internal upstream MP3 URL; never returned by the public API. */
	upstream_url: string;
}

const DOHA_SOURCE_URL = "https://archive.org/details/adhan.recordings.from.doha.qatar";
const DOHA_LICENSE_URL = "https://creativecommons.org/publicdomain/mark/1.0/";
const DOHA_NOTES =
	"Field recording from Doha, Qatar (recorded 2013–2014); reciter not identified in the source. Public Domain Mark 1.0 on Internet Archive.";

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
		source_format: "mp3",
		transcoded: false,
		prayer: null,
		notes: "Community-contributed recording; reciter named by the source.",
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
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Community-contributed recording; reciter not identified in the source.",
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
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Short community-contributed recording; reciter not identified in the source.",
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
	{
		id: "prophets-mosque-adhan",
		title: "Call to Prayer from the Prophet's Mosque",
		reciter: null,
		contributor: "ejaz215",
		description: "Islamic call to prayer from the Prophet's Mosque, recorded by ejaz215.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 186553,
		file_size_bytes: 4780113,
		provider: "wikimedia_commons",
		source_url:
			"https://commons.wikimedia.org/wiki/File:33937_ejaz215_call-to-prayer-from-the-prophet-s-mo.ogg",
		source_file: "33937_ejaz215_call-to-prayer-from-the-prophet-s-mo.ogg",
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Source: Freesound sound 33937 by ejaz215; muezzin not identified in the source.",
		license: "CC BY 3.0",
		license_url: "https://creativecommons.org/licenses/by/3.0/",
		attribution: "Recorded by ejaz215 (Freesound sound 33937). CC BY 3.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-prophets-mosque.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/7/7c/33937_ejaz215_call-to-prayer-from-the-prophet-s-mo.ogg/33937_ejaz215_call-to-prayer-from-the-prophet-s-mo.ogg.mp3",
	},
	{
		id: "azan-andrewler",
		title: "Adhan (Andrewler recording)",
		reciter: null,
		contributor: "Andrewler",
		description: "Community-contributed adhan recording.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 183484,
		file_size_bytes: 2127840,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Azan.ogg",
		source_file: "Azan.ogg",
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Community-contributed recording; reciter not identified in the source.",
		license: "CC BY-SA 4.0",
		license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
		attribution: "Andrewler. CC BY-SA 4.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-andrewler.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/8/86/Azan.ogg/Azan.ogg.mp3",
	},
	{
		id: "hassan-ii-mosque-adhan",
		title: "Adhan at Hassan II Mosque, Casablanca",
		reciter: null,
		contributor: "Fraguando",
		description: "Ambient field recording of the call to prayer at the Hassan II Mosque in Casablanca, Morocco.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 175680,
		file_size_bytes: 2953783,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Llamada_a_oraci%C3%B3n_Mezquita_Hassan_II.wav",
		source_file: "Llamada_a_oración_Mezquita_Hassan_II.wav",
		source_format: "wav",
		transcoded: true,
		prayer: null,
		notes: "Environmental recording; includes nearby sea, wind and conversation. Muezzin not identified in the source.",
		license: "CC BY-SA 4.0",
		license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
		attribution: "Fraguando. CC BY-SA 4.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-hassan-ii-mosque.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/9/9c/Llamada_a_oraci%C3%B3n_Mezquita_Hassan_II.wav/Llamada_a_oraci%C3%B3n_Mezquita_Hassan_II.wav.mp3",
	},
	{
		id: "nigeria-call-to-prayer",
		title: "Call to Prayer from Nigeria",
		reciter: null,
		contributor: "Isaacayodele32",
		description: "Call to prayer recorded in Nigeria as part of Wiki Loves Africa 2026 (Rites and Rituals).",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 64898,
		file_size_bytes: 1006601,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Call_to_prayer.ogg",
		source_file: "Call_to_prayer.ogg",
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Wiki Loves Africa 2026 recording from Nigeria; reciter not identified in the source.",
		license: "CC BY-SA 4.0",
		license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
		attribution: "Isaacayodele32. CC BY-SA 4.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-nigeria.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/6/68/Call_to_prayer.ogg/Call_to_prayer.ogg.mp3",
	},
	{
		id: "sabah-fakhry-adhan",
		title: "Adhan by Sabah Fakhri",
		reciter: "Sabah Fakhri",
		contributor: "Sabah Fakhri",
		description: "Call to prayer (adhan) by Sabah Fakhri.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 158171,
		file_size_bytes: 2530742,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Call_to_prayer_by_Sabah_Fakhry.mp3",
		source_file: "Call_to_prayer_by_Sabah_Fakhry.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: null,
		notes: "Rendition of the call to prayer by Sabah Fakhri; public domain per Wikimedia Commons. Source credit notes YouTube/archive.org.",
		license: "Public domain",
		license_url: "https://commons.wikimedia.org/wiki/File:Call_to_prayer_by_Sabah_Fakhry.mp3#Licensing",
		attribution: "Sabah Fakhri. Public domain via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-sabah-fakhry.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/2/27/Call_to_prayer_by_Sabah_Fakhry.mp3",
	},
	{
		id: "mecca-adhan-1885",
		title: "Adhan Recorded in Mecca (1885, historical)",
		reciter: null,
		contributor: "Christiaan Snouck Hurgronje",
		description: "Historical wax-cylinder recording of the adhan made in Mecca in 1885 by Christiaan Snouck Hurgronje.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 90117,
		file_size_bytes: 1288175,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:Oldest_recording_of_the_Quran_1885.oga",
		source_file: "Oldest_recording_of_the_Quran_1885.oga",
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Historical wax-cylinder recording; low audio quality. Suitable for history/education, not prayer alerts. Source notes CNN does not confirm it is the oldest.",
		license: "Public domain",
		license_url: "https://commons.wikimedia.org/wiki/File:Oldest_recording_of_the_Quran_1885.oga#Licensing",
		attribution: "Recorded in Mecca in 1885 by Christiaan Snouck Hurgronje. Public domain via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-mecca-1885.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/4/41/Oldest_recording_of_the_Quran_1885.oga/Oldest_recording_of_the_Quran_1885.oga.mp3",
	},
	{
		id: "azaan-mahur",
		title: "Azaan in Dastgah Mahur",
		reciter: "Saeed Hatamzadeh-Varmazyar",
		contributor: "Saeed Hatamzadeh-Varmazyar",
		description: "Adhan in Dastgah Mahur, performed by Saeed Hatamzadeh-Varmazyar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 168000,
		file_size_bytes: 1879913,
		provider: "wikimedia_commons",
		source_url: "https://commons.wikimedia.org/wiki/File:AzaanMaahur.ogg",
		source_file: "AzaanMaahur.ogg",
		source_format: "ogg",
		transcoded: true,
		prayer: null,
		notes: "Adhan in Dastgah Mahur by Saeed Hatamzadeh-Varmazyar.",
		license: "CC BY-SA 4.0",
		license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
		attribution: "Saeed Hatamzadeh-Varmazyar. CC BY-SA 4.0 via Wikimedia Commons.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "azaan-mahur.mp3",
		upstream_url:
			"https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ae/AzaanMaahur.ogg/AzaanMaahur.ogg.mp3",
	},
	{
		id: "doha-fajr-adhan",
		title: "Fajr Adhan — Doha, Qatar",
		reciter: null,
		contributor: "Doha, Qatar",
		description: "Fajr adhan recording from Doha, Qatar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 217210,
		file_size_bytes: 2901706,
		provider: "internet_archive",
		source_url: DOHA_SOURCE_URL,
		source_file: "Adhan_Doha_Qatar_01_Fajr_Adhan.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: "fajr",
		notes: DOHA_NOTES,
		license: "Public Domain Mark 1.0",
		license_url: DOHA_LICENSE_URL,
		attribution: "Adhan recording from Doha, Qatar (2013–2014). Public Domain Mark 1.0 via Internet Archive.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-doha-fajr.mp3",
		upstream_url:
			"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_01_Fajr_Adhan.mp3",
	},
	{
		id: "doha-dhuhr-adhan",
		title: "Dhuhr Adhan — Doha, Qatar",
		reciter: null,
		contributor: "Doha, Qatar",
		description: "Dhuhr adhan recording from Doha, Qatar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 178860,
		file_size_bytes: 2419879,
		provider: "internet_archive",
		source_url: DOHA_SOURCE_URL,
		source_file: "Adhan_Doha_Qatar_02_Dhuhr_Adhan.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: "dhuhr",
		notes: DOHA_NOTES,
		license: "Public Domain Mark 1.0",
		license_url: DOHA_LICENSE_URL,
		attribution: "Adhan recording from Doha, Qatar (2013–2014). Public Domain Mark 1.0 via Internet Archive.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-doha-dhuhr.mp3",
		upstream_url:
			"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_02_Dhuhr_Adhan.mp3",
	},
	{
		id: "doha-asr-adhan",
		title: "Asr Adhan — Doha, Qatar",
		reciter: null,
		contributor: "Doha, Qatar",
		description: "Asr adhan recording from Doha, Qatar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 187450,
		file_size_bytes: 2521361,
		provider: "internet_archive",
		source_url: DOHA_SOURCE_URL,
		source_file: "Adhan_Doha_Qatar_03_Asr_Adhan.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: "asr",
		notes: DOHA_NOTES,
		license: "Public Domain Mark 1.0",
		license_url: DOHA_LICENSE_URL,
		attribution: "Adhan recording from Doha, Qatar (2013–2014). Public Domain Mark 1.0 via Internet Archive.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-doha-asr.mp3",
		upstream_url:
			"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_03_Asr_Adhan.mp3",
	},
	{
		id: "doha-maghrib-adhan",
		title: "Maghrib Adhan — Doha, Qatar",
		reciter: null,
		contributor: "Doha, Qatar",
		description: "Maghrib adhan recording from Doha, Qatar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 198710,
		file_size_bytes: 2693329,
		provider: "internet_archive",
		source_url: DOHA_SOURCE_URL,
		source_file: "Adhan_Doha_Qatar_04_Maghrib_Adhan.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: "maghrib",
		notes: DOHA_NOTES,
		license: "Public Domain Mark 1.0",
		license_url: DOHA_LICENSE_URL,
		attribution: "Adhan recording from Doha, Qatar (2013–2014). Public Domain Mark 1.0 via Internet Archive.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-doha-maghrib.mp3",
		upstream_url:
			"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_04_Maghrib_Adhan.mp3",
	},
	{
		id: "doha-isha-adhan",
		title: "Isha Adhan — Doha, Qatar",
		reciter: null,
		contributor: "Doha, Qatar",
		description: "Isha adhan recording from Doha, Qatar.",
		language: "ar",
		format: "mp3",
		mime_type: "audio/mpeg",
		duration_ms: 181000,
		file_size_bytes: 2438980,
		provider: "internet_archive",
		source_url: DOHA_SOURCE_URL,
		source_file: "Adhan_Doha_Qatar_05_Isha_Adhan.mp3",
		source_format: "mp3",
		transcoded: false,
		prayer: "isha",
		notes: DOHA_NOTES,
		license: "Public Domain Mark 1.0",
		license_url: DOHA_LICENSE_URL,
		attribution: "Adhan recording from Doha, Qatar (2013–2014). Public Domain Mark 1.0 via Internet Archive.",
		review_status: ADHAN_AUDIO_REVIEW_STATUS,
		alert_eligible: false,
		verified_at: "2026-12-26",
		filename: "adhan-doha-isha.mp3",
		upstream_url:
			"https://archive.org/download/adhan.recordings.from.doha.qatar/Adhan_Doha_Qatar_05_Isha_Adhan.mp3",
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
