/**
 * Kurumsal DRL (tanısal referans düzeyi) — saf kurallar ve birleştirme.
 *
 * Neden sunucuda: DRL değerleri **kurumun** kalite referansıdır; tarayıcı
 * `localStorage`'ında kişiye özel kalırsa iki radyolog farklı eşiklerle
 * çalışır ve «DRL üstünde» uyarısı kişiye göre değişir. Sunucuda tek kayıt
 * tutulur, değişiklik denetime yazılır; tarayıcıdaki değer yalnız **kişisel
 * geçici** ayar olarak kalır (sunucu değeri her zaman önceliklidir).
 *
 * Dürüstlük sınırı: buradaki hiçbir değer doğrulanmış DRL değildir. Panel
 * değerleri «kurum DRL'si» olarak etiketler ama uygunluk/kalite kanıtı saymaz;
 * kurum kendi DRL çalışmasının sonucunu girer.
 */
import { EFFECTIVE_DOSE_REGIONS, ORNEK_DRL, type DrlEntry, type EffectiveDoseRegion } from "./dose";

/** Ayarlar tablosundaki anahtar (kurum kapsamı yoksa). */
export const DRL_SETTING_KEY = "dose.drl";

/**
 * Onay politikası — kurum kararıdır.
 *
 * - `izin` (varsayılan): DRL kaydedildiği anda geçerlidir; onay yalnız
 *   «ikinci radyolog gördü» izidir. Tek kişilik kurulumda kalite referansı
 *   kilitlenmez.
 * - `zorunlu`: kayıt **onaya gönderilir**, canlı DRL yalnız onayla yazılır.
 *   Bu modda onay için **ikinci bir kişi şarttır** — panel bunu açıkça yazar.
 */
export type DrlApprovalMode = "izin" | "zorunlu";
export const DRL_APPROVAL_MODES: DrlApprovalMode[] = ["izin", "zorunlu"];
export const DRL_APPROVAL_DEFAULT: DrlApprovalMode = "izin";
export const DRL_APPROVAL_LABEL: Record<DrlApprovalMode, string> = {
  izin: "Kayıt hemen geçerli (onay = gözden geçirme izi)",
  zorunlu: "Kayıt onaya gider (canlı DRL onayla yazılır)",
};
/** Ayarlar tablosundaki anahtar (kurum kapsamı `dose.drlApproval.<org>`). */
export const DRL_APPROVAL_KEY = "dose.drlApproval";

export function parseApprovalMode(raw: unknown): DrlApprovalMode | null {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (DRL_APPROVAL_MODES as string[]).includes(v) ? (v as DrlApprovalMode) : null;
}

export function approvalModeSettingKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${DRL_APPROVAL_KEY}.${clean}` : DRL_APPROVAL_KEY;
}

/**
 * Onay **geri alma** politikası — kurum kararıdır.
 *
 * - `izin` (varsayılan): gerekçeli geri alma serbesttir; onay hatasını düzeltmek
 *   yeni bir onay değildir, iz bırakır (kim/ne zaman/neden).
 * - `ayri_kisi`: **onayı veren kişi kendi onayını geri alamaz** — ikinci bir
 *   radyolog/yönetici gerekir. Tek kişilik kurulumda bu mod geri almayı
 *   kilitler; panel bunu açıkça yazar (sessiz kilit yok).
 */
export type DrlRevokeMode = "izin" | "ayri_kisi";
export const DRL_REVOKE_MODES: DrlRevokeMode[] = ["izin", "ayri_kisi"];
export const DRL_REVOKE_DEFAULT: DrlRevokeMode = "izin";
export const DRL_REVOKE_LABEL: Record<DrlRevokeMode, string> = {
  izin: "Geri alma serbest (gerekçeli)",
  ayri_kisi: "Onayı veren geri alamaz (iki kişi kuralı)",
};
/** Ayarlar tablosundaki anahtar (kurum kapsamı `dose.drlRevoke.<org>`). */
export const DRL_REVOKE_KEY = "dose.drlRevoke";

export function parseRevokeMode(raw: unknown): DrlRevokeMode | null {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (DRL_REVOKE_MODES as string[]).includes(v) ? (v as DrlRevokeMode) : null;
}

export function revokeModeSettingKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${DRL_REVOKE_KEY}.${clean}` : DRL_REVOKE_KEY;
}

/** Reddetme gerekçesi: boş gerekçe gözden geçirme kaydı üretmez. */
export const DRL_REJECT_REASON_MIN = 3;
export const DRL_REJECT_REASON_MAX = 300;
export function parseRejectReason(raw: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  const reason = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (reason.length < DRL_REJECT_REASON_MIN) return { ok: false, error: `Gerekçe en az ${DRL_REJECT_REASON_MIN} karakter olmalı` };
  if (reason.length > DRL_REJECT_REASON_MAX) return { ok: false, error: `Gerekçe en çok ${DRL_REJECT_REASON_MAX} karakter olabilir` };
  return { ok: true, reason };
}

/** Kabul edilen üst sınırlar — yazım hatasını (ör. 60000 mGy) yakalar. */
export const DRL_MAX = { ctdiVol: 500, dlp: 20000 } as const;

const REGIONS = new Set<string>(EFFECTIVE_DOSE_REGIONS.map((r) => r.id));
const isRegion = (v: unknown): v is EffectiveDoseRegion => typeof v === "string" && REGIONS.has(v);

/**
 * Kurum (tenant) kapsamlı ayar anahtarı.
 *
 * Kurum kimliği doğrudan anahtara yazılır; bu yüzden kısıtlanır: yalnız küçük
 * harf/rakam/`-`/`_`. Böylece ayar anahtarında boşluk ya da `dose.drl.` öneki
 * taklit eden bir değer oluşamaz (ör. `a.b` → `a_b`).
 */
export function drlSettingKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${DRL_SETTING_KEY}.${clean}` : DRL_SETTING_KEY;
}

export interface DrlSet {
  entries: DrlEntry[];
  updatedAt?: string;
  updatedBy?: string;
}

const num = (v: unknown): number | undefined | null => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(",", ".")) : NaN;
  if (!Number.isFinite(n)) return null; // geçersiz
  return n;
};

export type DrlParse = { ok: true; entries: DrlEntry[] } | { ok: false; error: string };

/**
 * İstemciden gelen DRL gövdesini doğrular.
 *
 * Kurallar:
 *  - `entries` ya da düz dizi kabul edilir; **bilinmeyen bölge reddedilir**
 *    (sessizce yutulursa kullanıcı kaydettiğini sanır).
 *  - Değer pozitif ve üst sınırın altında olmalı; `0`/negatif/`NaN` → hata.
 *  - Aynı bölge iki kez → hata (hangi değerin kazandığı belirsiz kalmasın).
 *  - Hiç değeri olmayan satır atlanır; tümü boşsa hata.
 */
export function parseDrlPayload(raw: unknown): DrlParse {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries)
      ? ((raw as { entries: unknown[] }).entries)
      : null;
  if (!list) return { ok: false, error: "Gövde beklenen biçimde değil: { entries: [...] }" };
  if (list.length > 32) return { ok: false, error: "En çok 32 bölge kaydedilebilir" };

  const out: DrlEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") return { ok: false, error: "Bölge kaydı nesne olmalı" };
    const rec = item as { region?: unknown; ctdiVol?: unknown; dlp?: unknown };
    if (!isRegion(rec.region)) {
      return { ok: false, error: `Bilinmeyen bölge: ${String(rec.region ?? "").slice(0, 24) || "(boş)"}` };
    }
    if (seen.has(rec.region)) return { ok: false, error: `Aynı bölge iki kez gönderildi: ${rec.region}` };
    seen.add(rec.region);

    const ctdiVol = num(rec.ctdiVol);
    const dlp = num(rec.dlp);
    if (ctdiVol === null) return { ok: false, error: `${rec.region}: CTDIvol sayı değil` };
    if (dlp === null) return { ok: false, error: `${rec.region}: DLP sayı değil` };
    if (ctdiVol !== undefined && (ctdiVol <= 0 || ctdiVol > DRL_MAX.ctdiVol)) {
      return { ok: false, error: `${rec.region}: CTDIvol 0–${DRL_MAX.ctdiVol} mGy aralığında olmalı` };
    }
    if (dlp !== undefined && (dlp <= 0 || dlp > DRL_MAX.dlp)) {
      return { ok: false, error: `${rec.region}: DLP 0–${DRL_MAX.dlp} mGy·cm aralığında olmalı` };
    }
    if (ctdiVol === undefined && dlp === undefined) continue;
    out.push({ region: rec.region, ...(ctdiVol === undefined ? {} : { ctdiVol }), ...(dlp === undefined ? {} : { dlp }) });
  }
  if (!out.length) return { ok: false, error: "En az bir bölge için değer gerekli" };
  // Bölge sırası sabit: panel ve denetim aynı diziyi görsün.
  const order = new Map(EFFECTIVE_DOSE_REGIONS.map((r, i) => [r.id, i]));
  out.sort((a, b) => (order.get(a.region) ?? 0) - (order.get(b.region) ?? 0));
  return { ok: true, entries: out };
}

/** Ayarlardan okunan JSON'u çözer; bozuk/eski kayıt **yok sayılmaz**, null döner. */
export function parseDrlSetting(raw: string | undefined | null): DrlSet | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  try {
    const obj = JSON.parse(text) as { entries?: unknown; updatedAt?: unknown; updatedBy?: unknown } | unknown[];
    const parsed = parseDrlPayload(Array.isArray(obj) ? obj : obj);
    if (!parsed.ok) return null;
    const meta = Array.isArray(obj) ? {} : obj;
    return {
      entries: parsed.entries,
      updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : undefined,
      updatedBy: typeof meta.updatedBy === "string" ? meta.updatedBy : undefined,
    };
  } catch {
    return null;
  }
}

export function serializeDrlSet(set: DrlSet): string {
  return JSON.stringify({
    version: 1,
    updatedAt: set.updatedAt ?? new Date().toISOString(),
    updatedBy: set.updatedBy ?? "",
    entries: set.entries.map((e) => ({ region: e.region, ctdiVol: e.ctdiVol, dlp: e.dlp })),
  });
}

export interface DrlValue { ctdiVol?: number; dlp?: number }
export type DrlOrigin = "kurum" | "yerel" | "örnek";
export interface DrlResolved extends DrlValue { region: EffectiveDoseRegion; origin: DrlOrigin }

/**
 * Bölge başına geçerli DRL: **kurum > kişisel (yerel) > örnek**.
 *
 * Öncelik sırası bilinçli: kurum değeri varsa kişisel değer onu **ezmez**
 * (yoksa «DRL üstünde» uyarısı kişiye göre değişirdi). Kaynak etiketi panelde
 * gösterilir; kullanıcı hangi değeri karşılaştırdığını bilir.
 */
export function resolveDrl(
  server: DrlSet | null,
  local: Partial<Record<EffectiveDoseRegion, DrlValue>> | null
): Record<EffectiveDoseRegion, DrlResolved> {
  const out = {} as Record<EffectiveDoseRegion, DrlResolved>;
  const srv = new Map((server?.entries ?? []).map((e) => [e.region, e]));
  const sample = new Map(ORNEK_DRL.map((e) => [e.region, e]));
  for (const r of EFFECTIVE_DOSE_REGIONS) {
    const s = srv.get(r.id);
    if (s && (s.ctdiVol !== undefined || s.dlp !== undefined)) {
      out[r.id] = { region: r.id, ctdiVol: s.ctdiVol, dlp: s.dlp, origin: "kurum" };
      continue;
    }
    const l = local?.[r.id];
    if (l && (l.ctdiVol !== undefined || l.dlp !== undefined)) {
      out[r.id] = { region: r.id, ctdiVol: l.ctdiVol, dlp: l.dlp, origin: "yerel" };
      continue;
    }
    const o = sample.get(r.id);
    out[r.id] = { region: r.id, ctdiVol: o?.ctdiVol, dlp: o?.dlp, origin: "örnek" };
  }
  return out;
}

export const DRL_ORIGIN_LABEL: Record<DrlOrigin, string> = {
  kurum: "Kurum DRL",
  yerel: "Yerel (yalnız bu tarayıcı)",
  "örnek": "Örnek",
};

export interface DrlChange { region: string; field: "ctdiVol" | "dlp"; from?: number; to?: number }

/** Denetim için değişiklik özeti (yalnız sayılar — hasta verisi yok). */
export function drlChanges(prev: DrlSet | null, next: DrlEntry[]): DrlChange[] {
  const before = new Map((prev?.entries ?? []).map((e) => [e.region, e]));
  const after = new Map(next.map((e) => [e.region, e]));
  const out: DrlChange[] = [];
  for (const region of new Set([...before.keys(), ...after.keys()])) {
    for (const field of ["ctdiVol", "dlp"] as const) {
      const from = before.get(region as EffectiveDoseRegion)?.[field];
      const to = after.get(region as EffectiveDoseRegion)?.[field];
      if (from !== to) out.push({ region, field, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) });
    }
  }
  return out;
}

/** Değişiklik türü: değer eklendi / değişti / kaldırıldı. */
export function drlChangeKind(c: DrlChange): "eklendi" | "degisti" | "kaldirildi" {
  if (c.from === undefined && c.to !== undefined) return "eklendi";
  if (c.to === undefined && c.from !== undefined) return "kaldirildi";
  return "degisti";
}

/** Pano için değişiklik sayıları (alan bazında). */
export function drlChangeCounts(changes: DrlChange[]): { eklendi: number; degisti: number; kaldirildi: number } {
  const out = { eklendi: 0, degisti: 0, kaldirildi: 0 };
  for (const c of changes) out[drlChangeKind(c)]++;
  return out;
}

export type DrlReviewStatus = "bekliyor" | "onaylandi" | "reddedildi" | "geri_alindi";
export const DRL_REVIEW_STATUSES: DrlReviewStatus[] = ["bekliyor", "onaylandi", "reddedildi", "geri_alindi"];
export const DRL_REVIEW_LABEL: Record<DrlReviewStatus, string> = {
  bekliyor: "Onay bekliyor",
  onaylandi: "Onaylandı",
  reddedildi: "Reddedildi",
  geri_alindi: "Onay geri alındı",
};

export interface DrlHistoryRow {
  id: number;
  scope: "kurum" | "genel";
  status: DrlReviewStatus;
  /** Kaydeden kullanıcı id'si (0 = bilinmiyor). */
  savedById: number;
  approvedByName?: string;
  approvedAt?: string;
  rejectReason?: string;
  rejectedByName?: string;
  rejectedAt?: string;
  /** Onayı veren kullanıcı id'si (0 = bilinmiyor) — iki kişi kuralı bunu kullanır. */
  approvedById?: number;
  /** Onay geri alma izi: kim, ne zaman, hangi gerekçeyle. */
  revokeReason?: string;
  revokedByName?: string;
  revokedAt?: string;
  entries: DrlEntry[];
  changes: DrlChange[];
  changeCount: number;
  savedByName: string;
  /** ISO 8601. */
  savedAt: string;
}

/**
 * Belirli bir tarihte **geçerli** DRL sürümü.
 *
 * Neden: kalite oranı o gün hangi eşikle hesaplandıysa o değerle okunmalı;
 * bugünkü DRL ile geçmişi yorumlamak «eşiği düşürünce eski aşımlar buharlaştı»
 * yanılgısı üretir. Kayıt yoksa `null` (uydurma sürüm yok).
 */
export function drlVersionAt(history: DrlHistoryRow[], at: string | Date): { entries: DrlEntry[]; savedAt: string } | null {
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  if (!Number.isFinite(t)) return null;
  let best: DrlHistoryRow | null = null;
  for (const row of history) {
    const rt = Date.parse(row.savedAt ?? "");
    if (!Number.isFinite(rt) || rt > t) continue;
    if (!best || Date.parse(best.savedAt) <= rt) best = row;
  }
  return best ? { entries: best.entries, savedAt: best.savedAt } : null;
}

/**
 * Geçmiş satırını güvenle çözer.
 *
 * Bozuk satır **sessizce atılmaz**: `entries` doğrulanamazsa satır
 * `ok=false` döner ve uç bunu `skipped` olarak sayar (kullanıcı «kayıt yok»
 * ile «kayıt bozuk» arasındaki farkı görsün).
 */
export function parseDrlHistoryRow(raw: {
  id: number; scope: unknown; entries: unknown; changes: unknown; changeCount: unknown;
  savedByName: unknown; savedAt: unknown;
  status?: unknown; savedById?: unknown; approvedById?: unknown; approvedByName?: unknown; approvedAt?: unknown;
  rejectReason?: unknown; rejectedByName?: unknown; rejectedAt?: unknown;
  revokeReason?: unknown; revokedByName?: unknown; revokedAt?: unknown;
}): DrlHistoryRow | null {
  const parsed = parseDrlPayload(Array.isArray(raw.entries) ? raw.entries : { entries: raw.entries });
  if (!parsed.ok) return null;
  const ts = typeof raw.savedAt === "string" ? raw.savedAt : raw.savedAt instanceof Date ? raw.savedAt.toISOString() : "";
  if (!Number.isFinite(Date.parse(ts))) return null;
  const changes = Array.isArray(raw.changes)
    ? (raw.changes as DrlChange[]).filter((c) =>
        c && typeof c === "object" && typeof c.region === "string" && (c.field === "ctdiVol" || c.field === "dlp") &&
        (typeof c.from === "number" || c.from === undefined) && (typeof c.to === "number" || c.to === undefined))
    : [];
  const approvedAtRaw = raw.approvedAt instanceof Date
    ? raw.approvedAt.toISOString()
    : typeof raw.approvedAt === "string" ? raw.approvedAt : "";
  return {
    id: Number(raw.id) || 0,
    scope: raw.scope === "genel" ? "genel" : "kurum",
    status: (DRL_REVIEW_STATUSES as string[]).includes(String(raw.status)) ? (raw.status as DrlReviewStatus) : "bekliyor",
    savedById: Number(raw.savedById) > 0 ? Number(raw.savedById) : 0,
    ...(Number(raw.approvedById) > 0 ? { approvedById: Number(raw.approvedById) } : {}),
    ...(typeof raw.approvedByName === "string" && raw.approvedByName ? { approvedByName: raw.approvedByName.slice(0, 80) } : {}),
    ...(Number.isFinite(Date.parse(approvedAtRaw)) && approvedAtRaw ? { approvedAt: approvedAtRaw } : {}),
    ...(typeof raw.rejectReason === "string" && raw.rejectReason ? { rejectReason: raw.rejectReason.slice(0, DRL_REJECT_REASON_MAX) } : {}),
    ...(typeof raw.rejectedByName === "string" && raw.rejectedByName ? { rejectedByName: raw.rejectedByName.slice(0, 80) } : {}),
    ...(Number.isFinite(Date.parse(typeof raw.rejectedAt === "string" ? raw.rejectedAt : "")) ? { rejectedAt: raw.rejectedAt as string } : {}),
    ...(typeof raw.revokeReason === "string" && raw.revokeReason ? { revokeReason: raw.revokeReason.slice(0, DRL_REJECT_REASON_MAX) } : {}),
    ...(typeof raw.revokedByName === "string" && raw.revokedByName ? { revokedByName: raw.revokedByName.slice(0, 80) } : {}),
    ...(Number.isFinite(Date.parse(typeof raw.revokedAt === "string" ? raw.revokedAt : "")) ? { revokedAt: raw.revokedAt as string } : {}),
    entries: parsed.entries,
    changes,
    changeCount: Number.isFinite(Number(raw.changeCount)) && Number(raw.changeCount) >= 0 ? Number(raw.changeCount) : changes.length,
    savedByName: typeof raw.savedByName === "string" ? raw.savedByName.slice(0, 80) : "",
    savedAt: ts,
  };
}

/**
 * Onay yetkisi kuralı — **saf**: kaydeden kendi sürümünü onaylayamaz.
 *
 * Neden iki kişi: DRL kurumun kalite eşiğidir; tek kişinin sayıyı yazıp
 * «onaylandı» damgası vurması gözden geçirme izi üretmez. Tek kişilik
 * kurulumda onay bekler — bu bilinçli bir sınırdır, sessizce kendi kendini
 * onaylamaya düşülmez.
 */
export function canRejectDrl(actorId: number, row: Pick<DrlHistoryRow, "status" | "savedById">): { ok: true } | { ok: false; error: string } {
  // Ret yalnız **onay bekleyen** sürüm içindir; geri alınmış sürüm reddedilmez.
  if (row.status !== "bekliyor") return { ok: false, error: "Yalnız onay bekleyen sürüm reddedilebilir" };
  const check = canApproveDrl(actorId, row);
  return check.ok ? check : { ok: false, error: check.error.replace("onaylayamazsınız", "reddedemezsiniz") };
}

/**
 * Onay **geri alma** yetkisi.
 *
 * Neden ayrı kural: onayı geri almak, canlı DRL'i önceki onaylı sürüme (yoksa
 * boşaltmaya) döndürür — yani kalite eşiğini değiştirir. Bu yüzden yalnız
 * **onaylanmış** sürüm geri alınabilir ve gerekçe zorunludur.
 *
 * Kurum politikası (`mode`):
 * - `izin` (varsayılan): her radyolog/yönetici gerekçeyle geri alabilir —
 *   anlaşılan bir onay hatasını düzeltmek yeni bir onay değildir.
 * - `ayri_kisi`: **onayı veren kişi kendi onayını geri alamaz**; ikinci bir
 *   kişi gerekir. Bu mod tek kişilik kurulumda geri almayı kilitler — panel ve
 *   uç bunu açıkça söyler (sessiz kilit yok).
 */
export function canRevokeDrl(
  actorId: number,
  row: Pick<DrlHistoryRow, "status"> & { approvedById?: number },
  mode: DrlRevokeMode = DRL_REVOKE_DEFAULT,
): { ok: true } | { ok: false; error: string } {
  if (row.status !== "onaylandi") return { ok: false, error: "Yalnız onaylanmış sürümün onayı geri alınabilir" };
  if (!actorId) return { ok: false, error: "Kullanıcı kimliği okunamadı" };
  if (mode === "ayri_kisi" && row.approvedById && row.approvedById === actorId) {
    return {
      ok: false,
      error: "Onayı veren kişi kendi onayını geri alamaz (iki kişi kuralı); başka bir radyolog/yönetici geri almalı",
    };
  }
  return { ok: true };
}

/**
 * Onay kontrolü: `bekliyor` ya da **onayı geri alınmış** sürüm onaylanabilir.
 *
 * Geri alınmış sürümün yeniden onaylanması bilinçli olarak serbest: geri alma
 * «yanlış onay» düzeltmesidir; sürüm gözden geçirilip tekrar onaylanabilmeli.
 */
export function canApproveDrl(actorId: number, row: Pick<DrlHistoryRow, "status" | "savedById">): { ok: true } | { ok: false; error: string } {
  if (row.status !== "bekliyor" && row.status !== "geri_alindi") return { ok: false, error: "Bu sürüm onay beklemiyor" };
  if (!actorId) return { ok: false, error: "Kullanıcı kimliği okunamadı" };
  if (row.savedById && row.savedById === actorId) {
    return { ok: false, error: "Kendi kaydettiğiniz DRL sürümünü onaylayamazsınız (ikinci kişi gerekir)" };
  }
  return { ok: true };
}

/** Panoda gösterilen gözden geçirme özeti (son sürüm + bekleyen sayısı). */
export function drlReviewSummary(rows: DrlHistoryRow[]): {
  pending: number; approved: number; rejected: number; revoked: number;
  latest?: { id: number; status: DrlReviewStatus; savedByName: string; savedAt: string };
  /** En son kaydedilen sürüm onay bekliyorsa true — pano amber uyarı gösterir. */
  latestPending: boolean;
} {
  const counts = { pending: 0, approved: 0, rejected: 0, revoked: 0 };
  for (const r of rows) {
    if (r.status === "onaylandi") counts.approved++;
    else if (r.status === "reddedildi") counts.rejected++;
    else if (r.status === "geri_alindi") counts.revoked++;
    else counts.pending++;
  }
  const latestRow = [...rows].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt) || b.id - a.id)[0];
  return {
    ...counts,
    ...(latestRow ? { latest: { id: latestRow.id, status: latestRow.status, savedByName: latestRow.savedByName, savedAt: latestRow.savedAt } } : {}),
    latestPending: latestRow?.status === "bekliyor",
  };
}
