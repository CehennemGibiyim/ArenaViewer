/* i-a11y — gerçek tarayıcı doğrulaması (Playwright/Chromium).
 *
 * Neden: `inert` ve odak tuzağı birim testlerle (saf fonksiyonlar) doğrulanıyor,
 * ama gerçek tarayıcıda **etkisi** ölçülmüyordu. Bu betik modal panel açıkken:
 *   1) diyaloğun `role=dialog` + `aria-modal=true` olduğunu,
 *   2) odağın diyalog içine taşındığını,
 *   3) arka planın `inert` olduğunu (açan düğme dâhil — ekran okuyucu sanal
 *      imleci arka içeriğe ulaşamaz),
 *   4) Tab / Shift+Tab ile odağın diyalog içinde döndüğünü,
 *   5) Escape ile kapanınca `inert`'in temizlendiğini ve odağın **açan öğeye**
 *      döndüğünü
 * doğrular.
 *
 * Çalıştırma: uygulama production olarak ayakta olmalı (`npm start`).
 *   NEXT_PUBLIC_E2E_FIXTURES=true ile derlenmiş sürüm CI'da kullanılır.
 *   BASE_URL=http://localhost:3000 node tests/a11y-modal.cjs
 *
 * Sınır: bu betik NVDA/VoiceOver ile ekran okuyucu oturumu açmaz; `inert`
 * semantiğini tarayıcının erişilebilirlik ağacından dışlaması üzerinden
 * doğrular. Ekran okuyucu ile son doğrulama kurumda yapılmalıdır.
 */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const DIALOG = '[data-testid="intended-use"]';
const OPENER = 'button[title^="Hakkında"]';

const checks = [];
async function check(name, fn) {
  await fn();
  checks.push(name);
  console.log(`PASS ${name}`);
}

/** Diyalog açıldıktan sonra odağın içeri taşınmasını bekler (React etkisi bir kare sonra). */
async function waitFocusInside(page) {
  await page.waitForFunction((sel) => {
    const dlg = document.querySelector(sel);
    return !!dlg && !!document.activeElement && dlg.contains(document.activeElement);
  }, DIALOG);
}

/** Arka planın `inert` olmasını bekler. */
async function waitInert(page, present) {
  await page.waitForFunction(
    ({ state }) => (document.querySelectorAll("[inert]").length > 0) === state,
    { state: present },
  );
}

/** Diyalog açıkken erişilebilirlik durumunu tek yerde toplar. */
async function state(page) {
  return page.evaluate((sel) => {
    const dlg = document.querySelector(sel);
    const active = document.activeElement;
    const inertEls = Array.from(document.querySelectorAll("[inert]"));
    const opener = document.querySelector('button[title^="Hakkında"]');
    return {
      dialog: !!dlg,
      role: dlg ? dlg.getAttribute("role") : null,
      ariaModal: dlg ? dlg.getAttribute("aria-modal") : null,
      focusInside: !!dlg && !!active && dlg.contains(active),
      focusText: (active && active.textContent ? active.textContent : "").trim().slice(0, 40),
      inertCount: inertEls.length,
      dialogInert: !!dlg && (!!dlg.closest("[inert]") || dlg.inert === true),
      openerInert: !!opener && (opener.inert === true || !!opener.closest("[inert]")),
      openerExists: !!opener,
    };
  }, DIALOG);
}

async function main() {
    // CI'da Playwright'ın kendi chromium'u; kısıtlı ortamda CHROMIUM_PATH ile
  // sistem/harici bir başsız chromium da kullanılabilir (indirme engelliyse).
  const browser = await chromium.launch({
    args: ["--no-sandbox"],
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.getByTestId("workstation").waitFor();
    const opener = page.getByRole("button", { name: /Hakkında/ }).first();
    await opener.waitFor();

    // ── Kapanış öncesi temel durum ────────────────────────────────────────
    await check("modal kapalıyken hiçbir öğe inert değil", async () => {
      const before = await state(page);
      assert.equal(before.dialog, false, "diyalog kapalıyken DOM'da olmamalı");
      assert.equal(before.inertCount, 0, `kapalıyken ${before.inertCount} inert öğe var`);
    });

    // ── Açılış ────────────────────────────────────────────────────────────
    await opener.click();
    await page.locator(DIALOG).waitFor();
    await waitFocusInside(page);
    await waitInert(page, true);

    await check("diyalog rolü ve aria-modal doğru", async () => {
      const s = await state(page);
      assert.equal(s.dialog, true, "diyalog açılmadı");
      assert.equal(s.role, "dialog", `role=${s.role}`);
      assert.equal(s.ariaModal, "true", `aria-modal=${s.ariaModal}`);
    });

    await check("açılışta odak diyaloğun içinde", async () => {
      const s = await state(page);
      assert.equal(s.focusInside, true, "odak diyaloğa taşınmadı");
    });

    await check("arka plan inert: açan düğme de kapsam dışı", async () => {
      const s = await state(page);
      assert.equal(s.dialogInert, false, "diyaloğun kendisi inert olmamalı");
      assert.ok(s.inertCount > 0, "arka plan inert yapılmadı");
      assert.equal(s.openerInert, true, "açan düğme inert kapsamında değil");
    });

    // ── Tab / Shift+Tab döngüsü ───────────────────────────────────────────
    await check("Tab × 12 odak diyalog içinde kalır", async () => {
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Tab");
        const s = await state(page);
        assert.equal(s.focusInside, true, `Tab ${i + 1}. adımda odak dışarı çıktı (${s.focusText})`);
      }
    });

    await check("Shift+Tab × 6 odak diyalog içinde kalır", async () => {
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Shift+Tab");
        const s = await state(page);
        assert.equal(s.focusInside, true, `Shift+Tab ${i + 1}. adımda odak dışarı çıktı (${s.focusText})`);
      }
    });

    // ── Kapanış: Escape → odak geri, inert temiz ──────────────────────────
    await check("Escape kapatır, inert temizlenir, odak açan düğmeye döner", async () => {
      await page.keyboard.press("Escape");
      await page.locator(DIALOG).waitFor({ state: "detached" });
      await waitInert(page, false);
      await page.waitForFunction(() => /Hakkında/.test((document.activeElement && document.activeElement.textContent) || ""));
      const s = await state(page);
      assert.equal(s.dialog, false, "diyalog kapanmadı");
      assert.equal(s.inertCount, 0, `kapanışta ${s.inertCount} inert öğe kaldı`);
      assert.match(s.focusText, /Hakkında/, `odak açan düğmeye dönmedi: "${s.focusText}"`);
    });

    // ── İkinci açılış: temiz tekrar kullanım ──────────────────────────────
    await check("yeniden açılıp kapanabilir (durum sızmıyor)", async () => {
      await opener.click();
      await page.locator(DIALOG).waitFor();
      await waitFocusInside(page);
      await waitInert(page, true);
      const open = await state(page);
      assert.equal(open.focusInside, true, "ikinci açılışta odak diyaloğa taşınmadı");
      assert.ok(open.inertCount > 0, "ikinci açılışta arka plan inert değil");
      await page.keyboard.press("Escape");
      await page.locator(DIALOG).waitFor({ state: "detached" });
      await waitInert(page, false);
      const closed = await state(page);
      assert.equal(closed.inertCount, 0, "ikinci kapanışta inert kaldı");
    });

    assert.deepEqual(errors, [], `sayfa hatası: ${errors.join(" | ")}`);

    console.log(`\nErişilebilirlik (gerçek tarayıcı): ${checks.length} kontrol geçti`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
