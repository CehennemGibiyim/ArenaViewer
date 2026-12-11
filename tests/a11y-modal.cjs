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
 *      döndüğünü,
 *   6) «İçeriğe geç» bağlantısının **ilk Tab** durağı olduğunu, odaklanınca
 *      ekranda göründüğünü (translateY(-200%) açıldığını) ve Enter ile odağı
 *      `#viewer-main` bölgesine taşıdığını,
 *   7) belgenin `lang`/`title` taşıdığını,
 *   8) görünür **etkileşimli denetimlerin** gerçek hesaplanmış renkleriyle WCAG AA
 *      kontrastını (4.5 / büyük metin 3.0; saydam katmanlar arka planla
 *      harmanlanarak) sağladığını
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

/**
 * Görünür etkileşimli denetimlerin **hesaplanmış** renklerini ve etkin arka planını
 * toplar. Saydam arka planlar ata zincirinde harmanlanır (alfa bileşimi); gradyan
 * resimli atalar "bilinmiyor" sayılır ve örnek dışı bırakılır. WCAG oranı burada
 * `src/lib/a11y.ts` matematiğiyle aynı formülle hesaplanır (test bağımsızlığı için
 * tarayıcı içinde yeniden yazıldı; birim testi aynı formülü ayrıca sabitler).
 */
async function contrastSamples(page) {
  return page.evaluate(() => {
    const parse = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c || "");
      if (!m) return null;
      const p = m[1].split(",").map((v) => Number.parseFloat(v));
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat([1]);
    const lum = (rgb) => {
      const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    };
    const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const bgOf = (el) => {
      let acc = null;
      for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage && cs.backgroundImage !== "none") return null; // gradyan/resim: ölçülemez
        const c = parse(cs.backgroundColor);
        if (!c || c[3] === 0) continue;
        acc = acc ? over(acc, c) : c;
        if (acc[3] >= 1) return acc;
      }
      const root = parse(getComputedStyle(document.documentElement).backgroundColor);
      return acc ? over(acc, root && root[3] ? root : [7, 10, 15, 1]) : (root && root[3] ? root : [7, 10, 15, 1]);
    };

    const SELECTOR = 'button, a[href], select, [role="status"], [role="tab"], [role="dialog"] button';
    const out = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.closest('[aria-hidden="true"], [inert]')) continue;
      if (el.disabled === true || el.getAttribute("aria-disabled") === "true") continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.9) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
      if (!ownText) continue; // yalnız ikon/sarmalayıcı: metin çocukları ayrıca örneklenir
      const fg = parse(cs.color);
      const bg = bgOf(el);
      if (!fg || !bg) continue;
      const blendFg = fg[3] < 1 ? over(fg, bg) : fg;
      const size = Number.parseFloat(cs.fontSize);
      const bold = Number.parseInt(cs.fontWeight, 10) >= 700;
      const required = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
      const cr = ratio(blendFg, bg);
      out.push({
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || "").trim().slice(0, 28),
        size,
        bold,
        ratio: Math.round(cr * 100) / 100,
        required,
        pass: cr + 1e-9 >= required,
      });
    }
    return out;
  });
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

    // ── Belge dili / başlık ───────────────────────────────────────────────
    await check("belge lang=tr ve okunur title taşır", async () => {
      const meta = await page.evaluate(() => ({ lang: document.documentElement.lang, title: document.title }));
      assert.equal(meta.lang, "tr", `html lang=${meta.lang}`);
      assert.ok(meta.title.trim().length > 5, `title çok kısa: "${meta.title}"`);
    });

    // ── «İçeriğe geç» bağlantısı: klavye ile ilk durak ────────────────────
    await check("ilk Tab «İçeriğe geç» bağlantısına gider", async () => {
      await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
      await page.keyboard.press("Tab");
      // Görünürlük `transition: transform 120ms` ile gelir; kayma bitene kadar bekle
      // (aksi halde top hâlâ -200% ölçülür ve test yanlış kırılır).
      await page.waitForFunction(() => {
        const a = document.activeElement;
        return !!a && a.classList.contains("skip-link") && a.getBoundingClientRect().top >= 0;
      }, null, { timeout: 3000 });
      const s = await page.evaluate(() => {
        const a = document.activeElement;
        const r = a ? a.getBoundingClientRect() : { top: -999, height: 0, width: 0 };
        return {
          isSkip: !!a && a.classList.contains("skip-link"),
          text: a ? (a.textContent || "").trim() : "",
          href: a ? a.getAttribute("href") : null,
          top: Math.round(r.top),
          height: Math.round(r.height),
          width: Math.round(r.width),
          targetExists: !!document.querySelector("#viewer-main"),
          targetFocusable: (() => { const t = document.querySelector("#viewer-main"); return !!t && t.tabIndex >= -1 && t.tabIndex !== -2; })(),
        };
      });
      assert.equal(s.isSkip, true, `ilk Tab skip-link'e gitmedi: ${s.text}`);
      assert.equal(s.href, "#viewer-main", `href=${s.href}`);
      assert.equal(s.targetExists, true, "#viewer-main hedefi yok");
      assert.equal(s.targetFocusable, true, "#viewer-main programatik odaklanabilir değil (tabIndex yok)");
      // Odaklanmamışken translateY(-200%) ile gizli; odaklanınca görünmeli.
      assert.ok(s.top >= 0 && s.top < 60, `odaklanınca görünür değil (top=${s.top})`);
      assert.ok(s.height >= 16 && s.width >= 40, `hedef alanı çok küçük (${s.width}×${s.height})`);
    });

    await check("Enter skip-link hedefe odak taşır", async () => {
      await page.keyboard.press("Enter");
      const s = await page.evaluate(() => ({
        hash: location.hash,
        activeId: document.activeElement ? document.activeElement.id : "",
      }));
      assert.equal(s.hash, "#viewer-main", `hash=${s.hash}`);
      assert.equal(s.activeId, "viewer-main", `odak hedefe taşınmadı (active=${s.activeId || "yok"})`);
    });

    // ── Hesaplanmış renklerle WCAG AA kontrast denetimi ───────────────────
    await check("görünür etkileşimli denetimler AA kontrastını sağlar", async () => {
      const samples = await contrastSamples(page);
      assert.ok(samples.length >= 25, `çok az örnek toplandı (${samples.length}); denetim anlamsız olur`);
      const fails = samples.filter((x) => !x.pass);
      const list = fails
        .slice(0, 8)
        .map((f) => `${f.tag} "${f.text}" ${f.ratio}:1 < ${f.required}:1 (${f.size}px${f.bold ? ", kalın" : ""})`)
        .join(" | ");
      assert.equal(fails.length, 0, `${fails.length}/${samples.length} denetim AA altında: ${list}`);
    });

    // ── ID bağları gerçekten çözülüyor mu (çalışma anı) ───────────────────
    // Kaynak denetimi (`test:a11y-audit`) kimliğin **var olduğunu** doğrular;
    // burada o an DOM'da **çözüldüğü** doğrulanır: `aria-labelledby` hedefi
    // gerçekten basılmamışsa ekran okuyucu adı okumaz ve bunu kimse fark etmez.
    // Panel **açıkken** ölçülür: `aria-controls` hedefi koşullu render edilen
    // paneldir; kapalıyken DOM'da yoktur. Bu yüzden `aria-controls` bağı yalnız
    // panel açıkken anlamlıdır ve test o durumu kurar.
    await check("yardım paneli açıkken ID bağları çözülüyor", async () => {
      const toggle = page.getByTestId("help-toggle");
      await toggle.click();
      await page.getByTestId("help-center").waitFor();
      const r = await page.evaluate(() => {
        const attrs = ["aria-labelledby", "aria-describedby", "aria-controls"];
        const broken = [];
        let checked = 0;
        for (const el of document.querySelectorAll(attrs.map((a) => `[${a}]`).join(","))) {
          for (const a of attrs) {
            const v = el.getAttribute(a);
            if (!v) continue;
            for (const id of v.split(/\s+/).filter(Boolean)) {
              checked++;
              if (!document.getElementById(id)) broken.push(`${el.tagName.toLowerCase()}[${a}="${id}"]`);
            }
          }
        }
        return { checked, broken };
      });
      // Kapatmadan önce bağın hedefi gerçekten var mı: `aria-controls` paneli gösteriyor mu.
      const linked = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="help-toggle"]');
        const id = btn && btn.getAttribute("aria-controls");
        const target = id ? document.getElementById(id) : null;
        return { id, exists: !!target, role: target ? target.getAttribute("role") : null };
      });
      await page.keyboard.press("Escape");
      await page.getByTestId("help-center").waitFor({ state: "detached" });
      assert.ok(r.checked > 0, "sayfada hiç ID bağı yok; denetim anlamsız olur");
      assert.deepEqual(r.broken, [], `kırık ID bağları: ${r.broken.join(", ")}`);
      assert.equal(linked.exists, true, `aria-controls="${linked.id}" hedefi panel açıkken yok`);
      assert.equal(linked.role, "complementary", `denetlenen bölge role=${linked.role}`);
    });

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
