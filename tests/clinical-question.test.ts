/**
 * a-vlm — klinik soru ekranlama (saf) + uç kablolama denetimi.
 *
 * Sınır: bu testler ad-soyad tanımayı KANITLAMAZ; yalnız yaygın kalıpları
 * reddettiğimizi ve metnin sınırlandığını doğrular.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  CLINICAL_QUESTION_INSTRUCTION, CLINICAL_QUESTION_MAX, clinicalQuestionLine, screenClinicalQuestion,
} from "../src/lib/clinicalQuestion";

let passed = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${name}: ${x} !== ${y}`);
  passed++;
};
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(name); passed++; };

// ── kabul ─────────────────────────────────────────────────────────────────
eq("sade soru", screenClinicalQuestion("Akut kanama var mı?"), { ok: true, text: "Akut kanama var mı?" });
eq("boşluklar sadeleşir", screenClinicalQuestion("  Kontrastsız   BT'de\n kanama  "), { ok: true, text: "Kontrastsız BT'de kanama" });
eq("kontrol karakteri", screenClinicalQuestion("a\u0000b\u001fc"), { ok: true, text: "a b c" });
eq("yaş serbest", screenClinicalQuestion("65 yaşında hastada pnömoni düşünülür mü?").ok, true);
eq("yılsız kısmi tarih serbest (belgeli sınır)", screenClinicalQuestion("12 mart kontrolünde büyüme var mı?").ok, true);
eq("ölçü serbest", screenClinicalQuestion("2.5 cm nodül 12.03 mm mi?").ok, true);
eq("modalite serbest", screenClinicalQuestion("PET-CT'de SUVmax artışı var mı?").ok, true);
ok("sınır uzunluk kabul", screenClinicalQuestion("a".repeat(CLINICAL_QUESTION_MAX)).ok);
eq("tam sınır metni", screenClinicalQuestion("a".repeat(CLINICAL_QUESTION_MAX)).ok && (screenClinicalQuestion("a".repeat(CLINICAL_QUESTION_MAX)) as { text: string }).text.length, CLINICAL_QUESTION_MAX);

// ── ret ───────────────────────────────────────────────────────────────────
const rej = (v: unknown) => { const r = screenClinicalQuestion(v); return r.ok ? null : r.code; };
eq("boş", rej("   "), "bos");
eq("metin değil", rej(7), "bos");
eq("undefined", rej(undefined), "bos");
eq("uzun", rej("a".repeat(CLINICAL_QUESTION_MAX + 1)), "cok-uzun");
eq("e-posta", rej("Sonucu dr.ahmet@hastane.gov.tr adresine gönderin"), "eposta");
eq("telefon", rej("Bilgi için 0532 123 45 67 arayın"), "telefon");
eq("telefon +90", rej("+90 532 123 45 67"), "telefon");
eq("TCKN", rej("Hasta 12345678901 için"), "kimlik-numarasi");
eq("hasta no 10 hane", rej("Hasta no 1234567890"), "kimlik-numarasi");
eq("IBAN", rej("TR12 3456 7890 1234 5678 9012"), "iban");
eq("URL", rej("https://ornek.test/rapor"), "baglanti");
eq("www", rej("www.ornek.test"), "baglanti");
eq("7 hane", rej("Erişim 1234567"), "uzun-sayi");
eq("bitişik tarih 8 hane", rej("20240312 tarihli tetkik"), "uzun-sayi");
eq("sayısal tarih", rej("12.03.2024 kontrolünde büyüme var mı?"), "tarih");
eq("ISO tarih", rej("2024-03-12 tarihli görüntü"), "tarih");
eq("yazılı tarih", rej("12 mart 2024 kontrolü"), "tarih");
eq("yazılı tarih büyük harf", rej("1 Ocak 2025 sonrası değişiklik"), "tarih");
eq("yazılı tarih katlanmış", rej("3 subat 2024 raporu"), "tarih");
ok("hatalar Türkçe ve boş değil", ["", "a".repeat(301), "a@b.co", "05321234567", "12345678901", "TR12 3456 7890", "http://x", "1234567", "12.03.2024"]
  .every((v) => { const r = screenClinicalQuestion(v); return !r.ok && r.error.trim().length > 0; }));

// ── talimat/satır ─────────────────────────────────────────────────────────
ok("talimat kimlik uyarısı taşır", CLINICAL_QUESTION_INSTRUCTION.includes("Kimlik bilgisi"));
ok("talimat uydurma yasağı", CLINICAL_QUESTION_INSTRUCTION.includes("EKLEME"));
eq("soru satırı", clinicalQuestionLine("Kanama var mı?"), "Klinik soru (bağlam): Kanama var mı?");

// ── uç kablolama ──────────────────────────────────────────────────────────
const route = readFileSync(join(process.cwd(), "src/app/api/reports/draft-impression/route.ts"), "utf8");
ok("uç ekranlamayı çağırır", route.includes("screenClinicalQuestion"));
ok("uç opt-in ister", route.includes("includeClinicalQuestion"));
ok("uç talimatı ekler", route.includes("CLINICAL_QUESTION_INSTRUCTION"));
ok("uç denetime metin yazmaz", /clinicalQuestion:\s*clinicalQuestionIncluded/.test(route));
const ui = readFileSync(join(process.cwd(), "src/components/ReportPrintModal.tsx"), "utf8");
ok("arayüz onay kutusu taşır", ui.includes("includeClinicalQuestion"));
ok("arayüz klinik soru alanı taşır", ui.includes("clinicalQuestion"));

console.log(`clinical-question: ${passed} assert OK`);
