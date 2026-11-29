/**
 * Ek rapor (addendum) politikası — saf fonksiyonlar (r-version kademesi).
 *
 * Kural: onaylanmış rapor **değiştirilmez**. Düzeltme ayrı bir ek metni olarak
 * yazılır, kendi zamanı ve yazarıyla saklanır ve rapordan ayrı imzalanır.
 * Sunucu düz metin uzunluğuna ek olarak "boş/anlamsız ek" durumunu reddeder:
 * yalnız boşluk, yalnız noktalama ya da rapordaki metnin aynısı bir ek değildir.
 *
 * Bu modül veritabanına/ağa dokunmaz; kararın kendisi test edilebilir kalsın.
 */
import { parseReportSnapshot, type ReportSnapshotLike } from "./reportDiff";

export const ADDENDUM_MIN_CHARS = 3;
export const ADDENDUM_MAX_CHARS = 4000;

export type AddendumReject =
  | "cok-kisa"
  | "cok-uzun"
  | "anlamsiz"
  | "raporla-ayni"
  | "rapor-onayli-degil";

export interface AddendumDecision {
  ok: boolean;
  /** Kırpılmış (baştaki/sondaki boşluk atılmış) metin — kaydedilecek olan. */
  text: string;
  /** Red nedeni (ok ise null). */
  reason: AddendumReject | null;
  /** Kullanıcıya gösterilecek Türkçe gerekçe. */
  message: string;
}

/** Karşılaştırma için metni sadeleştirir: boşlukları tekler, küçük harf, noktalama atılır. */
export function normalizeForCompare(s: string): string {
  return (s || "")
    .normalize("NFKC")
    .toLocaleLowerCase("tr")
    .replace(/[\p{P}\p{S}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Ek metninde en az bir harf/rakam var mı? ("..." ya da "  .  " ek değildir.) */
export function hasMeaningfulContent(s: string): boolean {
  return /[\p{L}\p{N}]/u.test(s || "");
}

/**
 * Raporun yürürlükteki metinlerinin (varsa snapshot'taki, yoksa verilen)
 * karşılaştırma anahtarları. Ek, bunlardan birinin aynısıysa reddedilir:
 * aynı metni "ek" olarak ikinci kez onaylatmak denetim kaydını yanıltır.
 */
export function currentTextKeys(snapshot: ReportSnapshotLike | null, fallbackTexts: string[]): string[] {
  const texts: string[] = [];
  if (snapshot) texts.push(snapshot.technique ?? "", snapshot.findingsText ?? "", snapshot.impression ?? "", snapshot.recommendation ?? "");
  texts.push(...fallbackTexts);
  return texts.map(normalizeForCompare).filter((t) => t.length > 0);
}

/**
 * Ek metnini değerlendirir. `status` raporun o anki durumudur: ek yalnız
 * onaylı rapora yazılır (taslak doğrudan düzenlenir).
 */
export function evaluateAddendum(input: {
  text: unknown;
  status: string;
  /** Rapor metinleri (teknik/bulgular/izlenim/öneri) — yinelenen ek denetimi için. */
  reportTexts?: string[];
  /** Varsa son sürümün anlık görüntüsü; metinler buradan da okunur. */
  snapshotRaw?: string | null;
}): AddendumDecision {
  const raw = typeof input.text === "string" ? input.text : "";
  const text = raw.trim();
  if (input.status !== "onaylandi") {
    return {
      ok: false, text, reason: "rapor-onayli-degil",
      message: "Ek yalnızca onaylanmış rapora eklenir; taslağı doğrudan düzenleyin.",
    };
  }
  if (text.length < ADDENDUM_MIN_CHARS) {
    return { ok: false, text, reason: "cok-kisa", message: `Ek metni en az ${ADDENDUM_MIN_CHARS} karakter olmalı.` };
  }
  if (text.length > ADDENDUM_MAX_CHARS) {
    return { ok: false, text, reason: "cok-uzun", message: `Ek metni en çok ${ADDENDUM_MAX_CHARS} karakter olabilir.` };
  }
  if (!hasMeaningfulContent(text)) {
    return { ok: false, text, reason: "anlamsiz", message: "Ek metni yalnızca boşluk/noktalama içeriyor; anlamlı bir metin girin." };
  }
  const keys = currentTextKeys(parseReportSnapshot(input.snapshotRaw ?? null), input.reportTexts ?? []);
  if (keys.includes(normalizeForCompare(text))) {
    return {
      ok: false, text, reason: "raporla-ayni",
      message: "Ek metni rapordaki bir metinle aynı. Aynı metni ek olarak onaylamak denetim kaydını yanıltır; farkı yazın.",
    };
  }
  return { ok: true, text, reason: null, message: "" };
}

export type AddendumSealState = "imzali" | "imzasiz";

export interface AddendumSealSummary {
  total: number;
  signed: number;
  unsigned: number;
  /** İmza kaydı olmayan eklerin kimlikleri (arayüz/uyarı listesi için). */
  unsignedIds: number[];
  state: AddendumSealState;
  note: string;
}

/**
 * İmza kayıtlarıyla ekleri eşleştirir. İmza kaydı **ek metninin karmasıyla**
 * mühürlenir; burada yalnız "hangi eklerin kaydı var" sorusu yanıtlanır.
 * İmza kaydı olmayan ek sessizce "tamam" sayılmaz — arayüz açıkça uyarır.
 */
export function summarizeAddendumSignatures(
  addenda: { id: number }[],
  signatureAddendumIds: (number | undefined)[],
): AddendumSealSummary {
  const signedSet = new Set<number>(
    signatureAddendumIds.filter((x): x is number => typeof x === "number" && Number.isFinite(x)),
  );
  const unsignedIds = addenda.filter((a) => !signedSet.has(a.id)).map((a) => a.id);
  const total = addenda.length;
  const signed = total - unsignedIds.length;
  const state: AddendumSealState = unsignedIds.length > 0 ? "imzasiz" : "imzali";
  const note =
    total === 0 ? "Ek yok."
    : unsignedIds.length === 0 ? `${total} ek de imza kaydıyla eşleşiyor.`
    : `${total} ekin ${unsignedIds.length} tanesinde imza kaydı yok (${unsignedIds.map((i) => `#${i}`).join(", ")}). Ek metni onaylanmış olsa da imza kaydı ayrıca gerekir.`;
  return { total, signed, unsigned: unsignedIds.length, unsignedIds, state, note };
}
