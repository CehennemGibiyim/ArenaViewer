/**
 * w-export CD manifest imzası: HMAC kur/kanıtlama + CD paketleyicisine bağ.
 * Test anahtarları sabittir (kayıt anahtarı değildir).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCdSha256Manifest, CD_FILES } from "../src/lib/dicomCd";
import { installKeyring, keyId, resetKeyring } from "../src/lib/server/crypto";
import { signCdManifest, verifyCdManifest } from "../src/lib/server/cdManifestSig";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const manifest = buildCdSha256Manifest([
  { path: "DICOMDIR", sha256: "a".repeat(64) },
  { path: "INDEX.HTML", sha256: "b".repeat(64) },
]);

const keyOld = Buffer.alloc(32, 7);
const keyNew = Buffer.alloc(32, 9);
try {
  installKeyring([keyOld], { source: "env" });
  const sig = signCdManifest(manifest);
  ok(!!sig, "anahtar varken imza üretilir");
  ok(!!sig && sig.includes(`kid: ${keyId(keyOld)}`), "imzada anahtar kimliği (kid) taşınır");
  ok(!!sig && verifyCdManifest(manifest, sig), "imza doğrulanır");
  ok(!!sig && !verifyCdManifest(`${manifest}\n`, sig), "kurcalanmış manifest doğrulanmaz (boşluk bile)");
  ok(!!sig && !verifyCdManifest(manifest.replace("a".repeat(8), "c".repeat(8)), sig), "değişen özet satırı doğrulanmaz");
  ok(!!sig && !verifyCdManifest(manifest, sig.replace(/hmac: [0-9a-f]+/, "hmac: " + "0".repeat(64))), "yanlış HMAC doğrulanmaz");
  ok(!verifyCdManifest(manifest, "kid: yokboyle\nhmac: " + "0".repeat(64)), "bilinmeyen kid reddedilir");
  ok(!verifyCdManifest(manifest, "anlamlı bir metin"), "bozuk biçim reddedilir");

  // Anahtar rotasyonu: yeni anahtar yazar, eski imza halkada doğrulanmaya devam eder.
  installKeyring([keyOld, keyNew], { source: "env" });
  const sig2 = signCdManifest(manifest);
  ok(!!sig2 && sig2.includes(`kid: ${keyId(keyNew)}`), "rotasyonda güncel anahtar imzalar");
  ok(!!sig && verifyCdManifest(manifest, sig), "eski imza rotasyon sonrası da doğrulanır");
  ok(!!sig2 && verifyCdManifest(manifest, sig2), "yeni imza doğrulanır");
} finally {
  resetKeyring();
}

// ── paketleyici bağı ──
const root = path.resolve(__dirname, "..");
const cdExport = readFileSync(path.join(root, "src/lib/server/cdExport.ts"), "utf8");
ok(cdExport.includes("signCdManifest(manifestText)"), "paketleyici manifesti imzalar");
ok(cdExport.includes("CD_FILES.sha256Sig"), "imza ayrı dosya olarak ZIP'e girer");
ok(cdExport.includes("manifestSigned"), "imza durumu istatistikte görünür");
ok(CD_FILES.sha256Sig === "SHA256SUMS.TXT.sig", "imza dosyası adı sabit");

if (failed) { console.error(`${failed} CD manifest imza testi başarısız`); process.exit(1); }
console.log("Tüm CD manifest imza (w-export) testleri geçti.");
