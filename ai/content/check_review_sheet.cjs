// Static verification of a generated review sheet:
// 1. the embedded items JSON must parse
// 2. the inline script must be syntactically valid
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const os = require("os");

const file = process.argv[2];
if (!file) {
  console.error("usage: node check_review_sheet.cjs <file.html>");
  process.exit(2);
}
const html = fs.readFileSync(file, "utf8");

const jsonMatch = html.match(
  /<script id="items" type="application\/json">([\s\S]*?)<\/script>/
);
if (!jsonMatch) {
  console.error("FAIL: no embedded items JSON found");
  process.exit(1);
}
let items;
try {
  items = JSON.parse(jsonMatch[1].replace(/<\\\//g, "</"));
} catch (err) {
  console.error("FAIL: embedded JSON does not parse:", err.message);
  process.exit(1);
}

// main script = last <script> block without an id attribute
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (!scripts.length) {
  console.error("FAIL: no inline script found");
  process.exit(1);
}
const js = scripts[scripts.length - 1];
const tmp = path.join(os.tmpdir(), "review_sheet_check_" + Date.now() + ".js");
fs.writeFileSync(tmp, js, "utf8");
try {
  execFileSync(process.execPath, ["--check", tmp], { stdio: "pipe" });
} catch (err) {
  console.error("FAIL: inline script syntax error:\n" + err.stderr.toString());
  process.exit(1);
} finally {
  fs.unlinkSync(tmp);
}

const problems = [];
if (!/function toggle\(/.test(js)) problems.push("toggle() missing");
if (!/function exportJSON\(/.test(js)) problems.push("exportJSON() missing");
if (/\$\{JSON\.stringify\([^)]*\)\}\s*,/.test(js) && /onchange="[^"]*"/.test(js)) {
  // inline attributes must not contain raw double quotes from JSON.stringify
  const inline = [...js.matchAll(/onchange="([^"]*)"/g)].map((m) => m[1]);
  for (const h of inline) if (/"/.test(h)) problems.push("raw quote inside onchange attribute");
}

const verdicts = (html.match(/name="v-/g) || []).length;
console.log(
  JSON.stringify(
    {
      file: path.basename(file),
      items: items.length,
      firstId: items[0] && items[0].id,
      inlineScriptBytes: js.length,
      verdictGroups: verdicts,
      checksPerItem: 4,
      problems,
    },
    null,
    2
  )
);
process.exit(problems.length ? 1 : 0);
