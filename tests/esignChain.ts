/**
 * Testler için tek kullanımlık sertifika zinciri üretir (kök CA + yaprak).
 *
 * Neden: depoda özel anahtar tutmuyoruz. `tests/fixtures/esign/` altındaki
 * PEM dosyaları kaldırıldı; zincir her koşuda `openssl` ile geçici bir
 * dizinde üretilir. `openssl` yoksa `null` döner ve çağıran test bölümü
 * **ATLANDI** olarak raporlanır — sessizce "geçti" sayılmaz.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TestChain = {
  /** Yaprak sertifika (PEM). */
  leafPem: string;
  /** Yaprak sertifikanın özel anahtarı (PEM, yalnız bu koşu için). */
  leafKeyPem: string;
  /** Kendinden imzalı test kökü (PEM). */
  rootPem: string;
  /**
   * Kendinden imzalı **CA:TRUE** sertifika + anahtarı. Yaprak gibi sunulduğunda
   * profil denetiminin reddetmesi gerekir (`imzalayan-sertifika-ca`).
   */
  caPem: string;
  caKeyPem: string;
  /**
   * Yalnız `serverAuth` EKU'lu yaprak + anahtarı — belge imzalamak için
   * üretilmemiş sertifika (`imzalayan-sertifika-amaci-uygun-değil`).
   */
  yanlisAmacPem: string;
  yanlisAmacKeyPem: string;
};

function opensslAvailable(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Kök CA + "Test NES Signer" yaprak sertifikası üretir.
 * Geçerlilik: dünden başlayarak 20 yıl (testlerin sabit `NOW` değerini kapsar).
 */
export function createTestChain(): TestChain | null {
  if (!opensslAvailable()) return null;
  const dir = mkdtempSync(join(tmpdir(), "av-esign-"));
  try {
    const rootKey = join(dir, "root.key");
    const rootPem = join(dir, "root.pem");
    const leafKey = join(dir, "leaf.key");
    const leafCsr = join(dir, "leaf.csr");
    const leafPem = join(dir, "leaf.pem");
    const ext = join(dir, "leaf.ext");
    const caKey = join(dir, "fakeca.key");
    const caPem = join(dir, "fakeca.pem");
    const amacKey = join(dir, "amac.key");
    const amacCsr = join(dir, "amac.csr");
    const amacPem = join(dir, "amac.pem");
    const amacExt = join(dir, "amac.ext");
    writeFileSync(
      ext,
      ["basicConstraints=CA:FALSE", "keyUsage=digitalSignature,nonRepudiation", "extendedKeyUsage=emailProtection"].join("\n"),
    );
    const run = (args: string[]) => execFileSync("openssl", args, { stdio: "ignore" });
    // Kök CA
    run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", rootKey, "-out", rootPem,
      "-days", "7300", "-sha256", "-subj", "/CN=ArenaViewer Test Root CA/O=ArenaViewer Test/C=TR",
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign"]);
    // Yaprak
    run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", leafKey, "-out", leafCsr,
      "-subj", "/CN=Test NES Signer/O=ArenaViewer Test/C=TR"]);
    run(["x509", "-req", "-in", leafCsr, "-CA", rootPem, "-CAkey", rootKey, "-set_serial", "1001",
      "-days", "7300", "-sha256", "-extfile", ext, "-out", leafPem]);
    // Kendinden imzalı CA:TRUE (saldırgan senaryosu: CA sertifikası yaprak gibi sunulur).
    run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caPem,
      "-days", "7300", "-sha256", "-subj", "/CN=Saldirgan CA/O=ArenaViewer Test/C=TR",
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign"]);
    // Yanlış amaçlı yaprak: yalnız TLS sunucusu kimlik doğrulaması.
    writeFileSync(amacExt, ["basicConstraints=CA:FALSE", "extendedKeyUsage=serverAuth"].join("\n"));
    run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", amacKey, "-out", amacCsr,
      "-subj", "/CN=Yanlis Amac/O=ArenaViewer Test/C=TR"]);
    run(["x509", "-req", "-in", amacCsr, "-CA", caPem, "-CAkey", caKey, "-set_serial", "1002",
      "-days", "7300", "-sha256", "-extfile", amacExt, "-out", amacPem]);
    return {
      leafPem: readFileSync(leafPem, "utf8"),
      leafKeyPem: readFileSync(leafKey, "utf8"),
      rootPem: readFileSync(rootPem, "utf8"),
      caPem: readFileSync(caPem, "utf8"),
      caKeyPem: readFileSync(caKey, "utf8"),
      yanlisAmacPem: readFileSync(amacPem, "utf8"),
      yanlisAmacKeyPem: readFileSync(amacKey, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
