/**
 * Nodül/lezyon kayıt defteri — **saf** doğrulama, birleştirme ve rapor metni (a-track).
 *
 * Neden: takip verisi bugüne kadar yalnız tarayıcıda (`localStorage`) tutuluyordu;
 * aynı hastaya bakan ikinci hekim diğerinin kaydını göremiyor, cihaz değişince
 * veri kayboluyordu. Bu modül sunucu deposunun sözleşmesini tanımlar:
 *
 *  - her lezyonun istemci kimliği (`clientId`) vardır; sunucu satırının kimliği
 *    `(org, patientKey, clientId)` üçlüsüdür (kurumlar arası çakışma olmaz),
 *  - ölçüm noktaları tarih + çap (+ kısmen solid bileşen) taşır; aynı tarihte iki
 *    ölçüm **reddedilir** (sessiz üzerine yazma yok),
 *  - eşzamanlı düzenleme `updatedAt` ile yakalanır: gelen sürüm sunucudaki
 *    sürümden eskiyse yazım **409** ile geri çevrilir,
 *  - rapora aktarım metni **idempotenttir**: aynı blok ikinci kez eklenmez.
 *
 * Dürüst sınır: bu modül karar üretmez. `patientKey` hasta numarasıdır ve
 * sunucuda saklanır (PHI); rapora/LMM'e giden metin yalnız lezyon etiketi +
 * ölçüm içerir, hasta kimliği taşımaz.
 */
import { KIND_LABEL, type NoduleKind, type NodulePoint } from "./lungrads";

export const LESION_LIMITS = {
  patientKey: 64,
  clientId: 64,
  label: 40,
  location: 60,
  note: 200,
  points: 200,
  maxMm: 200,
} as const;

export interface LesionRecord {
  clientId: string;
  label: string;
  location: string;
  kind: NoduleKind;
  points: NodulePoint[];
  /** Sunucudaki son yazma zamanı (ISO). Yeni kayıtta yok. */
  updatedAt?: string;
}

export type LesionErrorCode =
  | "hasta-anahtari"
  | "kimlik"
  | "etiket"
  | "konum"
  | "tur"
  | "nokta-sayisi"
  | "tarih"
  | "cap"
  | "solid"
  | "not"
  | "yinelenen-tarih"
  | "surum";

export interface LesionError {
  ok: false;
  code: LesionErrorCode;
  error: string;
}

export const lesionError = (code: LesionErrorCode, error: string): LesionError => ({ ok: false, code, error });

/** Kontrol karakterlerini atar, boşlukları toparlar; **kırpma** yapmaz (sınır aşılırsa hata). */
export function cleanText(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/** Hasta anahtarı: boş olamaz, kontrol karakteri taşıyamaz, ≤64 karakter. */
export function normalizePatientKey(v: unknown): { ok: true; value: string } | LesionError {
  const key = cleanText(v);
  if (!key) return lesionError("hasta-anahtari", "Hasta anahtarı (hasta no) gerekli.");
  if (key.length > LESION_LIMITS.patientKey) return lesionError("hasta-anahtari", "Hasta anahtarı en fazla 64 karakter olabilir.");
  return { ok: true, value: key };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (s: string) => {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

export function normalizePoint(raw: unknown): { ok: true; value: NodulePoint } | LesionError {
  const p = (raw ?? {}) as Partial<NodulePoint>;
  const date = cleanText(p.date);
  if (!isRealDate(date)) return lesionError("tarih", "Ölçüm tarihi GG biçiminde geçerli bir gün olmalı (YYYY-AA-GG).");
  const diameterMm = typeof p.diameterMm === "number" ? p.diameterMm : Number(String(p.diameterMm ?? "").replace(",", "."));
  if (!Number.isFinite(diameterMm) || diameterMm <= 0 || diameterMm > LESION_LIMITS.maxMm) {
    return lesionError("cap", `Çap 0–${LESION_LIMITS.maxMm} mm arasında olmalı.`);
  }
  const out: NodulePoint = { date, diameterMm: round1(diameterMm) };
  if (p.solidMm !== undefined && p.solidMm !== null && String(p.solidMm) !== "") {
    const solid = typeof p.solidMm === "number" ? p.solidMm : Number(String(p.solidMm).replace(",", "."));
    if (!Number.isFinite(solid) || solid <= 0 || solid > LESION_LIMITS.maxMm) {
      return lesionError("solid", `Solid bileşen 0–${LESION_LIMITS.maxMm} mm arasında olmalı.`);
    }
    if (solid > out.diameterMm) return lesionError("solid", "Solid bileşen toplam çaptan büyük olamaz.");
    out.solidMm = round1(solid);
  }
  if (p.note !== undefined && p.note !== null && String(p.note).trim() !== "") {
    const note = cleanText(p.note);
    if (note.length > LESION_LIMITS.note) return errorTooLong("not", LESION_LIMITS.note);
    out.note = note;
  }
  return { ok: true, value: out };
}

const errorTooLong = (code: LesionErrorCode, max: number): LesionError =>
  lesionError(code, `Metin en fazla ${max} karakter olabilir.`);

/**
 * Tek lezyon kaydını doğrular. Noktalar tarihe göre **artan** sıralanır; aynı
 * tarih iki kez geçerse reddedilir (hangi ölçümün geçerli olduğu belirsiz kalmasın).
 */
export function normalizeLesion(raw: unknown): { ok: true; value: LesionRecord } | LesionError {
  const r = (raw ?? {}) as Partial<LesionRecord>;
  const clientId = cleanText(r.clientId);
  if (!clientId) return lesionError("kimlik", "Lezyon kimliği gerekli.");
  if (clientId.length > LESION_LIMITS.clientId) return errorTooLong("kimlik", LESION_LIMITS.clientId);
  if (!/^[A-Za-z0-9_-]+$/.test(clientId)) return lesionError("kimlik", "Lezyon kimliği yalnız harf, rakam, - ve _ içerebilir.");
  const label = cleanText(r.label);
  if (!label) return lesionError("etiket", "Lezyon adı gerekli.");
  if (label.length > LESION_LIMITS.label) return errorTooLong("etiket", LESION_LIMITS.label);
  const location = cleanText(r.location);
  if (location.length > LESION_LIMITS.location) return errorTooLong("konum", LESION_LIMITS.location);
  const kind = (r.kind ?? "solid") as NoduleKind;
  if (!(kind in KIND_LABEL)) return lesionError("tur", "Geçersiz lezyon türü.");
  const rawPoints = Array.isArray(r.points) ? r.points : [];
  if (rawPoints.length > LESION_LIMITS.points) return lesionError("nokta-sayisi", `Bir lezyon en fazla ${LESION_LIMITS.points} ölçüm taşıyabilir.`);
  const points: NodulePoint[] = [];
  const seen = new Set<string>();
  for (const rp of rawPoints) {
    const p = normalizePoint(rp);
    if (!p.ok) return p;
    if (seen.has(p.value.date)) return lesionError("yinelenen-tarih", `Aynı tarihte iki ölçüm olamaz (${p.value.date}).`);
    seen.add(p.value.date);
    points.push(p.value);
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  const updatedAt = r.updatedAt ? cleanText(r.updatedAt) : undefined;
  if (updatedAt && Number.isNaN(new Date(updatedAt).getTime())) return lesionError("surum", "Sürüm zamanı geçersiz.");
  return { ok: true, value: { clientId, label, location, kind, points, ...(updatedAt ? { updatedAt } : {}) } };
}

/** İstemcideki sürüm sunucudakinin **altında** ise çakışma vardır (optimistic kilit). */
export function isStaleWrite(incomingUpdatedAt: string | undefined, currentUpdatedAt: string | null): boolean {
  if (!incomingUpdatedAt || !currentUpdatedAt) return false;
  const a = new Date(incomingUpdatedAt).getTime();
  const b = new Date(currentUpdatedAt).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return a < b;
}

/** Sunucuda olmayan yerel kayıtlar (tek seferlik içe aktarma için). */
export function pendingLocalImports(server: LesionRecord[], local: LesionRecord[]): LesionRecord[] {
  const have = new Set(server.map((r) => r.clientId));
  return local.filter((r) => !have.has(r.clientId));
}

export function lesionSummary(r: LesionRecord): string {
  const last = [...r.points].sort((a, b) => b.date.localeCompare(a.date))[0];
  const where = r.location ? ` · ${r.location}` : "";
  const size = last ? `son ${last.diameterMm.toFixed(1)} mm (${last.date})` : "ölçüm yok";
  return `${r.label}${where} (${KIND_LABEL[r.kind]}): ${r.points.length} ölçüm, ${size}`;
}

export const LESION_TRANSFER_HEADER = "Lezyon ölçümleri (sunucu kaydı)";

/** Tarayıcıda rapora aktarım köprüsü: NoduleTracker yazar, Workstation okur. */
export const lesionTransferKey = (patientId: string) => `atik-lesion-transfer:${patientId}`;

/**
 * Rapor `measurementsText` bloğu: her lezyonun **en yeni** ölçümü. Hasta adı/no
 * yazılmaz; yalnız etiket, konum, tür ve mm değeri.
 */
export function lesionMeasurementsBlock(records: LesionRecord[]): string {
  const lines = records
    .filter((r) => r.points.length > 0)
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label, "tr"))
    .map((r) => {
      const p = [...r.points].sort((a, b) => b.date.localeCompare(a.date))[0];
      const solid = p.solidMm ? ` (solid ${p.solidMm.toFixed(1)} mm)` : "";
      const loc = r.location ? `${r.location} · ` : "";
      return `- ${r.label} · ${loc}${KIND_LABEL[r.kind]}: ${p.diameterMm.toFixed(1)} mm${solid} · ${p.date}`;
    });
  if (lines.length === 0) return "";
  return `${LESION_TRANSFER_HEADER}:\n${lines.join("\n")}`;
}

/** Bloğu rapor metnine **bir kez** ekler (aynı blok varsa metin değişmez). */
export function appendLesionMeasurements(existing: string, block: string): { text: string; added: boolean } {
  const base = String(existing ?? "");
  const add = String(block ?? "").trim();
  if (!add) return { text: base, added: false };
  const norm = (s: string) => s.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
  if (norm(base).includes(norm(add))) return { text: base, added: false };
  return { text: base.trim() ? `${base.replace(/\s+$/, "")}\n\n${add}` : add, added: true };
}
