/**
 * CD manifest imzası (w-export): SHA256SUMS.TXT'nin HMAC-SHA256 imzası.
 *
 * Anahtar doğrudan şifreleme anahtarından kullanılmaz; halka anahtarından
 * etki alanı ayrılmış türev üretilir. İmza dosyası `kid` taşır — anahtar
 * rotasyonunda eski anahtar halkada kaldıkça eski imzalar da doğrulanır.
 * Halka kurulamazsa (KMS/yapılandırma) imza `null` döner; CD paketi imzasız
 * üretilir ve istatistikte `manifestSigned:false` ile görünür (sessiz değil).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { getKeyring } from "./crypto";

const DOMAIN = "atikviewer-cd-manifest-v1";

function derive(key: Buffer): Buffer {
  return createHmac("sha256", key).update(DOMAIN).digest();
}

/** Manifest metnini güncel anahtarla imzalar; anahtar unavailable ise null. */
export function signCdManifest(manifestText: string): string | null {
  let ring;
  try {
    ring = getKeyring();
  } catch {
    return null;
  }
  const entry = ring.keys.get(ring.current);
  if (!entry) return null;
  const mac = createHmac("sha256", derive(entry.key)).update(manifestText, "utf8").digest("hex");
  return [
    "AtikViewer CD manifest imzasi (HMAC-SHA256)",
    `kid: ${entry.kid}`,
    `hmac: ${mac}`,
    "",
  ].join("\n");
}

function parseSig(sigText: string): { kid: string; hmac: string } | null {
  const kid = /^kid:\s*(\S+)\s*$/m.exec(sigText)?.[1] ?? "";
  const hmac = /^hmac:\s*([0-9a-f]{64})\s*$/im.exec(sigText)?.[1] ?? "";
  return kid && hmac ? { kid, hmac } : null;
}

/** İmza geçerli mi? Bilinmeyen kid, bozuk biçim ya da anahtar yoksa false. */
export function verifyCdManifest(manifestText: string, sigText: string): boolean {
  const parsed = parseSig(sigText ?? "");
  if (!parsed) return false;
  let ring;
  try {
    ring = getKeyring();
  } catch {
    return false;
  }
  const entry = ring.keys.get(parsed.kid);
  if (!entry) return false;
  const expected = createHmac("sha256", derive(entry.key)).update(manifestText, "utf8").digest();
  const given = Buffer.from(parsed.hmac, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
