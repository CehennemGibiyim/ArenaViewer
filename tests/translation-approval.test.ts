/**
 * i18n-report-body — çeviri onay kaydı (saf çekirdek `translationApproval`).
 *
 * Kapsam: senkron SHA-256 vektörleri, kaynak/tablo parmak izi determinizmi,
 * fail-closed kayıt ayrıştırma, durum matrisi ve rota/modal kaynak kilidi.
 * Klinik doğrulama değildir: testler bağlayıcı özetlerin determinizmini ve
 * eskime kapılarının kapanışını kanıtlar.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { parsePhraseTable } from "../src/lib/reportBodyI18n";
import {
  approvalSettingKey, approvalStatus, isSha256Hex, parseApprovalRecord,
  phraseTableFingerprint, sha256HexSync, translationSourceHash,
  type TranslationApprovalRecord,
} from "../src/lib/translationApproval";

let passed = 0;
const ok = (name: string, fn: () => void) => { fn(); passed++; };
const eq = (name: string, a: unknown, b: unknown) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${name}: ${x} !== ${y}`);
  passed++;
};

// ── SHA-256 vektörleri (FIPS 180-4 örnekleri) ──────────────────────────────
eq("sha256 boş", sha256HexSync(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
eq("sha256 abc", sha256HexSync("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
eq("sha256 56 bayt", sha256HexSync("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
  "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
ok("sha256 Türkçe metin deterministik", () => {
  eq("aynı girdi aynı özet", sha256HexSync("akciğer şeffaf"), sha256HexSync("akciğer şeffaf"));
});

// ── kaynak özeti ────────────────────────────────────────────────────────────
const FIELDS = {
  clinicalInfo: "Göğüs ağrısı", technique: "Kontrastsız BT",
  findingsText: "Akciğer şeffaftır.", impression: "Normal", recommendation: "Klinik takip",
};
ok("kaynak özeti kırpma duyarsız", () => {
  eq("boşluk farkı özeti değiştirmez",
    translationSourceHash({ ...FIELDS, findingsText: "  Akciğer şeffaftır.  " }),
    translationSourceHash(FIELDS));
});
ok("alan değişimi özeti değiştirir", () => {
  assert.notEqual(
    translationSourceHash({ ...FIELDS, impression: "Pnömoni?" }),
    translationSourceHash(FIELDS),
  );
  passed++;
});
ok("eksik opsiyonel alan boşla aynı", () => {
  const { clinicalInfo: _c, ...rest } = FIELDS;
  eq("undefined ≈ boş", translationSourceHash(rest), translationSourceHash({ ...FIELDS, clinicalInfo: "" }));
});

// ── tablo parmak izi ────────────────────────────────────────────────────────
const TABLE_A = "Akciğer şeffaf görünümündedir. = Lungs are clear.\nKırık izine rastlanmadı. = No fracture seen.";
const TABLE_B = "Kırık izine rastlanmadı. = No fracture seen.\nAkciğer şeffaf görünümündedir. = Lungs are clear.";
ok("parmak izi sıra bağımsız", () => {
  eq("aynı girişler aynı iz",
    phraseTableFingerprint(parsePhraseTable(TABLE_A, { lang: "en" })),
    phraseTableFingerprint(parsePhraseTable(TABLE_B, { lang: "en" })));
});
ok("hedef değişimi izi değiştirir", () => {
  assert.notEqual(
    phraseTableFingerprint(parsePhraseTable(TABLE_A, { lang: "en" })),
    phraseTableFingerprint(parsePhraseTable(TABLE_A.replace("Lungs are clear.", "Lung fields clear."), { lang: "en" })),
  );
  passed++;
});
eq("tablosuz iz boş metnin özeti", phraseTableFingerprint(null), sha256HexSync(""));
eq("boş tablo metni de boş özet", phraseTableFingerprint(parsePhraseTable("", { lang: "en" })), sha256HexSync(""));

// ── kayıt ayrıştırma (fail-closed) ──────────────────────────────────────────
const REC: TranslationApprovalRecord = {
  v: 1, reportId: 42, lang: "en",
  sourceHash: sha256HexSync("kaynak"), tableHash: sha256HexSync("tablo"),
  state: "kismi", coverage: 60, byId: 7, byName: "Dr. Ayşe Yılmaz", at: "2026-12-01T10:00:00.000Z",
};
ok("geçerli kayıt gidiş-dönüş", () => {
  eq("roundtrip", parseApprovalRecord(JSON.stringify(REC)), REC);
  eq("nesne girişi", parseApprovalRecord(REC), REC);
});
ok("bozuk kayıtlar reddedilir", () => {
  const bad: unknown[] = [
    "", "   ", "{bozuk", "42", JSON.stringify({ ...REC, v: 2 }),
    JSON.stringify({ ...REC, lang: "xx" }), JSON.stringify({ ...REC, sourceHash: "XYZ" }),
    JSON.stringify({ ...REC, tableHash: REC.tableHash.toUpperCase() }),
    JSON.stringify({ ...REC, state: "hepsi" }), JSON.stringify({ ...REC, coverage: 101 }),
    JSON.stringify({ ...REC, coverage: 60.5 }), JSON.stringify({ ...REC, byName: "" }),
    JSON.stringify({ ...REC, at: "dün" }), JSON.stringify({ ...REC, reportId: 0 }),
    null, undefined, 42,
  ];
  for (const b of bad) eq("red", parseApprovalRecord(b), null);
});
eq("ayar anahtarı", approvalSettingKey(42, "de"), "report.translation.42.de");
eq("hex64", isSha256Hex(REC.sourceHash), true);
eq("hex64 üst harf reddi", isSha256Hex(REC.sourceHash.toUpperCase()), false);

// ── durum matrisi ───────────────────────────────────────────────────────────
const CUR = { sourceHash: REC.sourceHash, tableHash: REC.tableHash };
eq("kayıt yok", approvalStatus(null, CUR), "yok");
eq("birebir aynı", approvalStatus(REC, CUR), "gecerli");
eq("kaynak değişti", approvalStatus(REC, { ...CUR, sourceHash: sha256HexSync("x") }), "kaynak-degisti");
eq("tablo değişti", approvalStatus(REC, { ...CUR, tableHash: sha256HexSync("y") }), "tablo-degisti");
eq("ikisi de değişti → kaynak öncelikli",
  approvalStatus(REC, { sourceHash: sha256HexSync("x"), tableHash: sha256HexSync("y") }), "kaynak-degisti");

// ── rota/modal kaynak kilidi ────────────────────────────────────────────────
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
ok("rota sunucu tarafı bağlayıcıyı uygular", () => {
  const src = read("src/app/api/reports/[id]/translation-approval/route.ts");
  assert.ok(src.includes("reportAccessFor"));
  assert.ok(src.includes("sourceHashOf(loaded.row)"));
  assert.ok(src.includes("report.translation_approve"));
  assert.ok(src.includes("deleteSetting"));
  assert.ok(!src.includes("b.sourceHash"));
  passed += 5;
});
ok("modal onay kapısını uygular", () => {
  const src = read("src/components/ReportTranslationModal.tsx");
  assert.ok(src.includes("phraseTableFingerprint"));
  assert.ok(src.includes("translation-approve"));
  assert.ok(src.includes("copyBlocked"));
  passed += 3;
});
ok("çağıran reportId geçirir", () => {
  const src = read("src/components/ReportPrintModal.tsx");
  assert.ok(src.includes("reportId: report.id"));
  passed++;
});

console.log(`translation-approval: ${passed} assert geçti`);
