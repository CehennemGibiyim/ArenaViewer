/**
 * g-supplychain: SBOM + sağlama toplamı + SLSA köken kanıtı doğrulaması.
 *
 * `scripts/supplychain.mjs` gerçek bir `dist/` klasörüne karşı çalıştırılır
 * (geçici klasörde, depoya çöp bırakmadan). Ayrıca iş akışlarının beklenen
 * adımları (attestation, `gh attestation verify`, `--strict`) içerdiği
 * kaynak sözleşmesiyle denetlenir.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  auditLockfile,
  buildSignatureManifest,
  buildSums,
  checkProvenance,
  checkSbom,
  checkSbomCoverage,
  generateSigningKey,
  parseSums,
  sha256File,
  signArtifact,
  verifyArtifact,
  verifySignatureManifest,
} from "../scripts/supplychain.mjs";

const script = path.join(__dirname, "..", "scripts", "supplychain.mjs");
const signScript = path.join(__dirname, "..", "scripts", "supplychain-sign.mjs");
const root = path.join(__dirname, "..");

/** Betiği çalıştırır; çıkış kodu + çıktı döner (hata fırlatmaz). */
function run(args: string[], scriptPath = script): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function writeSbom(file: string, over: Record<string, unknown> = {}) {
  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    metadata: { timestamp: "2026-01-15T10:00:00Z", component: { type: "application", name: "atikviewer", version: "0.1.0" } },
    components: [
      { type: "library", name: "next", version: "16.4.2", purl: "pkg:npm/next@16.4.2", licenses: [{ license: { id: "MIT" } }] },
      { type: "library", name: "react", version: "19.2.6", purl: "pkg:npm/react@19.2.6", licenses: [{ license: { id: "MIT" } }] },
    ],
    ...over,
  };
  fs.writeFileSync(file, JSON.stringify(sbom, null, 2));
  return sbom;
}

async function main() {
  // ── 1) Sağlama toplamı yardımcıları ────────────────────────────────────
  assert.equal(sha256File(__filename), sha(fs.readFileSync(__filename, "utf8")), "sha256File dosya özetiyle aynı");
  const sums = parseSums(`${"a".repeat(64)}  bir.zip\n${"B".repeat(64)} *iki.tar.gz\nbozuk satır\n`);
  assert.deepEqual(sums, [
    { digest: "a".repeat(64), file: "bir.zip" },
    { digest: "b".repeat(64), file: "iki.tar.gz" },
  ], "sha256sum biçimi ayrıştırılır (yıldız işareti + büyük harf)");
  console.log("PASS sağlama toplamı yardımcıları");

  // ── 2) SBOM biçim denetimi ─────────────────────────────────────────────
  const good = checkSbom({ bomFormat: "CycloneDX", specVersion: "1.6", metadata: {}, components: [{ name: "x", version: "1", purl: "pkg:npm/x@1", licenses: [{}] }] });
  assert.deepEqual(good.errors, [], "geçerli SBOM hatasız");
  const bad = checkSbom({ bomFormat: "SPDX", specVersion: "2.3", components: [] });
  assert.ok(bad.errors.some((e) => /bomFormat/.test(e)), "bomFormat denetlenir");
  assert.ok(bad.errors.some((e) => /specVersion/.test(e)), "specVersion denetlenir");
  assert.ok(bad.errors.some((e) => /components boş/.test(e)), "boş bileşen listesi hata");
  const noPurl = checkSbom({
    bomFormat: "CycloneDX", specVersion: "1.5", metadata: { timestamp: "x", component: {} },
    components: [{ name: "a", version: "1" }, { name: "b", version: "1", purl: "pkg:npm/b@1" }],
  });
  assert.ok(noPurl.warns.some((w) => /purl/.test(w)), "purl eksikliği uyarı");
  assert.ok(checkSbom(null).errors.length > 0, "boş SBOM hata");
  console.log("PASS SBOM biçim denetimi");

  // ── 3) Köken kanıtı denetimi ───────────────────────────────────────────
  const digests: Record<string, string> = { "paket.tar.gz": sha("paket") };
  const prov = {
    predicateType: "https://slsa.dev/provenance/v1",
    subject: [{ name: "paket.tar.gz", digest: { sha256: digests["paket.tar.gz"] } }],
    predicate: { runDetails: { builder: { id: "https://github.com/actions/runner" } } },
    signatures: [{ sig: "abc" }],
  };
  const okProv = checkProvenance(prov, (n: string) => digests[n] ?? null);
  assert.deepEqual(okProv.errors, [], "geçerli köken kanıtı hatasız");
  assert.deepEqual(okProv.warns.filter((w) => /imza/.test(w)), [], "imza varsa uyarı yok");
  const wrongDigest = checkProvenance(prov, () => "0".repeat(64));
  assert.ok(wrongDigest.errors.some((e) => /özet uyuşmuyor/.test(e)), "özet uyuşmazlığı hata");
  const missingFile = checkProvenance(prov, () => null);
  assert.ok(missingFile.warns.some((w) => /klasörde yok/.test(w)), "eksik dosya uyarı");
  const notSlsa = checkProvenance({ predicateType: "https://example.com/baska", subject: [] }, () => null);
  assert.ok(notSlsa.errors.some((e) => /SLSA v1/.test(e)), "SLSA olmayan kanıt reddedilir");
  assert.ok(notSlsa.errors.some((e) => /subject boş/.test(e)), "boş subject hata");
  const unsigned = checkProvenance({ ...prov, signatures: undefined }, (n: string) => digests[n] ?? null);
  assert.ok(unsigned.warns.some((w) => /imza alanı yok/.test(w)), "imzasız kanıt uyarı verir");
  // in-toto Statement sarmalı da kabul edilir.
  const wrapped = checkProvenance({ statement: { ...prov, signatures: undefined }, envelope: { payloadType: "application/vnd.in-toto+json" } }, (n: string) => digests[n] ?? null);
  assert.deepEqual(wrapped.errors, [], "in-toto sarmalı kabul edilir");
  console.log("PASS SLSA köken kanıtı denetimi");

  // ── 4) Uçtan uca: gerçek klasör ────────────────────────────────────────
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "av-sc-"));
  try {
    fs.writeFileSync(path.join(dir, "ATIKVIEWER-0.1.0-kurulum.zip"), "kurulum");
    fs.writeFileSync(path.join(dir, "ATIKVIEWER-0.1.0-setup.exe"), "setup");

    // manifest: SHA256SUMS üretir
    const man = run(["manifest", "--dir", dir]);
    assert.equal(man.code, 0, "manifest başarılı");
    const sumsText = fs.readFileSync(path.join(dir, "SHA256SUMS"), "utf8");
    assert.equal(sumsText.trim().split("\n").length, 2, "iki dosya özetlendi");
    assert.equal(buildSums(dir), sumsText, "buildSums aynı çıktıyı üretir");

    // SBOM yok, provenance yok → katı olmayan kipte yalnız uyarı
    const loose = run(["verify", "--dir", dir]);
    assert.equal(loose.code, 0, "eksik SBOM/kanıt normal kipte hata değil");
    assert.match(loose.out, /SBOM yok/, "SBOM eksikliği bildirilir");
    const strict = run(["verify", "--dir", dir, "--strict"]);
    assert.equal(strict.code, 1, "--strict eksikleri hataya çevirir");
    console.log("PASS SHA256SUMS üretimi + katı/gevşek kip");

    // Geçerli SBOM + kanıt → tam doğrulama
    writeSbom(path.join(dir, "sbom.json"));
    const provFile = path.join(dir, "provenance.json");
    fs.writeFileSync(provFile, JSON.stringify({
      predicateType: "https://slsa.dev/provenance/v1",
      subject: [{ name: "ATIKVIEWER-0.1.0-kurulum.zip", digest: { sha256: sha256File(path.join(dir, "ATIKVIEWER-0.1.0-kurulum.zip")) } }],
      predicate: { runDetails: { builder: { id: "https://github.com/actions/runner" } } },
      signatures: [{ sig: "x" }],
    }));
    // Sürüm varlıkları imzalanır: --strict imzasız yayını kabul etmez.
    const releaseKey = generateSigningKey();
    fs.writeFileSync(
      path.join(dir, "SIGNATURES.json"),
      JSON.stringify(buildSignatureManifest({ dir, privateKey: releaseKey.privateKey, identity: "test-release", keyKind: "durable" })),
    );
    const full = run(["verify", "--dir", dir, "--strict"]);
    assert.equal(full.code, 0, `tam doğrulama geçer: ${full.out.slice(-400)}`);
    assert.match(full.out, /SHA256SUMS doğrulandı/, "özetler doğrulanır");
    assert.match(full.out, /SBOM geçerli/, "SBOM doğrulanır");
    assert.match(full.out, /köken kanıtı bağlantısı doğrulandı/, "kanıt bağlantısı doğrulanır");
    console.log("PASS uçtan uca doğrulama (özet + SBOM + kanıt)");

    // Oynanmış dosya yakalanır.
    fs.writeFileSync(path.join(dir, "ATIKVIEWER-0.1.0-kurulum.zip"), "kurulum-DEGISTI");
    const tampered = run(["verify", "--dir", dir]);
    assert.equal(tampered.code, 1, "oynanmış dosya yakalanır");
    assert.match(tampered.out, /özet uyuşmuyor: ATIKVIEWER-0.1.0-kurulum.zip/, "hangi dosya olduğu bildirilir");
    console.log("PASS kurcalanmış dosya tespiti");

    // Bozuk SBOM yakalanır.
    fs.writeFileSync(path.join(dir, "sbom.json"), '{"bomFormat":"SPDX","components":[]}');
    const badSbom = run(["verify", "--dir", dir, "--sbom", path.join(dir, "sbom.json")]);
    assert.equal(badSbom.code, 1, "geçersiz SBOM hataya yol açar");
    assert.match(badSbom.out, /bomFormat/, "SBOM hatası açıklanır");

    // SBOM yan sağlama toplamı
    writeSbom(path.join(dir, "sbom.json"));
    fs.writeFileSync(`${path.join(dir, "sbom.json")}.sha256`, `${"f".repeat(64)}  sbom.json\n`);
    const sideBad = run(["verify", "--dir", dir, "--sbom", path.join(dir, "sbom.json")]);
    assert.match(sideBad.out, /SBOM sağlama toplamı uyuşmuyor/, "yan özet uyuşmazlığı bildirilir");
    console.log("PASS bozuk SBOM ve yan özet denetimi");

    // Eksik argüman / bilinmeyen komut
    assert.equal(run(["bilinmeyen"]).code, 2, "bilinmeyen komut 2 döner");
    assert.equal(run(["verify", "--dir", path.join(dir, "yok")]).code, 1, "olmayan klasör hata");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ── 5) Ed25519 imzalama ────────────────────────────────────────────────
  const key = generateSigningKey();
  const sigDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-sig-"));
  try {
    fs.writeFileSync(path.join(sigDir, "paket.zip"), "paket");
    fs.writeFileSync(path.join(sigDir, "sbom.json"), "{}");
    const digest = sha256File(path.join(sigDir, "paket.zip"));
    assert.equal(verifyArtifact(key.publicKey, "paket.zip", digest, signArtifact(key.privateKey, "paket.zip", digest)), true, "imza doğrulanır");
    assert.equal(verifyArtifact(key.publicKey, "paket.zip", "0".repeat(64), signArtifact(key.privateKey, "paket.zip", digest)), false, "farklı özet reddedilir");
    assert.equal(verifyArtifact(key.publicKey, "baska.zip", digest, signArtifact(key.privateKey, "paket.zip", digest)), false, "imza başka dosya adına taşınamaz");
    const other = generateSigningKey();
    assert.equal(verifyArtifact(other.publicKey, "paket.zip", digest, signArtifact(key.privateKey, "paket.zip", digest)), false, "başka anahtarın imzası reddedilir");
    assert.equal(verifyArtifact("bozuk", "paket.zip", digest, "x"), false, "bozuk anahtar fırlatmaz, false döner");

    const manifest = buildSignatureManifest({ dir: sigDir, privateKey: key.privateKey, identity: "test", keyKind: "durable", signedAt: "2026-01-15T10:00:00Z" });
    fs.writeFileSync(path.join(sigDir, "SIGNATURES.json"), JSON.stringify(manifest));
    assert.equal(manifest.format, "atikviewer-supplychain-signatures/v1", "biçim sabiti");
    assert.equal(manifest.artifacts.length, 2, "SHA256SUMS/imza hariç tüm dosyalar imzalanır");
    assert.ok(!manifest.artifacts.some((a: { file: string }) => a.file === "SIGNATURES.json"), "imza kendini imzalamaz");
    const goodSig = verifySignatureManifest({ dir: sigDir, manifest });
    assert.deepEqual(goodSig.errors, [], "sağlam imza hatasız");
    assert.equal(goodSig.verified, 2, "iki imza doğrulandı");
    assert.equal(goodSig.warns.some((w: string) => /geçici/.test(w)), false, "kalıcı anahtarda geçici uyarısı yok");

    // Geçici anahtar → uyarı
    const eph = buildSignatureManifest({ dir: sigDir, privateKey: key.privateKey, keyKind: "ephemeral" });
    assert.ok(verifySignatureManifest({ dir: sigDir, manifest: eph }).warns.some((w: string) => /geçici/.test(w)), "geçici anahtar uyarı verir");

    // Dosya oynanırsa imza düşer
    fs.writeFileSync(path.join(sigDir, "paket.zip"), "paket-DEGISTI");
    const tamperedSig = verifySignatureManifest({ dir: sigDir, manifest });
    assert.ok(tamperedSig.errors.some((e: string) => /imzalanan özet dosyayla uyuşmuyor/.test(e)), "oynanmış dosya yakalanır");
    fs.writeFileSync(path.join(sigDir, "paket.zip"), "paket");

    // Manifestteki özet oynanırsa yakalanır
    const forged = JSON.parse(JSON.stringify(manifest));
    forged.artifacts[0].sha256 = "f".repeat(64);
    assert.ok(verifySignatureManifest({ dir: sigDir, manifest: forged }).errors.length > 0, "manifestteki özet oynanamaz");

    // İmzalanmamış dosya uyarısı
    fs.writeFileSync(path.join(sigDir, "eklendi.zip"), "yeni");
    assert.ok(verifySignatureManifest({ dir: sigDir, manifest }).warns.some((w: string) => /imzalanmamış/.test(w)), "imzalanmamış dosya uyarılır");
    fs.rmSync(path.join(sigDir, "eklendi.zip"));

    // Biçim denetimleri
    assert.ok(verifySignatureManifest({ dir: sigDir, manifest: { format: "x", artifacts: [] } }).errors.length >= 2, "biçim/algoritma/varlık denetlenir");

    // CLI: sign + verify + --strict + geçici kabul
    const ephDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-sigcli-"));
    try {
      fs.writeFileSync(path.join(ephDir, "v.zip"), "v");
      const noKey = execFileSync(process.execPath, [signScript, "sign", "--dir", ephDir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).toString();
      assert.fail(`anahtarsız sign başarısız olmalıydı: ${noKey}`);
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      assert.equal(err.status, 2, "anahtarsız sign 2 ile reddeder");
      assert.match(`${err.stdout ?? ""}${err.stderr ?? ""}`, /SUPPLYCHAIN_SIGNING_KEY/, "anahtar değişkeni söylenir");
    }
    const signed = execFileSync(process.execPath, [signScript, "sign", "--dir", ephDir, "--ephemeral"], { encoding: "utf8" });
    assert.match(signed, /geçici|ephemeral/, "geçici imza açıkça işaretlenir");
    assert.equal(fs.existsSync(path.join(ephDir, "SIGNATURES.json")), true, "SIGNATURES.json yazıldı");
    const ephVerify = execFileSync(process.execPath, [signScript, "verify", "--dir", ephDir], { encoding: "utf8" });
    assert.match(ephVerify, /geçti/, "geçici imza kendi doğrulamasından geçer");
    const strictEph = run(["verify", "--dir", ephDir, "--strict"], signScript);
    assert.equal(strictEph.code, 1, "--strict geçici anahtarı reddeder");
    // Kalıcı anahtarla strict geçer
    const durableEnv = { ...process.env, SUPPLYCHAIN_SIGNING_KEY: key.privateKey };
    const durableSign = execFileSync(process.execPath, [signScript, "sign", "--dir", ephDir, "--out", path.join(ephDir, "SIGNATURES.json")], { encoding: "utf8", env: durableEnv });
    assert.match(durableSign, /durable/, "kalıcı anahtar kullanılır");
    const durableVerify = execFileSync(process.execPath, [signScript, "verify", "--dir", ephDir, "--strict"], { encoding: "utf8" });
    assert.match(durableVerify, /geçti/, "kalıcı imza strict doğrulamadan geçer");
    fs.rmSync(ephDir, { recursive: true, force: true });
    console.log("PASS Ed25519 imzalama (üret/doğrula/oynama/geçici anahtar)");
  } finally {
    fs.rmSync(sigDir, { recursive: true, force: true });
  }

  // ── 6) Kilit dosyası + SBOM kapsam denetimi ────────────────────────────
  {
    const pkg = { dependencies: { next: "16.5.0", react: "^19.2.0" }, devDependencies: { typescript: "^5.9.0" } };
    const goodLock = {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { next: "16.5.0", react: "^19.2.0" }, devDependencies: { typescript: "^5.9.0" } },
        "node_modules/next": { version: "16.5.0", resolved: "https://registry.npmjs.org/next/-/next-16.5.0.tgz", integrity: "sha512-abc" },
        "node_modules/react": { version: "19.2.6", resolved: "https://registry.npmjs.org/react/-/react-19.2.6.tgz", integrity: "sha512-def" },
        "node_modules/typescript": { version: "5.9.3", resolved: "https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz", integrity: "sha512-ghi" },
      },
    };
    assert.deepEqual(auditLockfile({ lock: goodLock, pkg }).errors, [], "temiz kilit dosyası hatasız");
    assert.deepEqual(auditLockfile({ lock: goodLock, pkg }).warns, [], "temiz kilit dosyası uyarısız");

    const httpLock = JSON.parse(JSON.stringify(goodLock));
    httpLock.packages["node_modules/react"].resolved = "http://example.com/react.tgz";
    const httpRes = auditLockfile({ lock: httpLock, pkg });
    assert.ok(httpRes.errors.some((e: string) => /kayıt defteri dışı kaynak/.test(e)), "http/kayıt defteri dışı kaynak hata");

    const gitLock = JSON.parse(JSON.stringify(goodLock));
    gitLock.packages["node_modules/react"].resolved = "git+https://evil.example/x.git";
    assert.ok(auditLockfile({ lock: gitLock, pkg }).errors.some((e: string) => /kayıt defteri dışı/.test(e)), "git bağımlılığı reddedilir");

    const weakLock = JSON.parse(JSON.stringify(goodLock));
    weakLock.packages["node_modules/react"].integrity = "sha1-deadbeef";
    assert.ok(auditLockfile({ lock: weakLock, pkg }).warns.some((w: string) => /zayıf integrity/.test(w)), "sha1 integrity uyarı");

    const missingLock = { lockfileVersion: 3, packages: { "": {}, "node_modules/next": { version: "16.5.0" } } };
    const missingRes = auditLockfile({ lock: missingLock, pkg });
    assert.ok(missingRes.errors.some((e: string) => /lock'ta yok: react/.test(e)), "eksik bağımlılık hata");
    assert.ok(missingRes.warns.some((w: string) => /kaynağı belirsiz/.test(w)), "kaynağı belirsiz paket uyarı");

    const versionLock = JSON.parse(JSON.stringify(goodLock));
    versionLock.packages["node_modules/next"].version = "16.4.0";
    assert.ok(auditLockfile({ lock: versionLock, pkg }).errors.some((e: string) => /sürüm uyuşmuyor: next/.test(e)), "tam sürüm uyuşmazlığı hata");
    const oldLock = JSON.parse(JSON.stringify(goodLock));
    oldLock.lockfileVersion = 2;
    assert.ok(auditLockfile({ lock: oldLock, pkg }).warns.some((w: string) => /lockfileVersion 2/.test(w)), "eski lock sürümü uyarı");

    const missingSbom = { components: [{ name: "next", version: "16.5.0", purl: "pkg:npm/next@16.5.0" }] };
    const cov = checkSbomCoverage({ sbom: missingSbom, pkg, lock: goodLock });
    assert.ok(cov.errors.some((e: string) => /üretim bağımlılığı yok: react/.test(e)), "eksik bağımlılık SBOM'da raporlanır");
    const staleSbom = {
      components: [
        { name: "next", version: "16.5.0", purl: "pkg:npm/next@16.5.0" },
        { name: "react", version: "19.1.0", purl: "pkg:npm/react@19.1.0" },
      ],
    };
    assert.deepEqual(checkSbomCoverage({ sbom: staleSbom, pkg, lock: goodLock }).errors, [], "tüm bağımlılıklar varsa hata yok");
    assert.ok(checkSbomCoverage({ sbom: staleSbom, pkg, lock: goodLock }).warns.some((w: string) => /SBOM sürümü bayat: react/.test(w)), "bayat SBOM sürümü uyarı");
    const full = checkSbomCoverage({
      sbom: { components: [
        { name: "next", version: "16.5.0", purl: "pkg:npm/next@16.5.0" },
        { name: "react", version: "19.2.6", purl: "pkg:npm/react@19.2.6" },
      ] },
      pkg,
      lock: goodLock,
    });
    assert.deepEqual(full.errors, [], "tam SBOM hatasız");
    assert.ok(checkSbomCoverage({ sbom: { components: [] }, pkg, lock: goodLock }).errors.length > 0, "boş SBOM hata");

    // Gerçek depo: kilit dosyası temiz olmalı (CI'da da bu koşar).
    const realLock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    const realPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const real = auditLockfile({ lock: realLock, pkg: realPkg });
    assert.deepEqual(real.errors, [], "depo kilit dosyası kayıt defteri dışı kaynak içermez");
    assert.deepEqual(real.warns, [], "depo kilit dosyası uyarısız");
    const auditCli = run(["audit-deps", "--strict"]);
    assert.equal(auditCli.code, 0, `audit-deps --strict geçer: ${auditCli.out.slice(-200)}`);
    console.log("PASS kilit dosyası + SBOM kapsam denetimi");
  }

  // ── 7) İş akışı sözleşmesi ─────────────────────────────────────────────
  const sbomWf = fs.readFileSync(path.join(root, ".github/workflows/sbom.yml"), "utf8");
  assert.ok(sbomWf.includes("attest-build-provenance"), "SLSA köken kanıtı üretilir");
  assert.ok(sbomWf.includes("id-token: write") && sbomWf.includes("attestations: write"), "attestation izinleri tanımlı");
  assert.ok(sbomWf.includes("gh attestation verify"), "üretilen kanıt doğrulanır");
  assert.ok(sbomWf.includes("supplychain.mjs manifest"), "sağlama toplamları üretilir");
  assert.ok(sbomWf.includes("supplychain.mjs check-purl"), "SBOM biçimi denetlenir");
  assert.ok(sbomWf.includes("--spec-version 1.6"), "CycloneDX 1.6");
  const verifyWf = fs.readFileSync(path.join(root, ".github/workflows/supplychain-verify.yml"), "utf8");
  assert.ok(verifyWf.includes("gh release download") && verifyWf.includes("gh attestation verify"), "yayınlanan sürüm bağımsız doğrulanır");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.ok(pkg.scripts["supplychain:verify"]?.includes("supplychain.mjs verify"), "npm betiği kayıtlı");
  assert.ok(pkg.scripts["supplychain:manifest"]?.includes("manifest"), "manifest betiği kayıtlı");
  assert.ok(pkg.scripts["test:supplychain"]?.includes("supplychain.test"), "test betiği kayıtlı");
  assert.ok(pkg.scripts["supplychain:audit"]?.includes("audit-deps"), "kilit/SBOM denetim betiği kayıtlı");
  assert.ok(pkg.scripts["supplychain:sign"]?.includes("supplychain-sign"), "imzalama betiği kayıtlı");
  assert.ok(sbomWf.includes("supplychain-sign.mjs sign"), "yayın adımında imzalama var");
  assert.ok(sbomWf.includes("SUPPLYCHAIN_SIGNING_KEY"), "imza anahtarı sır olarak okunur");
  assert.ok(verifyWf.includes("supplychain-sign.mjs verify"), "indirilen sürümde imza doğrulanır");
  const buildWf = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  assert.ok(buildWf.includes("supplychain:audit"), "CI kilit dosyası denetimini çalıştırır");
  assert.ok(fs.readFileSync(path.join(root, ".env.example"), "utf8").includes("SUPPLYCHAIN_SIGNING_KEY"), "anahtar ortam değişkeni belgeli");
  console.log("PASS iş akışı sözleşmesi (SLSA + manifest + imza + kilit denetimi)");

  console.log("Tüm g-supplychain (SBOM + SLSA köken) testleri geçti.");
}

main().catch((e) => {
  console.error("FAIL", e instanceof Error ? e.message : e);
  process.exit(1);
});
