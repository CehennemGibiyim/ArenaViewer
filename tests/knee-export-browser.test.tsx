/** Chromium ve gerçek React bileşeninin statik renderı; tam panel/worker veya klinik test değildir. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright";
import KneeDicomExportNotice from "../src/components/KneeDicomExportNotice";

async function main() {
  const markup = renderToStaticMarkup(<KneeDicomExportNotice />);
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(process.env.KNEE_TEST_CHROMIUM ? { executablePath: process.env.KNEE_TEST_CHROMIUM } : {}),
  });
  try {
    const page = await browser.newPage();
    let downloads = 0;
    page.on("download", () => { downloads++; });
    await page.setContent(`<html lang="tr"><body><button id="before">Önce</button>${markup}<button id="after">Sonra</button></body></html>`);
    const notice = page.getByTestId("knee-export-blocked");
    assert.equal(await notice.isVisible(), true);
    assert.match(await notice.innerText(), /geometrisi doğrulanmadığı/);
    const buttons = notice.locator("button");
    assert.equal(await buttons.count(), 4);
    const names = ["SEG indir", "RTSTRUCT indir", "SEG → PACS", "RTSTRUCT → PACS"];
    for (let i = 0; i < names.length; i++) {
      const button = buttons.nth(i);
      assert.equal(await button.isDisabled(), true, names[i]);
      assert.ok((await button.innerText()).includes(names[i]));
    }
    const clicks = await notice.evaluate((el) => {
      let count = 0;
      el.addEventListener("click", () => { count++; });
      el.querySelectorAll("button").forEach((button) => button.click());
      return count;
    });
    assert.equal(clicks, 0, "devre dışı düğmeler programatik click ile etkinleşmez");
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "after", "devre dışı düğmeler klavye odağına girmez");
    assert.equal(downloads, 0);
    console.log("Chromium diz dışa aktarım bildirimi: PASS (izole statik bileşen)");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
