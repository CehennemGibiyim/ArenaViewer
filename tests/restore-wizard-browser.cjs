/* Gerçek React bileşeni + sahte API ile plan/rapor etkileşimi.
 * Yedek yazma, gerçek sunucu/veri veya kurum tatbikatı değildir. */
const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function main() {
  const bundle = await build({
    stdin: {
      contents: `import React from "react";
import { createRoot } from "react-dom/client";
import RestoreWizardPanel from "./src/components/RestoreWizardPanel";
window.__verify = { ok: true, checked: 2, errors: [], warnings: ["sentetik uyarı"] };
window.__calls = [];
window.fetch = async (_input, init) => {
  const data = JSON.parse(init.body);
  window.__calls.push(data.verify ? "verify" : "restore");
  return new Response(JSON.stringify(data.verify ? window.__verify : {
    ok: true, plan: { write: ["eksik.dcm"], skip: ["same.dcm"], extra: [] },
    missing: ["eksik.dcm"], extraScope: "not-enumerated"
  }), { status: 200, headers: { "Content-Type": "application/json" } });
};
URL.createObjectURL = (blob) => { window.__reportBlob = blob; return "blob:synthetic"; };
URL.revokeObjectURL = () => {};
HTMLAnchorElement.prototype.click = function() { window.__reportName = this.download; };
createRoot(document.getElementById("root")).render(<RestoreWizardPanel flash={() => {}} user="synthetic" />);`,
      resolveDir: process.cwd(), loader: "tsx", sourcefile: "restore-fixture.tsx",
    },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"],
    ...(process.env.KNEE_TEST_CHROMIUM ? { executablePath: process.env.KNEE_TEST_CHROMIUM } : {}) });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("http://restore.test/", (route) => route.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><html lang="tr"><body><div id="root"></div></body></html>' }));
    await page.goto("http://restore.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const wizard = page.getByTestId("restore-wizard");
    const input = wizard.locator('input[data-restore-input="1"]');
    const manifest = { format: "atikviewer-yedek", version: 1, source: "synthetic", createdAt: "2026-01-01", appVersion: "test", entries: [
      { key: "same.dcm", size: 1, sha256: "a".repeat(64), encrypted: false, shaScope: "plain" },
      { key: "eksik.dcm", size: 1, sha256: "b".repeat(64), encrypted: false, shaScope: "plain" },
    ] };
    await input.setInputFiles({ name: "synthetic.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(manifest)) });
    await wizard.getByText(/2 girdi/).waitFor();
    await wizard.getByRole("button", { name: /Bütünlüğü denetle/ }).click();
    try { await wizard.getByTestId("restore-verify").waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Denetim görünmedi: ${await wizard.innerText()}`, { cause: error }); }
    await wizard.getByRole("button", { name: /Plan çıkar/ }).click();
    const plan = wizard.getByTestId("restore-plan");
    await plan.waitFor();
    assert.match(await plan.innerText(), /1 girdi depoda bulunamadı/);
    assert.match(await plan.innerText(), /manifest dışı nesneler taranmadı/);
    const download = wizard.getByRole("button", { name: /DR raporunu indir/ });
    assert.equal(await download.isDisabled(), true);
    await wizard.locator('input[type="checkbox"]').check();
    await download.click();
    await page.waitForFunction(() => Boolean(window.__reportBlob));
    const report = await page.evaluate(() => window.__reportBlob.text());
    assert.match(report, /DEPODA OLMAYAN/);
    assert.match(report, /eksik\.dcm/);
    assert.match(report, /UYARI: sentetik uyarı/);
    assert.match(report, /kişisel veya hassas bilgi içerebilir/);
    assert.match(report, /manifest dışı nesneler taranmadı/);
    assert.doesNotMatch(report, /hasta verisi içermez|Yazılabilir dosyalar/);
    assert.match(await wizard.getByTestId("restore-verdict").innerText(), /1 girdi depoda bulunamadı/);
    await page.evaluate(() => { window.__verify = { ok: false, checked: 0, errors: [], warnings: [] }; });
    await wizard.getByRole("button", { name: /Bütünlüğü denetle/ }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="restore-verify"]')?.textContent?.includes("başarısız (0 hata)"));
    assert.equal(await download.isDisabled(), true, "yeniden denetim önceki plan ve onayı siler");
    await wizard.getByRole("button", { name: /Plan çıkar/ }).click();
    await wizard.getByRole("alert").waitFor();
    assert.deepEqual(await page.evaluate(() => window.__calls), ["verify", "restore", "verify"], "başarısız denetimden sonra sunucu planı çağrılmaz");
    assert.deepEqual(errors, []);
    console.log("Yedek plan sihirbazı: Chromium + sentetik API PASS");
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
