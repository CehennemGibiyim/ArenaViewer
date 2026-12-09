#!/usr/bin/env node
/**
 * SBOM/varlık **imzalama** (g-supplychain) — Ed25519, anahtar dosyası veya
 * ortam değişkeni (`SUPPLYCHAIN_SIGNING_KEY`, PKCS#8 DER base64).
 *
 * Kullanım:
 *   node scripts/supplychain-sign.mjs keygen [--out-key anahtar.b64] [--print-private]
 *   node scripts/supplychain-sign.mjs sign --dir dist [--out dist/SIGNATURES.json]
 *        [--identity "github-actions:org/repo"] [--ephemeral]
 *   node scripts/supplychain-sign.mjs verify --dir dist [--signatures dist/SIGNATURES.json] [--strict]
 *
 * Dürüst sınırlar:
 * - **Anahtarsız (keyless) imza değildir**: sigstore/Fulcio kimlik doğrulaması
 *   yapılmaz. İmza "bu anahtarın sahibi bu varlıkları imzaladı" der; anahtarın
 *   kime ait olduğu kurumsal güven köküyle (HSM/KMS, sır yönetimi) belirlenir.
 * - `--ephemeral` yalnız **sınama** içindir: imza geçerlidir ama anahtar
 *   atıldıktan sonra kaybolur — yayın için kullanılmamalıdır (doğrulayıcı bunu
 *   uyarı olarak söyler).
 * - Özel anahtar depoya/loga yazılmaz; `keygen --print-private` açıkça
 *   istenmedikçe yalnız genel anahtar yazdırılır.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSignatureManifest,
  generateSigningKey,
  verifySignatureManifest,
} from "./supplychain.mjs";

const KEY_ENV = "SUPPLYCHAIN_SIGNING_KEY";

function main(argv) {
  const [cmd = "", ...rest] = argv;
  const arg = (name, def = "") => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] ?? def : def;
  };
  const flag = (name) => rest.includes(`--${name}`);

  if (cmd === "keygen") {
    const key = generateSigningKey();
    const out = arg("out-key", "");
    if (out) {
      fs.writeFileSync(path.resolve(out), key.privateKey + "\n", { mode: 0o600 });
      console.log(`Özel anahtar yazıldı (0600): ${path.resolve(out)}`);
      console.log("Bu dosyayı depoya KOYMAYIN; CI'da sır olarak saklayın.");
    }
    console.log(`Genel anahtar (yayınlanabilir): ${key.publicKey}`);
    if (flag("print-private")) console.log(`ÖZEL ANAHTAR (yalnız güvenli kanalda): ${key.privateKey}`);
    return 0;
  }

  const dir = path.resolve(arg("dir", "dist"));
  if (cmd !== "sign" && cmd !== "verify") {
    console.error(`Bilinmeyen komut: ${cmd || "(yok)"} (keygen | sign | verify)`);
    return 2;
  }
  if (!fs.existsSync(dir)) {
    console.error(`Klasör yok: ${dir}`);
    return 1;
  }

  if (cmd === "sign") {
    const out = path.resolve(arg("out", path.join(dir, "SIGNATURES.json")));
    const identity = (arg("identity", "") || "").slice(0, 120);
    const envKey = (process.env[KEY_ENV] ?? "").trim();
    const ephemeral = flag("ephemeral") || !envKey;
    if (ephemeral && !flag("ephemeral")) {
      console.error(`${KEY_ENV} tanımlı değil. Yayın imzası için anahtar verin ya da açıkça --ephemeral kullanın (yalnız sınama).`);
      return 2;
    }
    const key = envKey || generateSigningKey().privateKey;
    const manifest = buildSignatureManifest({
      dir,
      privateKey: key,
      identity,
      keyKind: ephemeral ? "ephemeral" : "durable",
    });
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
    console.log(`İmzalandı: ${manifest.artifacts.length} varlık → ${out}`);
    console.log(`  anahtar türü: ${manifest.keyKind}${ephemeral ? " (yayın için uygun değil)" : ""}${identity ? ` · kimlik: ${identity}` : ""}`);
    // Kendi imzasını hemen doğrula (yanlış anahtar/biçim sessizce yayınlanmasın).
    const self = verifySignatureManifest({ dir, manifest });
    if (self.errors.length) {
      self.errors.forEach((e) => console.error(`  ✘ ${e}`));
      return 1;
    }
    console.log(`  ✔ kendi doğrulaması geçti (${self.verified} imza)`);
    return 0;
  }

  // verify
  const sigFile = path.resolve(arg("signatures", path.join(dir, "SIGNATURES.json")));
  if (!fs.existsSync(sigFile)) {
    console.error(`İmza manifesti yok: ${sigFile}`);
    return 1;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(sigFile, "utf8"));
  } catch {
    console.error("SIGNATURES.json okunamadı (bozuk JSON)");
    return 1;
  }
  const r = verifySignatureManifest({ dir, manifest });
  r.errors.forEach((e) => console.log(`  ✘ ${e}`));
  r.warns.forEach((w) => console.log(`  ⚠ ${w}`));
  if (r.errors.length || (flag("strict") && r.warns.length)) {
    console.error(`\nİmza doğrulaması BAŞARISIZ (${r.errors.length} hata, ${r.warns.length} uyarı)`);
    return 1;
  }
  console.log(`\nİmza doğrulaması geçti (${r.verified} varlık, ${manifest.keyKind ?? "?"} anahtar).`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
