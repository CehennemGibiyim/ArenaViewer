/** Chromium ile sentetik gzip akışı; gerçek worker/geometri/klinik doğrulama değil. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const zlib = require("node:zlib");
const ts = require("typescript");
const { chromium } = require("playwright");

async function main() {
  const source = fs.readFileSync("src/lib/kneeMaskStream.ts", "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const normal = zlib.gzipSync(Buffer.from([0, 1, 9, 2])).toString("base64");
  const tooLarge = zlib.gzipSync(Buffer.alloc(1_000_000)).toString("base64");
  const invalid = zlib.gzipSync(Buffer.from([0, 10])).toString("base64");
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setContent("<html><body>synthetic</body></html>");
    await page.addScriptTag({ content: `(() => { const exports = {}; ${js}\nwindow.kneeMaskTest = exports; })();` });
    const actual = await page.evaluate(async ({ normal, tooLarge, invalid }) => {
      const api = window.kneeMaskTest;
      const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const attempt = async (s, count) => {
        try { return { values: [...await api.decodeKneeMask(new Response(bytes(s)), count)] }; }
        catch { return { rejected: true }; }
      };
      return {
        supported: typeof DecompressionStream !== "undefined",
        good: await attempt(normal, 4),
        excessive: await attempt(tooLarge, 4),
        invalid: await attempt(invalid, 2),
        truncated: await attempt(btoa(String.fromCharCode(...bytes(normal).slice(0, -3))), 4),
      };
    }, { normal, tooLarge, invalid });
    assert.equal(actual.supported, true);
    assert.deepEqual(actual.good, { values: [0, 1, 9, 2] });
    assert.deepEqual(actual.excessive, { rejected: true });
    assert.deepEqual(actual.invalid, { rejected: true });
    assert.deepEqual(actual.truncated, { rejected: true });
    console.log("Chromium sentetik diz maske akışı: PASS");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
