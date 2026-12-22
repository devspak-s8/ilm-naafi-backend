const base = "https://api.ilm-naafi.com";

async function get(path) {
  const res = await fetch(base + path);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, ct: res.headers.get("content-type"), json, text };
}

const collections = await get("/hadith/collections");
const one = await get("/hadith/collections/nawawi40/books/1/hadiths?limit=1");

const h = one.json?.data?.data?.[0] ?? null;
const arabic = h?.arabic ?? "";
const arabicChars = [...arabic].filter((ch) => ch >= "\u0600" && ch <= "\u06FF").length;
const badChars = [...arabic].filter((ch) => ch === "\uFFFD" || ch === "\u0085").length;
const english = h?.english ?? "";

console.log(JSON.stringify({
  collectionsStatus: collections.status,
  contentType: collections.ct,
  collections: collections.json?.data?.map((c) => ({ name: c.name, titleEn: c.titleEn, total: c.totalHadith })),
  hadithsStatus: one.status,
  hadithId: h?.id,
  reference: h?.reference,
  arabicLength: arabic.length,
  arabicArabicLetters: arabicChars,
  arabicReplacementOrControl: badChars,
  arabicSample: arabic.slice(0, 60),
  englishSample: english.slice(0, 80),
  grades: h?.grades,
}, null, 2));
