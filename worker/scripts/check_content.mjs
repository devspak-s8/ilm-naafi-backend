/**
 * End-to-end check of the QuranEnc + HadeethEnc content endpoints on the
 * deployed API. Run with IPv4 preference on Windows:
 *   $env:NODE_OPTIONS="--dns-result-order=ipv4first"; node scripts/check_content.mjs
 */
const BASE = process.env.API_BASE || "https://api.ilm-naafi.com";

let passed = 0;
let failed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? "  " + detail : ""}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? "  " + detail : ""}`);
  }
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { accept: "application/json" } });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, json };
}

const arabicRe = /[\u0600-\u06FF]/;
const hasReplacement = (s) => typeof s === "string" && s.includes("\uFFFD");

async function main() {
  // ---------- QuranEnc catalog ----------
  const cat = await get("/quran/translations");
  check("quran translations 200", cat.status === 200 && cat.json?.success, `status=${cat.status}`);
  const sources = cat.json?.data?.sources ?? [];
  check("quran translations 14 works", sources.length >= 14, `count=${sources.length}`);
  const byKey = Object.fromEntries(sources.map((s) => [s.key, s]));
  for (const [key, kind, lang] of [
    ["english_rwwad", "translation", "en"],
    ["english_saheeh", "translation", "en"],
    ["english_hilali_khan", "translation", "en"],
    ["english_yacob", "translation", "en"],
    ["french_rashid", "translation", "fr"],
    ["french_hameedullah", "translation", "fr"],
    ["french_montada", "translation", "fr"],
    ["yoruba_mikail", "translation", "yo"],
    ["hausa_gummi", "translation", "ha"],
    ["arabic_yaseer", "tafsir", "ar"],
    ["arabic_nafahat", "tafsir", "ar"],
    ["arabic_moyassar", "tafsir", "ar"],
    ["arabic_mokhtasar", "tafsir", "ar"],
    ["french_mokhtasar", "tafsir", "fr"],
  ]) {
    const s = byKey[key];
    check(`source ${key} (${kind}, ${lang})`, !!s && s.kind === kind && s.language === lang && s.itemCount === 6236 && !!s.version, s ? `v${s.version}` : "missing");
  }
  check("source attribution english_saheeh", String(byKey.english_saheeh?.attribution || "").includes("Source: QuranEnc.com") && String(byKey.english_saheeh?.attribution).includes("version 1.1.2"), byKey.english_saheeh?.attribution);
  check("Al-Mukhtasar credited to Tafsir Center", String(byKey.arabic_mokhtasar?.attribution || "").includes("Tafsir Center"), byKey.arabic_mokhtasar?.attribution);
  check("Al-Muyassar credited to King Fahd Complex", String(byKey.arabic_moyassar?.attribution || "").includes("King Fahd Complex"), byKey.arabic_moyassar?.attribution);
  const yoOnly = await get("/quran/translations?language=yo&kind=translation");
  check("filter language=yo returns yoruba_mikail only", (yoOnly.json?.data?.sources ?? []).length === 1 && yoOnly.json.data.sources[0].key === "yoruba_mikail");
  const badKind = await get("/quran/translations?kind=bogus");
  check("reject bad kind", badKind.status === 400);

  // ---------- QuranEnc content ----------
  const saheeh = await get("/quran/translations/english_saheeh/surahs/1");
  const sa = saheeh.json?.data;
  check("english_saheeh surah 1 is 7 ayahs", saheeh.status === 200 && sa?.ayahs?.length === 7, `n=${sa?.ayahs?.length}`);
  check("english_saheeh ayah 1 text", String(sa?.ayahs?.[0]?.text || "").toLowerCase().includes("in the name of"), sa?.ayahs?.[0]?.text?.slice(0, 50));
  check("english_saheeh ayah 1 footnotes present", typeof sa?.ayahs?.[0]?.footnotes === "string" && sa.ayahs[0].footnotes.length > 20);
  check("english_saheeh ayah 1 arabic present", arabicRe.test(sa?.ayahs?.[0]?.arabic || ""), (sa?.ayahs?.[0]?.arabic || "").slice(0, 30));
  check("english_saheeh attribution in payload", String(sa?.source?.attribution || "").includes("Source: QuranEnc.com"));

  const yor = await get("/quran/translations/yoruba_mikail/surahs/1");
  check("yoruba_mikail surah 1 is 7 ayahs", yor.status === 200 && yor.json?.data?.ayahs?.length === 7);
  const yorText = yor.json?.data?.ayahs?.map((a) => a.text).join(" ") || "";
  check("yoruba text contains Yoruba diacritics", /[ọẹṣáàéèíìóòúùń]/u.test(yorText.normalize("NFC")), yorText.slice(0, 60));

  const hau = await get("/quran/translations/hausa_gummi/surahs/1");
  check("hausa_gummi surah 1 is 7 ayahs", hau.status === 200 && hau.json?.data?.ayahs?.length === 7);
  check("hausa text non-empty", (hau.json?.data?.ayahs?.[0]?.text || "").length > 10, hau.json?.data?.ayahs?.[0]?.text?.slice(0, 50));

  const fre = await get("/quran/translations/french_rashid/surahs/1");
  check("french_rashid surah 1 is 7 ayahs", fre.status === 200 && fre.json?.data?.ayahs?.length === 7);
  check("french text starts Au nom", /au nom/i.test(fre.json?.data?.ayahs?.[0]?.text || ""), fre.json?.data?.ayahs?.[0]?.text?.slice(0, 50));

  for (const key of ["arabic_yaseer", "arabic_nafahat", "arabic_moyassar", "arabic_mokhtasar"]) {
    const t = await get(`/quran/translations/${key}/surahs/1`);
    const ayahs = t.json?.data?.ayahs ?? [];
    const joined = ayahs.map((a) => a.text).join(" ");
    check(`${key} surah 1 (7 ayahs, Arabic, intact)`, t.status === 200 && ayahs.length === 7 && arabicRe.test(joined) && !hasReplacement(joined), `chars=${joined.length}`);
  }
  const frMokh = await get("/quran/translations/french_mokhtasar/surahs/1");
  check("french_mokhtasar surah 1 (7 ayahs)", frMokh.status === 200 && frMokh.json?.data?.ayahs?.length === 7);

  const one = await get("/quran/translations/english_saheeh/surahs/1/ayahs/1");
  check("single ayah route", one.status === 200 && String(one.json?.data?.text || "").toLowerCase().includes("in the name of") && arabicRe.test(one.json?.data?.arabic || ""));
  const badSurah = await get("/quran/translations/english_saheeh/surahs/115");
  check("reject surah 115", badSurah.status === 400);
  const badKey = await get("/quran/translations/not_a_key/surahs/1");
  check("unknown translation key 404", badKey.status === 404);

  // ---------- HadeethEnc ----------
  const langs = await get("/hadeeth-enc/languages");
  const langList = langs.json?.data?.languages ?? [];
  check("hadeeth-enc has 5 languages", langs.status === 200 && ["ar", "en", "fr", "ha", "yo"].every((l) => langList.some((x) => x.language === l)), langList.map((x) => x.language).join(","));
  check("hadeeth-enc attribution", langList.every((x) => String(x.attribution).includes("Source: HadeethEnc.com")));

  const enCats = await get("/hadeeth-enc/categories?language=en");
  check("hadeeth-enc en categories = 452", enCats.status === 200 && enCats.json?.data?.categories?.length === 452, `n=${enCats.json?.data?.categories?.length}`);
  const arCats = await get("/hadeeth-enc/categories?language=ar");
  check("hadeeth-enc ar categories = 493", arCats.status === 200 && arCats.json?.data?.categories?.length === 493, `n=${arCats.json?.data?.categories?.length}`);

  const enList = await get("/hadeeth-enc/hadeeths?language=en&per_page=5");
  check("hadeeth-enc en total = 2328", enList.status === 200 && enList.json?.data?.total === 2328 && enList.json?.data?.data?.length === 5, `total=${enList.json?.data?.total}`);

  const haList = await get("/hadeeth-enc/hadeeths?language=ha&per_page=5");
  check("hadeeth-enc ha total = 1753", haList.status === 200 && haList.json?.data?.total === 1753, `total=${haList.json?.data?.total}`);
  const yoList = await get("/hadeeth-enc/hadeeths?language=yo&per_page=5");
  check("hadeeth-enc yo total = 406", yoList.status === 200 && yoList.json?.data?.total === 406, `total=${yoList.json?.data?.total}`);
  const frList = await get("/hadeeth-enc/hadeeths?language=fr&per_page=5");
  check("hadeeth-enc fr total = 1790", frList.status === 200 && frList.json?.data?.total === 1790, `total=${frList.json?.data?.total}`);
  const arList = await get("/hadeeth-enc/hadeeths?language=ar&per_page=5");
  check("hadeeth-enc ar total = 3582", arList.status === 200 && arList.json?.data?.total === 3582, `total=${arList.json?.data?.total}`);

  const cat3 = await get("/hadeeth-enc/hadeeths?language=en&category_id=3&per_page=5");
  check("hadeeth-enc category 3 (Creed) has content", cat3.status === 200 && (cat3.json?.data?.total ?? 0) > 100, `total=${cat3.json?.data?.total}`);

  for (const lang of ["en", "ar", "fr", "ha", "yo"]) {
    const d = await get(`/hadeeth-enc/hadeeths/2753?language=${lang}`);
    const h = d.json?.data;
    check(`hadeeth 2753 in ${lang} has explanation`, d.status === 200 && String(h?.explanation || "").length > 20 && !!h?.hadeeth, `expl=${h?.explanation?.length}`);
    if (lang !== "ar") {
      check(`hadeeth 2753 in ${lang} keeps Arabic original`, String(h?.hadeethAr || "").length > 20 && arabicRe.test(h?.hadeethAr || ""));
    }
    check(`hadeeth 2753 in ${lang} attribution`, String(h?.source?.attribution || "").includes("Source: HadeethEnc.com") && String(h?.sourceUrl || "").includes(`/${lang}/browse/hadith/2753`));
  }
  const enH = await get("/hadeeth-enc/hadeeths/2753?language=en");
  check("hadeeth 2753 hints parsed as array", Array.isArray(enH.json?.data?.hints) && enH.json.data.hints.length > 0, `n=${enH.json?.data?.hints?.length}`);
  const arH = await get("/hadeeth-enc/hadeeths/2753?language=ar");
  check("hadeeth 2753 ar has reference", typeof arH.json?.data?.reference === "string" && arH.json.data.reference.length > 20);

  const srch = await get("/hadeeth-enc/search?language=en&q=prayer");
  check("hadeeth-enc search 'prayer' (en)", srch.status === 200 && (srch.json?.data?.data?.length ?? 0) > 0, `n=${srch.json?.data?.data?.length}`);
  const srchYo = await get("/hadeeth-enc/search?language=yo&q=Ramadan");
  check("hadeeth-enc search 'Ramadan' (yo)", srchYo.status === 200 && (srchYo.json?.data?.data?.length ?? 0) > 0, `n=${srchYo.json?.data?.data?.length}`);
  const shortQ = await get("/hadeeth-enc/search?language=en&q=ab");
  check("hadeeth-enc search rejects short query", shortQ.status === 400);
  const badLang = await get("/hadeeth-enc/hadeeths/2753?language=de");
  check("hadeeth-enc unavailable language 404", badLang.status === 404);
  const missingH = await get("/hadeeth-enc/hadeeths/99999999?language=en");
  check("hadeeth-enc missing hadith 404", missingH.status === 404);

  // ---------- Existing hadith cache sanity (optional while loading) ----------
  const cols = await get("/hadith/collections");
  console.log(`INFO  hadith collections visible: ${(cols.json?.data ?? []).length}`);

  console.log(`\n${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("check_content failed:", e);
  process.exit(1);
});
