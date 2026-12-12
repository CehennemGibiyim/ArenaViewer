/**
 * r-dictate — dikte **delili** ve insan gözden geçirme kapısı (saf, testli).
 *
 * Neden bu modül var: rapordaki dikte metni, onayda SHA-256 ile mühürlenir ve
 * sonraki herhangi bir serbest değişiklik denetimde görünmez. Ama **metnin
 * nereden geldiği** (makine tanıması mı, insan yazımı mı) hiçbir yerde
 * kayıtlı değildi. Kliniğe giden bir belgede "bu cümleleri yapay zekâ/ASR
 * üretti, hekim onayladı" iddiası ancak kanıtla savunulabilir.
 *
 * Bu yüzden onay **anında** bir özet üretilir:
 *  - hangi alanlar dikte ile dolduruldu (kaynak: tarayıcı konuşma tanıma),
 *  - insan o metne onay penceresinde **gözden geçirdim** diyerek kefil oldu mu,
 *  - düzeltme sayısı (ASR çıktısına uygulanan sözlük/normalizasyon),
 *  - alan başına SHA-256 (metin değil, **özet** — hasta içeriği taşınmaz).
 *
 * Sınırlar (dürüstçe):
 *  - Bu bir **e-imza değildir**; mühür onayda `contentHash` ile kurulur.
 *  - Delil **istemci beyanıdır**: sunucu "bu metin gerçekten mikrofondan mı
 *    geldi" sorusunu kanıtlayamaz (tarayıcı motoru sunucuda çalışmıyor).
 *    Kanıtlanabilir olan şey **beyan + onay metni + metin özetidir**.
 *  - Tanıma **kalitesi** ölçülmez (WER/CER yok); sözlük yazı düzeltmesidir.
 *  - Gözden geçirme işareti, hekimin **gerçekten okuduğunun** kanıtı değildir;
 *    yalnızca süreci atlamadığını belgelendirir.
 *
 * Yumuşak/katı kural: gözden geçirme **katı değildir** (onayı engellemez) ama
 * işaretsiz onay **delile yazılır** — sonradan "haberdar değildim" denemez.
 */

/** Dikte ile doldurulabilen rapor alanları (onay yüküyle aynı anahtarlar). */
export const DICTATED_FIELDS = ["technique", "findingsText", "impression", "recommendation"] as const;
export type DictatedField = (typeof DICTATED_FIELDS)[number];

export const FIELD_LABELS: Record<DictatedField, string> = {
  technique: "Teknik",
  findingsText: "Kesit bazlı bulgular",
  impression: "Sonuç/İzlenim",
  recommendation: "Öneri",
};

/** Bir alana ait ham dikte kaydı (oturum içi). */
export interface FieldUse {
  chars: number;
  corrections: number;
  at: string;
}

export type DictationLog = Partial<Record<DictatedField, FieldUse>>;

export function isDictatedField(k: string): k is DictatedField {
  return (DICTATED_FIELDS as readonly string[]).includes(k);
}

/**
 * Dikte kullanımını **birer**: her alan için karakter ve düzeltme sayısını
 * toplar, son kullanım zamanını günceller. Oturum deposu (React state) bunu
 * tutar; onayda tek seferlik delile dönüşür.
 */
export function addDictationUse(
  log: DictationLog,
  field: DictatedField,
  chars: number,
  opts: { corrections?: number; now?: Date } = {},
): DictationLog {
  const n = Math.max(0, Math.round(Number(chars) || 0));
  if (n === 0) return log;
  const prev = log[field];
  return {
    ...log,
    [field]: {
      chars: (prev?.chars ?? 0) + n,
      corrections: (prev?.corrections ?? 0) + Math.max(0, Math.round(opts.corrections ?? 0)),
      at: (opts.now ?? new Date()).toISOString(),
    },
  };
}

/** Dikte kullanılan alanlar (sabit sırada, arayüzde tutarlı liste). */
export function dictatedFields(log: DictationLog): DictatedField[] {
  return DICTATED_FIELDS.filter((f) => Boolean(log[f]));
}

export function totalDictatedChars(log: DictationLog): number {
  return DICTATED_FIELDS.reduce((n, f) => n + (log[f]?.chars ?? 0), 0);
}

/**
 * Metin özeti: SHA-256 hex (tarayıcı WebCrypto). Alan içeriği **delile
 * kopyalanmaz** — yalnız özet. Tarayıcıda `crypto.subtle` yoksa boş döner:
 * delil hash'siz yazılır, onay engellenmez (kanıt eksik görünür, uydurulmaz).
 */
export async function textHashHex(text: string): Promise<string> {
  const s = String(text ?? "");
  if (!s) return "";
  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

/* ───────────────────────── delil üretimi ───────────────────────── */

export type ReviewedAnswer = "evet" | "hayir" | "bos";

export interface DictationEvidence {
  /** Delil biçim sürümü (şema değişirse teşhis edilebilsin). */
  v: 1;
  /** Konuşma tanımanın çalıştığı yer: tarayıcı (Web Speech API). */
  engine: "browser-webspeech";
  lang: "tr-TR";
  /** Dikte kullanılan alanlar ve ölçüleri. */
  fields: Array<{ field: DictatedField; label: string; chars: number; corrections: number; at: string; sha256: string }>;
  totalChars: number;
  totalCorrections: number;
  /** Hekim onay penceresinde "dikte metnini okudum" işaretini seçti mi. */
  reviewed: ReviewedAnswer;
  /** Gözden geçirme seçimi yapıldıysa zaman damgası. */
  reviewedAt: string | null;
  /** Dikte hiç kullanılmadıysa delil **üretilmez** (null). */
  at: string;
}

export interface BuildEvidenceInput {
  log: DictationLog;
  /** Alan → metnin hash'i (çağıran taraf hesaplar; SHA-256 hex). */
  hashes: Partial<Record<DictatedField, string>>;
  reviewed: ReviewedAnswer;
  /** Gözden geçirme zamanı (yalnız `evet`/`hayir` için). */
  reviewedAt?: Date | null;
  now?: Date;
}

/**
 * Delili üretir. Hiç dikte kullanılmadıysa `null`: delil alanı boş yere
 * şişmez, raporda "dikte kullanılmadı" demek için alanın **yokluğu** yeterlidir.
 */
export function buildDictationEvidence(input: BuildEvidenceInput): DictationEvidence | null {
  const fields = dictatedFields(input.log);
  if (fields.length === 0) return null;
  const now = input.now ?? new Date();
  const rows = fields.map((f) => {
    const use = input.log[f] as FieldUse;
    const hash = input.hashes[f] ?? "";
    return {
      field: f,
      label: FIELD_LABELS[f],
      chars: use.chars,
      corrections: use.corrections,
      at: use.at,
      // Özet yoksa boş: "hash'i hesaplanamadı" sessizce 0 ile karışmasın.
      sha256: /^[0-9a-f]{64}$/.test(hash) ? hash : "",
    };
  });
  return {
    v: 1,
    engine: "browser-webspeech",
    lang: "tr-TR",
    fields: rows,
    totalChars: rows.reduce((n, r) => n + r.chars, 0),
    totalCorrections: rows.reduce((n, r) => n + r.corrections, 0),
    reviewed: input.reviewed,
    reviewedAt: input.reviewed === "bos" ? null : (input.reviewedAt ?? now).toISOString(),
    at: now.toISOString(),
  };
}

/**
 * Onay kapısı: dikte kullanıldıysa gözden geçirme sorusu **cevaplanmalı**.
 * İşaret konmadan onay yolu ilerlemez (yanlışlıkla geçmeyi önler) ama
 * "hayır" demek onayı **engellemez** — soruyu cevaplamak yeterlidir; karar
 * delile yazılır. Dönüş: engel varsa Türkçe gerekçe, yoksa `null`.
 */
export function reviewGate(log: DictationLog, reviewed: ReviewedAnswer): string | null {
  if (dictatedFields(log).length === 0) return null;
  if (reviewed === "bos") {
    return "Dikte metni kullanıldı: onaydan önce «dikte metnini okudum» sorusunu yanıtlayın.";
  }
  return null;
}

/** Onay penceresinde gösterilecek tek satırlık özet (kanıt değil, bilgi). */
export function evidenceSummary(ev: DictationEvidence | null): string {
  if (!ev) return "";
  const names = ev.fields.map((f) => f.label).join(", ");
  const corr = ev.totalCorrections > 0 ? `, ${ev.totalCorrections} düzeltme` : "";
  const state = ev.reviewed === "evet" ? "okundu" : ev.reviewed === "hayir" ? "okunmadı olarak işaretlendi" : "cevap yok";
  return `${ev.totalChars} karakter dikte (${names}${corr}); gözden geçirme: ${state}.`;
}

/** Delili doğrular (sunucu tarafı, onay yükünü kabul etmeden önce). */
export function sanitizeEvidence(raw: unknown): DictationEvidence | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.engine !== "browser-webspeech") return null;
  if (!Array.isArray(o.fields)) return null;
  const fields: DictationEvidence["fields"] = [];
  for (const f of o.fields) {
    if (!f || typeof f !== "object") continue;
    const r = f as Record<string, unknown>;
    const field = String(r.field ?? "");
    if (!isDictatedField(field)) continue;
    const chars = Number(r.chars);
    if (!Number.isFinite(chars) || chars <= 0) continue;
    const sha = String(r.sha256 ?? "");
    fields.push({
      field,
      label: FIELD_LABELS[field],
      chars: Math.min(Math.round(chars), 200_000),
      corrections: Math.max(0, Math.min(Math.round(Number(r.corrections) || 0), 100_000)),
      at: String(r.at ?? "").slice(0, 40),
      sha256: /^[0-9a-f]{64}$/.test(sha) ? sha : "",
    });
  }
  if (fields.length === 0) return null;
  const reviewed = o.reviewed === "evet" || o.reviewed === "hayir" ? o.reviewed : "bos";
  return {
    v: 1,
    engine: "browser-webspeech",
    lang: "tr-TR",
    fields,
    totalChars: fields.reduce((n, r) => n + r.chars, 0),
    totalCorrections: fields.reduce((n, r) => n + r.corrections, 0),
    reviewed,
    reviewedAt: reviewed === "bos" ? null : String(o.reviewedAt ?? "").slice(0, 40) || null,
    at: String(o.at ?? "").slice(0, 40),
  };
}

/** Denetime yazılacak kısa özet (metin ve hash **yazılmaz**; yalnız sayılar). */
export function evidenceAuditDetails(ev: DictationEvidence | null): Record<string, unknown> {
  if (!ev) return {};
  return {
    dictated: ev.fields.length,
    dictatedChars: ev.totalChars,
    corrections: ev.totalCorrections,
    reviewed: ev.reviewed,
  };
}
