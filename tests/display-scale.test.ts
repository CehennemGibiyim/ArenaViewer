/**
 * i-mobile: bölgesel yazı tipi/kontrast ölçeği + kaydırmalı düzen seçici.
 *
 * Burada doğrulanan sözleşmeler:
 *  1. Ölçek kademeleri sabittir, geçersiz değer **sessizce varsayılana** inmez
 *     (kayıt katmanı reddeder), okuma katmanı ise normalize eder.
 *  2. Kök yazı tipi px değerleri `globals.css` ile birebir aynıdır — CSS ile
 *     JS ayrışırsa ölçek «seçildi ama etkisi yok» hâline düşerdi.
 *  3. Kontrast kademeleri ile `globals.css` değişkenleri aynıdır ve `.hc`
 *     (tam kontrast teması) bu ölçekten bağımsız kalır.
 *  4. Düzen seçici: 8 düzen, sabit sıra, döngüsel klavye gezinmesi, en az
 *     36 px dokunma hedefi, `radiogroup` semantiği.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BASE_ROOT_FONT_PX, CONTRAST_SCALES, CONTRAST_SCALE_LABELS, CONTRAST_SCALE_NOTE, CONTRAST_ATTR,
  FONT_SCALES, FONT_SCALE_ATTR, FONT_SCALE_LABELS, FONT_SCALE_NOTE, contrastOverrides, displayScaleFrom,
  fontScaleLabel, isContrastScale, isFontScale, normalizeContrastScale, normalizeFontScale, rootFontSizePx,
} from "../src/lib/displayScale";
import {
  LAYOUT_PICKER_HINT, LAYOUT_PICKER_LABEL, LAYOUT_PICKER_MIN_PX, layoutOption, layoutOptions, layoutParts,
  layoutShortLabel, nextLayout,
} from "../src/lib/layoutPicker";
import { DEFAULT_PREFS, LAYOUTS, mergePrefs, sanitizePrefs } from "../src/lib/prefs";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── 1) Ölçek kademeleri ve doğrulama ────────────────────────────────────────
ok(FONT_SCALES.length === 4 && FONT_SCALES[0] === 1, "dört yazı tipi kademesi tanımlı ve taban 1");
ok(FONT_SCALES.every((s, i) => i === 0 || s > FONT_SCALES[i - 1]), "kademeler artan sırada");
ok(isFontScale(1) && isFontScale(1.25) && isFontScale("1.4"), "sayı ve sayısal dizgi kabul edilir");
ok(!isFontScale(1.33) && !isFontScale("abc") && !isFontScale(null), "tanımsız ölçek reddedilir");
ok(normalizeFontScale(1.1) === 1.1 && normalizeFontScale("1.25") === 1.25, "normalize geçerli değeri korur");
ok(normalizeFontScale(9) === 1 && normalizeFontScale(undefined) === 1, "normalize geçersiz değeri tabana indirir");
ok(Object.keys(FONT_SCALE_LABELS).length === FONT_SCALES.length, "her kademenin okunur etiketi var");
ok(fontScaleLabel(1.25).includes("%125") && fontScaleLabel(1.25).includes("Çok"), "etiket yüzdeyi ve adı taşır");
ok(FONT_SCALE_NOTE.includes("tuval"), "not, ölçeğin görüntü tuvaline uygulanmadığını söyler");

// ── 2) Kök px değerleri globals.css ile aynı ────────────────────────────────
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const rootPx = (scale: string) => {
  const m = new RegExp(`html\\[${FONT_SCALE_ATTR}="${scale}"\\]\\s*\\{\\s*font-size:\\s*([\\d.]+)px`).exec(css);
  return m ? Number(m[1]) : null;
};
ok(rootPx("1.1") === rootFontSizePx(1.1) && rootPx("1.25") === rootFontSizePx(1.25) && rootPx("1.4") === rootFontSizePx(1.4), "kök px değerleri CSS ile birebir aynı");
ok(BASE_ROOT_FONT_PX === 16 && rootFontSizePx(1) === 16, "taban kök yazı tipi 16px");
ok(rootFontSizePx(1.4) < 24, "en büyük kademe düzeni bozmayacak kadar ölçülü (22.4px)");

// ── 3) Kontrast kademeleri ─────────────────────────────────────────────────
ok(CONTRAST_SCALES.length === 3 && CONTRAST_SCALES[0] === "normal", "üç kontrast kademesi, ilki normal");
ok(isContrastScale("yuksek") && !isContrastScale("asiri"), "bilinmeyen kontrast reddedilir");
ok(normalizeContrastScale("yuksek") === "yuksek" && normalizeContrastScale("x") === "normal", "normalize güvenli");
ok(Object.keys(contrastOverrides("normal")).length === 0, "normal kademe hiçbir değişkeni ezmez");
ok(contrastOverrides("artan")["--sl500"] === "#cbd5e1", "artan kademe ikincil metni açar");
ok(Object.keys(contrastOverrides("yuksek")).length > Object.keys(contrastOverrides("artan")).length, "en belirgin kademe daha çok değişken ezer");
const contrastBlock = (name: string) => {
  const m = new RegExp(`html\\[${CONTRAST_ATTR}="${name}"\\]\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) return {} as Record<string, string>;
  return Object.fromEntries([...m[1].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)].map((x) => [x[1], x[2].toLowerCase()]));
};
const artanCss = contrastBlock("artan");
const yuksekCss = contrastBlock("yuksek");
ok(Object.entries(contrastOverrides("artan")).every(([k, v]) => artanCss[k] === v.toLowerCase()), "artan kademe CSS değişkenleriyle aynı");
ok(Object.entries(contrastOverrides("yuksek")).every(([k, v]) => yuksekCss[k] === v.toLowerCase()), "en belirgin kademe CSS değişkenleriyle aynı");
ok(css.includes(".hc {") && !css.includes(`.hc[${CONTRAST_ATTR}`), "tam kontrast teması (.hc) bölgesel ölçekten ayrı kalır");
ok(CONTRAST_SCALE_NOTE.includes("hc"), "kontrast notu tam kontrast temasını işaret eder");
ok(Object.keys(CONTRAST_SCALE_LABELS).length === CONTRAST_SCALES.length, "her kontrast kademesinin etiketi var");

// ── 4) Tercih kaydına entegrasyon ──────────────────────────────────────────
ok(DEFAULT_PREFS.fontScale === 1 && DEFAULT_PREFS.contrast === "normal", "varsayılan ölçek nötr");
ok(sanitizePrefs({ fontScale: 1.25 }).fontScale === 1.25 && sanitizePrefs({ contrast: "artan" }).contrast === "artan", "geçerli ölçek beyaz listede");
ok(Object.keys(sanitizePrefs({ fontScale: 2, contrast: "çok" })).length === 0, "uydurma ölçek kayda geçmez");
ok(mergePrefs(DEFAULT_PREFS, { fontScale: 1.4, contrast: "yuksek" }).fontScale === 1.4, "merge ölçeği uygular, diğer alanları korur");
ok(displayScaleFrom({ fontScale: "1.1", contrast: "yuksek" }).fontScale === 1.1, "kayıttan okurken dizgi ölçek kabul edilir");
ok(displayScaleFrom(null).fontScale === 1 && displayScaleFrom(null).contrast === "normal", "boş kayıt nötr ölçek döner");

// ── 5) Düzen seçici kuralları ──────────────────────────────────────────────
ok(layoutOptions().length === LAYOUTS.length && layoutOptions().length === 8, "sekiz düzen seçeneği listelenir");
ok(layoutOptions()[0].value === "1x1", "sıra tek panelle başlar");
ok(layoutParts("2x3").rows === 2 && layoutParts("2x3").cols === 3, "2x3 → 2 satır, 3 sütun");
ok(layoutParts("9x9").rows === 1 && layoutParts("9x9").cols === 1, "geçersiz düzen çökmez, 1×1 döner");
ok(layoutOption("3x2").label === "3×2" && layoutOption("3x2").title.includes("6 panel"), "etiket ve ipucu panel sayısını taşır");
ok(layoutShortLabel("1x3") === "1×3", "kısa etiket okunur biçimde");
ok(nextLayout("1x1", 1) === "1x2" && nextLayout("1x2", -1) === "1x1", "ok tuşu komşu düzene geçer");
ok(nextLayout("3x2", 1) === "1x1" && nextLayout("1x1", -1) === "3x2", "liste sınırında döngüsel sarar");
ok(nextLayout("1x1", 0) === "1x1", "sıfır adım seçimi değiştirmez");
ok(LAYOUT_PICKER_MIN_PX >= 36, "dokunma hedefi en az 36 px");
ok(LAYOUT_PICKER_LABEL === "Izgara düzeni", "seçici erişilebilir adı tanımlı");
ok(LAYOUT_PICKER_HINT.includes("ok tuşları"), "ipucu klavye kullanımını söyler");

// ── 6) Arayüz bağlantıları (kaynak sözleşmesi) ─────────────────────────────
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const picker = read("src/components/LayoutPicker.tsx");
const workstation = read("src/components/Workstation.tsx");
const panel = read("src/components/PreferencesPanel.tsx");
const layout = read("src/app/layout.tsx");

ok(picker.includes('role="radiogroup"') && picker.includes('role="radio"'), "seçici radyo grubu semantiği kullanır");
ok(picker.includes("min-h-9") && picker.includes("snap-x"), "seçici kaydırmalı ve 36 px hedefli");
ok(picker.includes("overflow-x-auto") && picker.includes("ArrowRight"), "yatay kaydırma + ok tuşu desteği");
ok(picker.includes('aria-checked={on}'), "seçili düzen ekran okuyucuya bildirilir");
ok(workstation.includes("<LayoutPicker") && !workstation.includes('aria-label="Izgara düzeni"\n          value={layout}'), "iş istasyonu açılır liste yerine kaydırmalı seçici kullanır");
ok(panel.includes("<LayoutPicker") && panel.includes("applyDisplayScale("), "tercih paneli seçiciyi ve ölçek uygulamasını kullanır");
ok(panel.includes('role="radiogroup" aria-label="Yazı tipi ölçeği"'), "yazı tipi ölçeği erişilebilir radyo grubu");
ok(panel.includes('role="radiogroup" aria-label="Kontrast ölçeği"'), "kontrast ölçeği erişilebilir radyo grubu");
ok(layout.includes("<DisplayScaleInit />"), "ölçek tüm sayfalarda açılışta uygulanır");
ok(read("src/lib/prefsStore.ts").includes("applyDisplayScale") && read("src/lib/prefsStore.ts").includes("FONT_SCALE_STORAGE_KEY"), "cihaz katmanı ölçeği saklar ve uygular");

if (failed) {
  console.error(`${failed} ölçek/seçici testi başarısız`);
  process.exit(1);
}
assert.equal(failed, 0);
console.log("Tüm bölgesel ölçek ve düzen seçici testleri geçti.");
