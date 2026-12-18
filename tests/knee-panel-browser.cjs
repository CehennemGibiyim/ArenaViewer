/* Gerçek panel + sentetik MR demo verisi ve sahte worker yanıtı.
 * Yalnız NEXT_PUBLIC_E2E_FIXTURES=true ile derlenmiş sunucuda çalışır.
 * Model, gerçek diz MR, PACS veya klinik/geometri doğrulaması değildir.
 */
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { chromium } = require("playwright");

async function main() {
  const base = process.env.BASE_URL || "http://localhost:3000";
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1500, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    let inferenceRequests = 0, pacsRequests = 0, downloads = 0, sentSpacing = "";
    let releaseSecond;
    const secondResponse = new Promise((resolve) => { releaseSecond = resolve; });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__kneeTestClipboard = text; } } });
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (typeof input === "string" && input === "/api/deep-scan?protocol=knee") window.__kneeTestSignal = init?.signal;
        return originalFetch(input, init);
      };
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("download", () => { downloads++; });
    await page.route(/\/api\/pacs\/stow(?:\?.*)?$/, async (route) => { pacsRequests++; await route.abort(); });
    await page.route(/\/api\/deep-scan\?protocol=knee$/, async (route) => {
      inferenceRequests++;
      if (inferenceRequests === 2) {
        await secondResponse;
        await route.abort().catch(() => {});
        return;
      }
      const dims = route.request().headers()["x-dims"] || "";
      sentSpacing = route.request().headers()["x-spacing"] || "";
      assert.match(dims, /^\d+,\d+,\d+$/);
      const [z, y, x] = dims.split(",").map(Number);
      assert.ok(z >= 12 && z * y * x <= 10_000_000);
      const labels = Buffer.alloc(z * y * x);
      labels[0] = 5;
      await route.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "x-dims": dims, "x-elapsed-ms": "42" }, body: zlib.gzipSync(labels) });
    });

    await page.goto(base);
    await page.getByTestId("workstation").waitFor();
    const side = page.locator('aside[aria-label="Seri listesi"]');
    // Demo beyin MR'si yalnız panel davranışı için kullanılır, diz modeli koşmaz.
    await side.getByText("Beyin / Orbit MR (T2 FLAIR)", { exact: true }).click();
    await page.locator('button[data-help-id="diz-panel"]').click();
    const panel = page.getByTestId("knee-seg-panel");
    const notice = panel.getByTestId("knee-export-blocked");
    await notice.waitFor();
    assert.equal(inferenceRequests, 1, "sahte diz worker yanıtı kullanıldı");
    assert.match(await notice.innerText(), /geometrisi doğrulanmadığı/);
    const actions = notice.locator("button");
    assert.equal(await actions.count(), 4);
    for (let i = 0; i < 4; i++) assert.equal(await actions.nth(i).isDisabled(), true);
    await notice.evaluate((el) => el.querySelectorAll("button").forEach((b) => b.click()));
    await panel.getByRole("button", { name: "Rapora ekle" }).click();
    await page.waitForFunction(() => typeof window.__kneeTestClipboard === "string");
    const report = await page.evaluate(() => window.__kneeTestClipboard);
    assert.ok(report.includes(`Gönderilen aralık (z, y, x): ${sentSpacing.split(",").join(", ")} mm`), "özette işçiye gönderilen aralık yer alır");
    assert.match(report, /Fiziksel geometri ve maske hizalaması doğrulanmadı/);
    assert.match(report, /tahmini .* mL/);
    await panel.getByRole("button", { name: "Kapat" }).click();
    await page.evaluate(() => { window.__kneeTestSignal = null; });
    await page.locator('button[data-help-id="diz-panel"]').click();
    await page.waitForFunction(() => window.__kneeTestSignal && !window.__kneeTestSignal.aborted);
    await page.getByTestId("knee-seg-panel").getByRole("button", { name: "Kapat" }).click();
    await page.waitForFunction(() => window.__kneeTestSignal?.aborted === true);
    releaseSecond();
    assert.equal(pacsRequests, 0, "kilitli panel PACS isteği başlatmaz");
    assert.equal(downloads, 0, "kilitli panel indirme başlatmaz");
    assert.deepEqual(errors, []);
    console.log("Sentetik MR + sahte worker ile diz paneli dışa aktarım kilidi: PASS");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
