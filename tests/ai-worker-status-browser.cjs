/* Gerçek durum bileşeni + sahte sağlık yanıtı; gerçek model/worker testi değil. */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function main() {
  const base = process.env.BASE_URL || "http://127.0.0.1:3000";
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let fileState = true;
    await page.route(/\/api\/deep-scan(?:\?.*)?$/, async (route) => {
      assert.equal(route.request().method(), "GET");
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        worker: "up", ok: true, modelFile: false, modelLoaded: false,
        brain: { modelFile: false, modelLoaded: false },
        knee: fileState === null ? {} : { modelFile: fileState },
      }) });
    });
    const response = await page.goto(`${base}/paketler`);
    assert.equal(response.status(), 200, `paketler HTTP: ${page.url()}`);
    const worker = page.getByTestId("ai-worker-status");
    const knee = worker.getByTestId("knee-worker-file-status");
    const verify = async (label) => {
      await knee.getByText(`Diz MR checkpoint dosyaları: ${label}`, { exact: true }).waitFor();
      const text = await knee.innerText();
      assert.doesNotMatch(text, /HAZIR/);
      assert.match(text, /çıkarım uyumluluğu doğrulanmaz/i);
      assert.match(text, /önceki aşama gerektiren cascade uyumluluğu doğrulanmadı/i);
    };
    try {
      await verify("VAR");
    } catch (error) {
      console.error("Sayfa:", page.url(), "Worker sayısı:", await worker.count(), "Sayfa hataları:", errors);
      if (await worker.count()) console.error("Worker metni:", await worker.innerText());
      throw error;
    }
    assert.match(await worker.innerText(), /Worker erişilebilir/);
    assert.doesNotMatch(await worker.innerText(), /Çıkarım bu makinede çalışıyor/);
    fileState = false;
    await worker.getByRole("button", { name: /Yenile/ }).click();
    await verify("YOK");
    fileState = null;
    await worker.getByRole("button", { name: /Yenile/ }).click();
    await verify("?");
    assert.deepEqual(errors, []);
    await context.close();
    console.log("Diz worker durumu: PASS (sahte HTTP ile gerçek tarayıcı bileşeni)");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
