#!/usr/bin/env node
/**
 * SBOM & tedarik zinciri yardımcıları (g-supplychain).
 *
 * `npm run supplychain:verify` — bir sürüm klasöründeki (release varlıkları)
 * bileşen listesi, sağlama toplamı, köken kanıtı ve SBOM'u doğrular. CI'da
 * yayın adımından sonra, kurumda ise indirilen sürümü denetlemek için çalışır.
 *
 * Kullanım:
 *   node scripts/supplychain.mjs verify --dir dist [--sbom sbom.json] [--strict]
 *   node scripts/supplychain.mjs manifest --dir dist          # SHA256SUMS üret
 *   node scripts/supplychain.mjs check-purl --sbom sbom.json  # CycloneDX biçim denetimi
 *   node scripts/supplychain.mjs audit-deps [--sbom sbom.json]   # package-lock + SBOM kapsamı + lisans
 *   node scripts/supplychain.mjs licenses --sbom sbom.json [--policy p.json] [--strict]
 *                                                            # lisans politikası kapısı
 *
 * İmzalama: `scripts/supplychain-sign.mjs` (Ed25519) — `SIGNATURES.json` varsa
 * `verify` imzaları da denetler. İmza **anahtar sahibine** güven demektir; bu
 * betik anahtarın kime ait olduğunu bilemez (kurumsal güven kökü ayrı iştir).
 *
 * Doğrulama adımları:
 *   1. `SHA256SUMS` içindeki her satır: dosya var mı, özet eşleşiyor mu?
 *   2. Klasördeki her dağıtım dosyası `SHA256SUMS`'ta listelenmiş mi? (eksik özet = uyarı)
 *   3. `sbom.json` geçerli CycloneDX mi (specVersion, components, purl alanları)?
 *   4. `provenance.json` varsa: SLSA biçimi, `subject[].digest.sha256` gerçek
 *      dosyayla uyuşuyor mu, imza alanı dolu mu?
 *
 * `--strict` ile uyarılar da hata sayılır (CI için).
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";


const warn = (m) => console.log(`  ⚠ ${m}`);
const bad = (m) => console.log(`  ✘ ${m}`);
const ok = (m) => console.log(`  ✔ ${m}`);

/** Bir dosyanın SHA-256 özeti (büyük dosyalar akışla okunur). */
/**
 * @param {string} file
 * @returns {string}
 */
export function sha256File(file) {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.allocUnsafe(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/** `sha256sum` biçimindeki satırları ayrıştırır: "<özet>  <dosya>". */
/**
 * @param {string} text
 * @returns {{ digest: string, file: string }[]}
 */
export function parseSums(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) out.push({ digest: m[1].toLowerCase(), file: m[2].trim() });
  }
  return out;
}

/** Klasördeki dosyalar için SHA256SUMS metni üretir (alt klasörler atlanır). */
/**
 * @param {string} dir
 * @param {string[]} [files]
 * @returns {string}
 */
export function buildSums(dir, files) {
  const list = files ?? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  return (
    list
      .filter((f) => f !== "SHA256SUMS")
      .sort()
      .map((f) => `${sha256File(path.join(dir, f))}  ${f}`)
      .join("\n") + "\n"
  );
}

/**
 * CycloneDX SBOM'u temel alanlar açısından doğrular.
 * @param {unknown} sbom
 * @returns {{ errors: string[], warns: string[] }}
 */
export function checkSbom(sbom) {
  const errors = [];
  const warns = [];
  if (!sbom || typeof sbom !== "object") return { errors: ["SBOM okunamadı"], warns };
  if (sbom.bomFormat !== "CycloneDX") errors.push("bomFormat CycloneDX değil");
  const ver = String(sbom.specVersion ?? "");
  if (!/^1\.[4-9]$/.test(ver)) errors.push(`specVersion desteklenmiyor: ${ver || "(yok)"}`);
  const comps = Array.isArray(sbom.components) ? sbom.components : [];
  if (comps.length === 0) errors.push("components boş");
  const noPurl = comps.filter((c) => !(c && typeof c.purl === "string" && c.purl.startsWith("pkg:")));
  if (noPurl.length) warns.push(`${noPurl.length} bileşende purl yok`);
  const noVersion = comps.filter((c) => !(c && typeof c.version === "string" && c.version));
  if (noVersion.length) warns.push(`${noVersion.length} bileşende sürüm yok`);
  if (!sbom.metadata?.timestamp) warns.push("metadata.timestamp yok");
  // Bağımlılık grafiği tutarlılığı: `dependencies` varsa kök bileşen var mı?
  if (Array.isArray(sbom.dependencies) && sbom.dependencies.length && !sbom.metadata?.component) {
    warns.push("metadata.component yok (kök bileşen tanımsız)");
  }
  // Lisans bilgisi: tıbbi yazılımda dağıtım öncesi denetim için önemli.
  const noLicense = comps.filter((c) => !c?.licenses?.length && !c?.license);
  if (noLicense.length) warns.push(`${noLicense.length} bileşende lisans alanı yok`);
  return { errors, warns };
}

/**
 * SLSA köken kanıtı (provenance) doğrulaması.
 *
 * İki biçim kabul edilir:
 *  - `https://slsa.dev/provenance/v1` (GitHub `actions/attest-build-provenance`
 *    çıktısının JSON hâli veya `slsa-verifier` özeti),
 *  - in-toto Statement sarmalı (`predicateType` = slsa.dev/provenance/v1).
 * İmza doğrulaması burada YAPILMAZ (anahtar yönetimi CI'a aittir); yalnız
 * biçim ve **özet bağlantısı** denetlenir — indirilen dosya gerçekten kanıtın
 * konusu mu?
 */
/**
 * @param {unknown} prov
 * @param {(name: string) => string | null} digestOf
 * @returns {{ errors: string[], warns: string[] }}
 */
export function checkProvenance(prov, digestOf) {
  const errors = [];
  const warns = [];
  if (!prov || typeof prov !== "object") return { errors: ["provenance okunamadı"], warns };
  const stmt = prov.predicateType ? prov : prov.statement ?? prov;
  const predType = String(stmt.predicateType ?? prov.predicateType ?? "");
  if (!/slsa\.dev\/provenance\/v1/.test(predType)) errors.push(`predicateType SLSA v1 değil: ${predType || "(yok)"}`);
  if (!Array.isArray(stmt.subject) || stmt.subject.length === 0) errors.push("subject boş");
  const missing = [];
  for (const s of stmt.subject ?? []) {
    const name = s?.name ?? "";
    const want = s?.digest?.sha256;
    if (!name || !want) { errors.push("subject ögesinde name/digest eksik"); continue; }
    const got = digestOf(name);
    if (!got) missing.push(name);
    else if (got !== String(want).toLowerCase()) errors.push(`özet uyuşmuyor: ${name}`);
  }
  if (missing.length) warns.push(`${missing.length} subject dosyası klasörde yok: ${missing.slice(0, 3).join(", ")}`);
  const builder = stmt.predicate?.runDetails?.builder?.id ?? stmt.predicate?.builder?.id ?? "";
  if (!builder) warns.push("builder kimliği yok (köken zinciri izlenemez)");
  if (!stmt.predicate && !prov.predicate) warns.push("predicate yok (build detayları eksik)");
  // İmzalı mı? DSSE zarfı (envelope) veya `signatures` dizisi beklenir.
  const signed = Boolean(prov.envelope ?? prov.signatures?.length ?? stmt.signatures?.length);
  if (!signed) warns.push("imza alanı yok — kanıt yalnız bilgi amaçlı");
  return { errors, warns };
}

// ── Ed25519 imzalama (g-supplychain) ──────────────────────────────────────
/**
 * İmza manifesti biçimi. Her varlık için **dosya adı + sha256** imzalanır;
 * böylece imza, adı değiştirilmiş ya da içeriği oynanmış dosyaya taşınamaz.
 */
export const SIG_FORMAT = "atikviewer-supplychain-signatures/v1";
export const SIG_ALGORITHM = "ed25519";

/**
 * Yeni Ed25519 anahtarı üretir. Özel anahtar **PKCS#8 DER base64** (ortam
 * değişkeninde saklanır), genel anahtar **SPKI DER base64** (doğrulama için
 * yayınlanır). Özel anahtar asla depoya yazılmaz.
 * @returns {{ privateKey: string, publicKey: string }}
 */
export function generateSigningKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

/** İmzalanan kanonik metin (dosya adı + özet bağı). */
/**
 * @param {string} file
 * @param {string} digest
 * @returns {string}
 */
export function signingMessage(file, digest) {
  return `atikviewer-supplychain/v1\n${file}\n${String(digest).toLowerCase()}`;
}

/**
 * Bir varlığın özetini imzalar.
 * @param {string} privateKeyB64 PKCS#8 DER base64
 * @param {string} file
 * @param {string} digest sha256 hex
 * @returns {string} base64 imza
 */
export function signArtifact(privateKeyB64, file, digest) {
  const key = createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
  return edSign(null, Buffer.from(signingMessage(file, digest), "utf8"), key).toString("base64");
}

/**
 * İmzayı doğrular (anahtar geçersizse `false`, fırlatmaz).
 * @param {string} publicKeyB64 SPKI DER base64
 * @param {string} file
 * @param {string} digest
 * @param {string} signatureB64
 * @returns {boolean}
 */
export function verifyArtifact(publicKeyB64, file, digest, signatureB64) {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    return edVerify(null, Buffer.from(signingMessage(file, digest), "utf8"), key, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

/**
 * Klasördeki varlıkları imzalar ve manifest nesnesi döndürür (dosya yazmaz).
 * @param {{ dir: string, files?: string[], privateKey: string, identity?: string, keyKind?: "durable" | "ephemeral", signedAt?: string }} p
 */
export function buildSignatureManifest(p) {
  const { privateKey, dir } = p;
  const publicKey = createPublicKey(createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" }))
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const files = (p.files ?? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name))
    .filter((f) => f !== "SHA256SUMS" && f !== "SIGNATURES.json")
    .sort();
  return {
    format: SIG_FORMAT,
    algorithm: SIG_ALGORITHM,
    keyKind: p.keyKind ?? "durable",
    identity: (p.identity ?? "").slice(0, 120),
    signedAt: p.signedAt ?? new Date().toISOString(),
    publicKey,
    artifacts: files.map((file) => {
      const digest = sha256File(path.join(dir, file));
      return { file, sha256: digest, signature: signArtifact(privateKey, file, digest) };
    }),
  };
}

/**
 * İmza manifestini doğrular.
 *
 * Denetimler: biçim/algoritma, genel anahtarın geçerliliği, her varlığın
 * **klasördeki gerçek özeti** manifestteki özetle aynı mı, imza o özeti
 * doğruluyor mu, imzalanmamış dosya var mı. `keyKind: "ephemeral"` (geçici
 * anahtar) uyarıdır: kriptografik olarak geçerlidir ama **kurumsal güven kökü
 * değildir**.
 * @param {{ dir: string, manifest: any, onDisk?: string[] }} p
 * @returns {{ errors: string[], warns: string[], verified: number }}
 */
export function verifySignatureManifest(p) {
  const errors = [];
  const warns = [];
  let verified = 0;
  const m = p.manifest;
  if (!m || typeof m !== "object") return { errors: ["SIGNATURES.json okunamadı"], warns, verified };
  if (m.format !== SIG_FORMAT) errors.push(`imza biçimi tanınmıyor: ${m.format || "(yok)"}`);
  if (m.algorithm !== SIG_ALGORITHM) errors.push(`imza algoritması desteklenmiyor: ${m.algorithm || "(yok)"}`);
  if (!m.publicKey) errors.push("imza manifestinde genel anahtar yok");
  if (m.keyKind === "ephemeral") warns.push("imza geçici anahtarla atılmış — kurumsal güven kökü değil");
  else if (m.keyKind !== "durable") warns.push(`bilinmeyen anahtar türü: ${m.keyKind || "(yok)"}`);
  const list = Array.isArray(m.artifacts) ? m.artifacts : [];
  if (list.length === 0) errors.push("imzalanmış varlık yok");
  const signed = new Set();
  for (const a of list) {
    const file = String(a?.file ?? "");
    const digest = String(a?.sha256 ?? "").toLowerCase();
    if (!file || !/^[a-f0-9]{64}$/.test(digest)) { errors.push("imza girdisinde dosya/özet eksik"); continue; }
    signed.add(file);
    const full = path.join(p.dir, file);
    if (!fs.existsSync(full)) { errors.push(`imzalanan dosya yok: ${file}`); continue; }
    const got = sha256File(full);
    if (got !== digest) { errors.push(`imzalanan özet dosyayla uyuşmuyor: ${file}`); continue; }
    if (!verifyArtifact(m.publicKey, file, digest, String(a?.signature ?? ""))) {
      errors.push(`imza doğrulanamadı: ${file}`);
      continue;
    }
    verified++;
  }
  const onDisk = p.onDisk ?? fs.readdirSync(p.dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  const unsigned = onDisk.filter((f) => !signed.has(f) && f !== "SHA256SUMS" && f !== "SIGNATURES.json" && !/^sbom/.test(f) && !/^provenance/.test(f));
  if (unsigned.length) warns.push(`imzalanmamış varlık: ${unsigned.slice(0, 5).join(", ")}${unsigned.length > 5 ? "…" : ""}`);
  return { errors, warns, verified };
}

// ── Kilit dosyası + SBOM kapsam denetimi ──────────────────────────────────
const REGISTRY_PREFIX = "https://registry.npmjs.org/";
const EXACT_SPEC = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/;

/**
 * `package-lock.json` denetimi — **bağımlılık değişikliği incelemesinin**
 * yerel/CI tarafı (güvenlik açığı tarayıcısı DEĞİLDİR; o dependency-review'ın
 * işi). Amaç: kayıt defteri dışından gelen, imzası/integrity'si eksik ya da
 * bildirilen sürümle uyuşmayan bağımlılığı yakalamak.
 * @param {{ lock: any, pkg: any }} p
 * @returns {{ errors: string[], warns: string[] }}
 */
export function auditLockfile(p) {
  const errors = [];
  const warns = [];
  const lock = p.lock;
  const pkg = p.pkg ?? {};
  if (!lock || typeof lock !== "object" || !lock.packages) return { errors: ["package-lock.json okunamadı"], warns };
  if (Number(lock.lockfileVersion) < 3) warns.push(`lockfileVersion ${lock.lockfileVersion} — npm 9+ (v3) beklenir`);
  const entries = Object.entries(lock.packages).filter(([k]) => k.startsWith("node_modules/"));
  if (entries.length === 0) errors.push("lock dosyasında bağımlılık yok");
  let nonRegistry = 0;
  let weakIntegrity = 0;
  for (const [name, meta] of entries) {
    const resolved = typeof meta?.resolved === "string" ? meta.resolved : "";
    // İç içe (bir paketin içine gömülü) girdilerde npm `resolved` yazmayabilir;
    // yalnız **kök** bağımlılıkta kaynak belirsizliği uyarıdır (gürültü değil).
    const nested = name.split("node_modules/").length > 2;
    if (resolved) {
      if (!resolved.startsWith(REGISTRY_PREFIX)) {
        nonRegistry++;
        if (nonRegistry <= 5) errors.push(`kayıt defteri dışı kaynak: ${name} → ${resolved.slice(0, 80)}`);
      }
    } else if (!meta?.link && !nested) {
      warns.push(`kaynağı belirsiz paket: ${name}`);
    }
    if (meta?.integrity && !String(meta.integrity).startsWith("sha512-")) {
      weakIntegrity++;
      if (weakIntegrity <= 5) warns.push(`zayıf integrity (sha512 değil): ${name}`);
    }
  }
  const direct = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const rootDeps = lock.packages[""] ?? {};
  for (const [name, spec] of Object.entries(direct)) {
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry) { errors.push(`bildirilen bağımlılık lock'ta yok: ${name}`); continue; }
    if (!(name in (rootDeps.dependencies ?? {})) && !(name in (rootDeps.devDependencies ?? {}))) {
      warns.push(`kök paket bağımlılığı listelemiyor: ${name}`);
    }
    const locked = String(entry.version ?? "");
    if (!locked) { errors.push(`sürümü belirsiz: ${name}`); continue; }
    if (EXACT_SPEC.test(String(spec)) && String(spec) !== locked) {
      errors.push(`sürüm uyuşmuyor: ${name} (bildirilen ${spec}, lock ${locked})`);
    }
  }
  return { errors, warns };
}

/**
 * SBOM'un **bildirilen üretim bağımlılıklarını** kapsadığını denetler.
 * Eksik bileşen = SBOM eksik; sürüm uyuşmazlığı = SBOM bayat.
 * @param {{ sbom: any, pkg: any, lock?: any }} p
 * @returns {{ errors: string[], warns: string[] }}
 */
export function checkSbomCoverage(p) {
  const errors = [];
  const warns = [];
  const comps = Array.isArray(p.sbom?.components) ? p.sbom.components : [];
  if (comps.length === 0) return { errors: ["SBOM bileşen listesi boş"], warns };
  const byName = new Map();
  for (const c of comps) {
    const purl = String(c?.purl ?? "");
    const m = /^pkg:npm\/((?:@[^/]+\/)?[^@]+)@(.+)$/.exec(purl);
    if (m) byName.set(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    else if (c?.name) byName.set(String(c.name), String(c.version ?? ""));
  }
  const lock = p.lock?.packages ?? {};
  for (const name of Object.keys(p.pkg?.dependencies ?? {})) {
    const ver = byName.get(name);
    if (ver === undefined) { errors.push(`SBOM'da üretim bağımlılığı yok: ${name}`); continue; }
    const lockedVersion = lock[`node_modules/${name}`]?.version;
    if (lockedVersion && ver && ver !== String(lockedVersion)) {
      warns.push(`SBOM sürümü bayat: ${name} (SBOM ${ver}, lock ${lockedVersion})`);
    }
  }
  const dupes = comps.length - new Set(comps.map((c) => String(c?.purl ?? c?.name ?? ""))).size;
  if (dupes > 0) warns.push(`${dupes} yinelenen bileşen purl'u`);
  return { errors, warns };
}

// ── Lisans politikası (g-supplychain) ────────────────────────────────────
/**
 * Dağıtım öncesi lisans politikası.
 *
 * SBOM bileşenlerinin `licenses` alanı SPDX kimliği olarak okunur ve üç
 * kovaya ayrılır:
 *  - **allow**: atıf/notice yeterli, tıbbi cihazla birlikte dağıtılabilir.
 *  - **review**: zayıf copyleft / veri lisansı — dağıtım mümkün ama hukuk
 *    onayı ister, bu yüzden yalnız **uyarı** üretir ( `--strict` ile hataya
 *    yükseltilir).
 *  - **deny**: güçlü copyleft / kaynak-kullanılabilir / belirsiz lisanslar.
 *
 * Lisansı **hiç olmayan**, `NOASSERTION`/`NONE` diyen ya da politikada
 * tanınmayan bileşen **hatadır**: sessizce geçen bilinmeyen lisans, denetim
 * izini kaybettirir. Bu katman hukuki onay değildir — SPDX kimliği SBOM'un
 * beyanına dayanır, lisans metni doğrulanmaz.
 */
export const LICENSE_POLICY_FORMAT = "atikviewer-license-policy/v1";

export const DEFAULT_LICENSE_POLICY = Object.freeze({
  format: LICENSE_POLICY_FORMAT,
  allow: Object.freeze([
    "0BSD",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BlueOak-1.0.0",
    "CC0-1.0",
    "CC-BY-4.0",
    "ISC",
    "MIT",
    "MIT-0",
    "Python-2.0",
    "Unlicense",
    "WTFPL",
    "Zlib",
  ]),
  review: Object.freeze([
    "Artistic-2.0",
    "CC-BY-3.0",
    "CDDL-1.0",
    "CDDL-1.1",
    "EPL-2.0",
    "LGPL-2.1-only",
    "LGPL-2.1-or-later",
    "LGPL-3.0-only",
    "LGPL-3.0-or-later",
    "MPL-2.0",
    "OFL-1.1",
  ]),
  deny: Object.freeze([
    "AGPL-1.0-only",
    "AGPL-1.0-or-later",
    "AGPL-3.0-only",
    "AGPL-3.0-or-later",
    "BUSL-1.1",
    "Commons-Clause",
    "Elastic-2.0",
    "GPL-2.0-only",
    "GPL-2.0-or-later",
    "GPL-3.0-only",
    "GPL-3.0-or-later",
    "SSPL-1.0",
    "UNLICENSED",
  ]),
});

/** npm'in serbest metin lisans adları → SPDX kimliği. */
const LICENSE_ALIASES = {
  "apache 2.0": "Apache-2.0",
  "apache license 2.0": "Apache-2.0",
  "apache license, version 2.0": "Apache-2.0",
  "the apache software license, version 2.0": "Apache-2.0",
  "mit license": "MIT",
  "the mit license": "MIT",
  "the mit license (mit)": "MIT",
  "(the mit license)": "MIT",
  "isc license": "ISC",
  "the isc license": "ISC",
  "bsd": "BSD-3-Clause",
  "bsd license": "BSD-3-Clause",
  "bsd-3-clause license": "BSD-3-Clause",
  "bsd-2-clause license": "BSD-2-Clause",
  "cc0": "CC0-1.0",
  "public domain": "Unlicense",
  "gpl-2.0": "GPL-2.0-only",
  "gpl-3.0": "GPL-3.0-only",
  "lgpl-2.1": "LGPL-2.1-only",
  "lgpl-3.0": "LGPL-3.0-only",
  "agpl-3.0": "AGPL-3.0-only",
};

const LICENSE_MISSING_TOKENS = new Set(["", "noassertion", "none", "unknown"]);

/** Politika listelerini büyük/küçük harf duyarsız aramaya hazırlar. */
function policyLookups(policy) {
  const mk = (list) => new Map((list ?? []).map((id) => [String(id).trim().toLowerCase(), String(id).trim()]));
  return { allow: mk(policy.allow), review: mk(policy.review), deny: mk(policy.deny) };
}

/**
 * Politikayı varsayılanlarla birleştirir: verilen anahtar varsa **o liste
 * kullanılır** (birleşim değil) — böylece depo politikayı sıkılaştırabilir.
 * @param {unknown} p
 * @returns {{ format: string, allow: string[], review: string[], deny: string[] }}
 */
export function normalizeLicensePolicy(p) {
  const base = DEFAULT_LICENSE_POLICY;
  const src = p && typeof p === "object" ? p : {};
  const arr = (v, def) => (Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : [...def]);
  return {
    format: typeof src.format === "string" ? src.format : base.format,
    allow: arr(src.allow, base.allow),
    review: arr(src.review, base.review),
    deny: arr(src.deny, base.deny),
  };
}

/**
 * Bir CycloneDX bileşenindeki lisans ifadelerini döndürür (SPDX kimliği ya da
 * ifade; `licenses[].expression`, `licenses[].license.{id,name}`, düz
 * `license` alanı desteklenir).
 * @param {any} component
 * @returns {string[]}
 */
export function licenseIdsOf(component) {
  const out = [];
  const add = (v) => {
    const s = String(v ?? "").trim();
    if (s && !out.includes(s)) out.push(s);
  };
  const lic = component?.licenses;
  if (Array.isArray(lic)) {
    for (const e of lic) {
      if (typeof e === "string") add(e);
      else if (e && typeof e === "object") {
        if (e.expression) add(e.expression);
        else if (e.license?.id) add(e.license.id);
        else if (e.license?.name) add(e.license.name);
      }
    }
  } else if (typeof lic === "string") add(lic);
  const flat = component?.license;
  if (typeof flat === "string") add(flat);
  else if (flat && typeof flat === "object") add(flat.id ?? flat.name);
  return out;
}

/** Tek bir SPDX terimini sınıflandırır: allow | review | deny | unknown | missing. */
function licenseTermVerdict(term, look) {
  const raw = String(term ?? "").trim();
  if (!raw) return "missing";
  const lower = raw.toLowerCase();
  if (LICENSE_MISSING_TOKENS.has(lower)) return lower === "" ? "missing" : "deny";
  if (lower.startsWith("see license in") || lower.startsWith("proprietary")) return "deny";
  // `A WITH <istisna>`: istisna lisansı değiştirmez, taban lisansı değerlendirilir.
  const base = raw.split(/\s+WITH\s+/i)[0].trim();
  const canon = LICENSE_ALIASES[base.toLowerCase()] ?? base;
  const key = canon.toLowerCase();
  if (look.deny.has(key)) return "deny";
  if (look.allow.has(key)) return "allow";
  if (look.review.has(key)) return "review";
  return "unknown";
}

const LICENSE_SEVERITY = { allow: 0, review: 1, unknown: 2, missing: 3, deny: 4 };

/**
 * SPDX ifadesini değerlendirir. `OR` alternatiftir (biri yeterli), `AND`
 * birlikte geçerlidir (hepsi izinli olmalı). Sonuç en iyiden en kötüye
 * sıralanır: allow > review > unknown > missing > deny.
 * @param {string} expression
 * @param {ReturnType<typeof normalizeLicensePolicy>} [policy]
 * @returns {"allow"|"review"|"unknown"|"missing"|"deny"}
 */
export function evaluateLicenseExpression(expression, policy) {
  const pol = normalizeLicensePolicy(policy ?? DEFAULT_LICENSE_POLICY);
  const look = policyLookups(pol);
  const clean = String(expression ?? "").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "missing";
  const alternatives = clean.split(/\s+OR\s+/i).map((alt) => alt.trim()).filter(Boolean);
  if (!alternatives.length) return "missing";
  const verdicts = alternatives.map((alt) => {
    const terms = alt.split(/\s+AND\s+/i).map((t) => t.trim()).filter(Boolean);
    if (!terms.length) return "missing";
    const vs = terms.map((t) => licenseTermVerdict(t, look));
    return vs.reduce((a, b) => (LICENSE_SEVERITY[b] > LICENSE_SEVERITY[a] ? b : a), "allow");
  });
  // Alternatifler: en hafif sonuç kazanır (o seçenek bize hak tanır).
  return verdicts.reduce((a, b) => (LICENSE_SEVERITY[b] < LICENSE_SEVERITY[a] ? b : a), "deny");
}

/**
 * SBOM'un **tamamı** için lisans politikasını uygular.
 *
 * - lisanssız / `NOASSERTION` / `NONE` → hata
 * - `deny` listesindeki lisans → hata
 * - politikada tanınmayan lisans → hata (elle karar verilip politikaya eklenmeli)
 * - `review` listesindeki lisans → uyarı; `strict` ile hata
 * @param {any} sbom
 * @param {{ policy?: any, strict?: boolean }} [opts]
 * @returns {{ errors: string[], warns: string[], counts: Record<string, number>, components: { name: string, version: string, licenses: string[], verdict: string }[] }}
 */
export function checkLicensePolicy(sbom, opts = {}) {
  const policy = normalizeLicensePolicy(opts.policy ?? DEFAULT_LICENSE_POLICY);
  const strict = Boolean(opts.strict);
  const errors = [];
  const warns = [];
  const components = [];
  const counts = { total: 0, allow: 0, review: 0, unknown: 0, missing: 0, deny: 0 };
  const comps = Array.isArray(sbom?.components) ? sbom.components : [];
  if (!comps.length) {
    return { errors: ["SBOM bileşen listesi boş — lisans politikası denetlenemez"], warns, counts, components };
  }
  for (const c of comps) {
    const name = String(c?.name ?? "?");
    const version = String(c?.version ?? "?");
    const label = `${name}@${version}`;
    const ids = licenseIdsOf(c);
    let verdict;
    if (!ids.length) verdict = "missing";
    else {
      const vs = ids.map((id) => evaluateLicenseExpression(id, policy));
      verdict = vs.reduce((a, b) => (LICENSE_SEVERITY[b] > LICENSE_SEVERITY[a] ? b : a), "allow");
    }
    counts.total++;
    counts[verdict] = (counts[verdict] ?? 0) + 1;
    const show = ids.length ? ids.join(" + ") : "(yok)";
    if (verdict === "missing") errors.push(`lisans bilgisi yok: ${label}`);
    else if (verdict === "deny") errors.push(`politika dışı lisans: ${label} → ${show}`);
    else if (verdict === "unknown") errors.push(`tanınmayan lisans (politikaya ekleyin): ${label} → ${show}`);
    else if (verdict === "review") {
      const msg = `lisans gözden geçirilmeli (zayıf copyleft/veri lisansı): ${label} → ${show}`;
      if (strict) errors.push(msg);
      else warns.push(msg);
    }
    components.push({ name, version, licenses: ids, verdict });
  }
  return { errors, warns, counts, components };
}

function readJson(file) {

  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function main(argv) {
  const [cmd = "verify", ...rest] = argv;
  const arg = (name, def = "") => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] ?? def : def;
  };
  const flag = (name) => rest.includes(`--${name}`);
  const dir = path.resolve(arg("dir", "dist"));
  const strict = flag("strict");
  let errors = 0;
  let warnings = 0;
  const fail = (m) => { bad(m); errors++; };
  const soft = (m) => { warn(m); warnings++; };

  if (cmd === "manifest") {
    if (!fs.existsSync(dir)) { console.error(`Klasör yok: ${dir}`); process.exit(1); }
    const text = buildSums(dir);
    fs.writeFileSync(path.join(dir, "SHA256SUMS"), text);
    console.log(`SHA256SUMS yazıldı (${text.trim().split("\n").length} dosya): ${path.join(dir, "SHA256SUMS")}`);
    return;
  }

  if (cmd === "audit-deps") {
    const lockFile = arg("lock", path.join(process.cwd(), "package-lock.json"));
    const pkgFile = arg("package", path.join(process.cwd(), "package.json"));
    const lock = readJson(lockFile);
    const pkg = readJson(pkgFile);
    if (!lock) fail(`lock dosyası okunamadı: ${lockFile}`);
    if (!pkg) fail(`package.json okunamadı: ${pkgFile}`);
    if (lock && pkg) {
      const r = auditLockfile({ lock, pkg });
      r.errors.forEach(fail);
      r.warns.forEach(soft);
      const n = Object.keys(lock.packages ?? {}).filter((k) => k.startsWith("node_modules/")).length;
      if (!r.errors.length) ok(`kilit dosyası tutarlı (${n} paket, ${Object.keys(pkg.dependencies ?? {}).length} üretim bağımlılığı)`);
      const sbomPath = arg("sbom", "");
      if (sbomPath) {
        const sbom = readJson(sbomPath);
        if (!sbom) fail(`SBOM okunamadı: ${sbomPath}`);
        else {
          const cov = checkSbomCoverage({ sbom, pkg, lock });
          cov.errors.forEach(fail);
          cov.warns.forEach(soft);
          if (!cov.errors.length) ok(`SBOM üretim bağımlılıklarını kapsıyor (${sbom.components?.length ?? 0} bileşen)`);
          const lic = checkLicensePolicy(sbom, { policy: readJson(arg("policy", "")) ?? undefined });
          lic.errors.forEach(fail);
          lic.warns.forEach(soft);
          if (!lic.errors.length) ok(`lisans politikası geçti (${lic.counts.allow}/${lic.counts.total} izinli)`);
        }
      } else {
        console.log("  • SBOM verilmedi (--sbom) — kapsam denetimi bu çağrıda atlandı");
      }
    }
    finish();
    return;
  }

  if (cmd === "licenses") {
    const sbomFile = arg("sbom", path.join(dir, "sbom.json"));
    const policyFile = arg("policy", "");
    const sbom = readJson(sbomFile);
    if (!sbom) fail(`SBOM okunamadı: ${sbomFile}`);
    let policy;
    if (policyFile) {
      policy = readJson(policyFile);
      if (!policy) fail(`lisans politikası okunamadı: ${policyFile}`);
    }
    if (sbom) {
      const r = checkLicensePolicy(sbom, { policy, strict });
      if (flag("json")) {
        // Makine okunur kip: stdout'ta YALNIZ JSON (bileşen satırları karışmaz).
        console.log(
          JSON.stringify(
            { counts: r.counts, errors: r.errors, warns: r.warns, review: r.components.filter((c) => c.verdict !== "allow") },
            null,
            2,
          ),
        );
        process.exit(errors || r.errors.length || (strict && (warnings || r.warns.length)) ? 1 : 0);
      }
      r.errors.forEach(fail);
      r.warns.forEach(soft);
      ok(
        `${r.counts.total} bileşen: ${r.counts.allow} izinli, ${r.counts.review} gözden geçir, ` +
          `${r.counts.unknown} tanınmayan, ${r.counts.missing} lisanssız, ${r.counts.deny} politika dışı`,
      );
    }
    finish();
    return;
  }

  if (cmd === "check-purl" || cmd === "sbom") {
    const sbomFile = arg("sbom", path.join(dir, "sbom.json"));
    const sbom = readJson(sbomFile);
    if (!sbom) { fail(`SBOM okunamadı: ${sbomFile}`); }
    else {
      const r = checkSbom(sbom);
      r.errors.forEach(fail);
      r.warns.forEach(soft);
      if (!r.errors.length) ok(`SBOM geçerli (${sbom.components?.length ?? 0} bileşen, spec ${sbom.specVersion})`);
    }
    finish();
    return;
  }

  if (cmd !== "verify") {
    console.error(`Bilinmeyen komut: ${cmd} (verify | manifest | check-purl | audit-deps | licenses)`);
    process.exit(2);
  }

  // 1) SHA256SUMS
  if (!fs.existsSync(dir)) { console.error(`Klasör yok: ${dir}`); process.exit(1); }
  const sumsFile = path.join(dir, "SHA256SUMS");
  const listed = new Map();
  if (!fs.existsSync(sumsFile)) {
    strict ? fail("SHA256SUMS yok") : soft("SHA256SUMS yok — sağlama toplamı doğrulanamadı");
  } else {
    const entries = parseSums(fs.readFileSync(sumsFile, "utf8"));
    if (!entries.length) fail("SHA256SUMS boş/biçimsiz");
    for (const e of entries) {
      const f = path.join(dir, e.file);
      listed.set(e.file, e.digest);
      if (!fs.existsSync(f)) { fail(`listelenen dosya yok: ${e.file}`); continue; }
      const got = sha256File(f);
      if (got !== e.digest) fail(`özet uyuşmuyor: ${e.file}`);
    }
    if (!errors) ok(`SHA256SUMS doğrulandı (${entries.length} dosya)`);
    // Listede olmayan dağıtım dosyaları
    const extra = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name)
      .filter((n) => !listed.has(n) && n !== "SHA256SUMS" && n !== "SIGNATURES.json" && !/^sbom/.test(n) && !/^provenance/.test(n));
    if (extra.length) soft(`özet listesinde olmayan dosyalar: ${extra.slice(0, 5).join(", ")}${extra.length > 5 ? "…" : ""}`);
  }

  const digestOf = (name) => {
    if (listed.has(name)) return listed.get(name);
    const f = path.join(dir, path.basename(name));
    return fs.existsSync(f) ? sha256File(f) : null;
  };

  // 2) SBOM
  const sbomFile = arg("sbom", path.join(dir, "sbom.json"));
  const sbom = readJson(sbomFile);
  if (!sbom) strict ? fail(`SBOM yok: ${sbomFile}`) : soft(`SBOM yok: ${sbomFile}`);
  else {
    const r = checkSbom(sbom);
    r.errors.forEach(fail);
    r.warns.forEach(soft);
    if (!r.errors.length) ok(`SBOM geçerli (${sbom.components?.length ?? 0} bileşen, spec ${sbom.specVersion})`);
    // SBOM'un kendisi değiştirilmedi mi? Varsa `sbom.json.sha256` yan dosyası denetlenir.
    const sumSide = `${sbomFile}.sha256`;
    if (fs.existsSync(sumSide)) {
      const want = fs.readFileSync(sumSide, "utf8").trim().split(/\s+/)[0].toLowerCase();
      want === sha256File(sbomFile) ? ok("SBOM sağlama toplamı eşleşiyor") : fail("SBOM sağlama toplamı uyuşmuyor");
    }
  }

  // 3) İmzalar (varsa): dosya adı + özet bağlı Ed25519 imzaları.
  const sigFile = arg("signatures", path.join(dir, "SIGNATURES.json"));
  if (fs.existsSync(sigFile)) {
    const manifest = readJson(sigFile);
    const r = verifySignatureManifest({ dir, manifest, onDisk: fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name) });
    r.errors.forEach(fail);
    r.warns.forEach(soft);
    if (!r.errors.length) ok(`imzalar doğrulandı (${r.verified} varlık, ${manifest?.keyKind ?? "?"} anahtar)`);
  } else {
    soft("SIGNATURES.json yok — varlıklar imzasız (yalnız sağlama toplamı ile korunur)");
  }

  // 4) Köken kanıtı
  const provFile = arg("provenance", path.join(dir, "provenance.json"));
  const prov = readJson(provFile);
  if (!prov) strict ? fail(`provenance yok: ${provFile}`) : soft(`provenance yok: ${provFile}`);
  else {
    const r = checkProvenance(prov, digestOf);
    r.errors.forEach(fail);
    r.warns.forEach(soft);
    if (!r.errors.length) ok(`köken kanıtı bağlantısı doğrulandı (${prov.subject?.length ?? prov.statement?.subject?.length ?? 0} konu)`);
  }

  finish();

  function finish() {
    if (warnings) console.log(`\n${warnings} uyarı${strict ? " (--strict: hata sayıldı)" : ""}`);
    if (errors || (strict && warnings)) {
      console.error(`\nTedarik zinciri doğrulaması BAŞARISIZ (${errors} hata, ${warnings} uyarı)`);
      process.exit(1);
    }
    console.log("\nTedarik zinciri doğrulaması geçti.");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
