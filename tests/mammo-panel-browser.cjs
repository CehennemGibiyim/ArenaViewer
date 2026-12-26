/* Gerçek RightPanel + MammoComparePanel bileşenleri; izole Chromium ve sentetik seriler.
 * Yalnız arayüz davranışını doğrular; klinik, PACS veya gerçek hasta verisi testi değildir.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function main() {
  const bundle = await build({
    stdin: {
      contents: `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import RightPanel from "./src/components/RightPanel";

const user = { id: 1, username: "ui-test", fullName: "UI Test", title: "Dr.", regNo: "0", role: "radyolog" };

function makeSeries({ id, modality, laterality, viewPosition, base, unit, wl, ww }) {
  const width = 4;
  const height = 4;
  const pixels = new Float32Array(width * height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = base + i * 6;
  return {
    id,
    modality,
    description: modality === "MG" ? laterality + " " + viewPosition : "Beyin BT",
    bodyPart: modality === "MG" ? "MEME" : "BEYIN",
    patientName: "TEST",
    patientId: "1",
    patientAge: "50Y",
    patientSex: "F",
    studyDate: "2026-01-01",
    institution: "TEST",
    studyUid: "1.2.3",
    width,
    height,
    pixelSpacing: 0.1,
    sliceThickness: 0,
    defaultWL: wl,
    defaultWW: ww,
    unit,
    mammo: modality === "MG" ? { laterality, viewPosition, implant: false, tomosynthesis: false } : undefined,
    slices: [pixels],
    lesions: [],
    tags: [],
    isSample: false,
  };
}

const ct = makeSeries({ id: "ct-1", modality: "CT", base: 0, unit: "HU", wl: 40, ww: 80 });
const mgRight = makeSeries({ id: "mg-r-cc", modality: "MG", laterality: "R", viewPosition: "CC", base: 0, unit: "US", wl: 128, ww: 256 });
const mgLeft = makeSeries({ id: "mg-l-cc", modality: "MG", laterality: "L", viewPosition: "CC", base: 100, unit: "US", wl: 128, ww: 256 });

function propsFor(series, allSeries) {
  return {
    user,
    series,
    allSeries,
    currentSlice: 0,
    status: "idle",
    scan: null,
    mode: "kapsamli",
    setMode: () => {},
    clinicalNote: "",
    setClinicalNote: () => {},
    protocol: "auto",
    setProtocol: () => {},
    resolved: "none",
    analysis: null,
    revealedIds: new Set(),
    feed: [],
    engineNotes: [],
    onStart: () => {},
    onGotoFinding: () => {},
    activeFindingId: null,
    overlayOpacity: 0,
    setOverlayOpacity: () => {},
    hasMasks: false,
    annotations: [],
    pxMm: 0.1,
    onDeleteAnnotation: () => {},
    onClearAnnotations: () => {},
    onGotoSlice: () => {},
    keyImages: [],
    onRemoveKeyImage: () => {},
    patientReports: [],
    priorStudies: [],
    onOpenSaved: () => {},
    onOpenPrior: () => {},
    onRefreshReports: () => {},
    onTabChange: () => {},
    onOpenReportModal: () => {},
    currentReportStatus: "taslak",
    mskProtocolId: null,
    onMskSelect: () => {},
    mskPointCount: 0,
  };
}

function Harness() {
  const [kind, setKind] = useState("ct");
  const series = kind === "mg" ? mgRight : ct;
  const allSeries = kind === "mg" ? [mgRight, mgLeft] : [ct];
  return (
    <div style={{ width: 420, height: 900 }}>
      <button id="show-ct" type="button" onClick={() => setKind("ct")}>CT serisi</button>
      <button id="show-mg" type="button" onClick={() => setKind("mg")}>MG serisi</button>
      <div id="panel-root" style={{ height: 840 }}>
        <RightPanel {...propsFor(series, allSeries)} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<Harness />);
`,
      resolveDir: process.cwd(),
      loader: "tsx",
      sourcefile: "mammo-panel-fixture.tsx",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "next-alias",
        setup(b) {
          b.onResolve({ filter: /^@\// }, (args) => {
            const base = path.join(process.cwd(), "src", args.path.slice(2));
            for (const suffix of ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"]) {
              if (fs.existsSync(base + suffix)) return { path: base + suffix };
            }
            return { errors: [{ text: "Cannot resolve " + args.path }] };
          });
        },
      },
    ],
  });

  const html = '<!doctype html><html lang="tr"><body><div id="root"></div></body></html>';
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(process.env.KNEE_TEST_CHROMIUM ? { executablePath: process.env.KNEE_TEST_CHROMIUM } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 480, height: 920 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("http://mammo.test/", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await page.goto("http://mammo.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const panel = page.locator("#panel-root");
    const mammoTab = panel.getByRole("button", { name: "Mamografi", exact: true });
    await panel.getByRole("button", { name: "Vision AI", exact: true }).waitFor();

    assert.equal(await mammoTab.count(), 0, "CT serisinde Mamografi sekmesi görünmemeli");
    assert.equal(
      await panel.getByRole("button", { name: "Vision AI", exact: true }).getAttribute("aria-current"),
      "true",
      "CT serisinde AI sekmesi etkin olmalı",
    );

    await page.locator("#show-mg").click();
    await mammoTab.waitFor();
    assert.equal(await mammoTab.count(), 1, "Mamografi serisinde Mamografi sekmesi görünmeli");

    await mammoTab.click();
    const ayna = panel.getByRole("button", { name: "Ayna", exact: true });
    const blink = panel.getByRole("button", { name: "Blink", exact: true });
    const fark = panel.getByRole("button", { name: "Fark", exact: true });
    await ayna.waitFor();
    assert.equal(await blink.count(), 1, "Blink seçeneği görünmeli");
    assert.equal(await fark.count(), 1, "Fark seçeneği görünmeli");

    // Ayna: iki meme yan yana.
    assert.equal(await panel.locator("figure").count(), 2, "Ayna modu iki meme gösterir");
    assert.equal(await panel.locator("canvas").count(), 2, "Ayna modu iki kanvas çizer");
    await panel.getByText(/^SAĞ MEME · CC · kare 1$/).waitFor();
    await panel.getByText(/^SOL MEME · CC · kare 1$/).waitFor();

    // Blink: tek kanvas, iki taraf dönüşümlü.
    await blink.click();
    const blinkRange = panel.locator('input[type="range"]');
    await blinkRange.waitFor();
    assert.equal(await blinkRange.getAttribute("min"), "0.5");
    assert.equal(await blinkRange.getAttribute("max"), "3");
    assert.equal(await panel.locator("figure").count(), 0, "Blink modunda yan yana başlık kalmaz");
    assert.equal(await panel.locator("canvas").count(), 1, "Blink modu tek kanvas kullanır");
    await panel.getByText(/SOL MEME · CC · kare 1/).waitFor({ timeout: 3000 });

    // Fark: renk lejantı ve kazanç ayarı.
    await fark.click();
    await panel.getByText("FARK · CC", { exact: true }).waitFor();
    await panel.getByText(/sağ daha parlak/).first().waitFor();
    await panel.getByText(/sol daha parlak/).first().waitFor();
    await panel.getByText(/×2/).first().waitFor();
    const diffRange = panel.locator('input[type="range"]');
    assert.equal(await diffRange.count(), 1);
    assert.equal(await diffRange.getAttribute("min"), "1");
    assert.equal(await diffRange.getAttribute("max"), "8");
    assert.equal(await panel.locator("canvas").count(), 1, "Fark modu tek kanvas kullanır");
    assert.equal(
      await panel.getByText(/^SAĞ MEME · CC · kare/).count(),
      0,
      "Fark modunda ayna başlıkları kalmaz",
    );

    // Ayna'ya geri dönüş.
    await ayna.click();
    await panel.getByText(/^SAĞ MEME · CC · kare 1$/).waitFor();
    await panel.getByText(/^SOL MEME · CC · kare 1$/).waitFor();
    assert.equal(await panel.locator("figure").count(), 2);

    // Mamografi sekmesi açıkken CT serisine geçince sekme kaybolur ve AI sekmesi etkin olur.
    await page.locator("#show-ct").click();
    await panel.getByRole("button", { name: "Vision AI", exact: true }).waitFor();
    assert.equal(
      await panel.getByRole("button", { name: "Mamografi", exact: true }).count(),
      0,
      "Mamografi olmayan seriye geçince sekme kaybolmalı",
    );
    assert.equal(
      await panel.getByRole("button", { name: "Vision AI", exact: true }).getAttribute("aria-current"),
      "true",
      "Mamografi olmayan seriye geçince AI sekmesi etkin olmalı",
    );

    assert.deepEqual(errors, [], "sayfa hatası olmamalı");
    console.log("Mamografi sekmesi ve Ayna/Blink/Fark arayüzü: PASS (Chromium + izole gerçek bileşen)");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
