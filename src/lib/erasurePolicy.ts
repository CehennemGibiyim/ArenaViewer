/**
 * Veri sahibi silme/anonimleştirme politikası (t-privacy).
 *
 * Kararlar saf fonksiyonlarda: başvuru doğrulaması, durum geçişleri ve
 * anonimleştirme alanları. DB'ye bağlı akış `server/erasureRepo.ts`.
 *
 * Sınır (dürüstçe): onay, çalışma **kimlik alanlarını** (ad, hasta no, yaş)
 * anonimleştirir. Rapor serbest metni, DICOM pikselleri/PixelData ve yedekler
 * otomatik temizlenmez; bunlar için ayrı elle işlem gerekir.
 */

import { isPlaceholderPatientId } from "./patientIdentity";

export type ErasureStatus = "talep" | "onaylandi" | "reddedildi";

export const ERASURE_STATUSES: readonly ErasureStatus[] = ["talep", "onaylandi", "reddedildi"];
export const ERASURE_REASON_MIN = 10;
export const ERASURE_REASON_MAX = 500;

/** Anonimleştirme sonrası sabit değerler (DICOM'un "ANONIM" yaklaşımı). */
export const ANON_NAME = "ANONIM";
export const ANON_PATIENT_ID = "TR-000000";
export const ANON_AGE = "-";

export interface ErasureInput {
  patientId?: unknown;
  accession?: unknown;
  reason?: unknown;
}

export interface ErasureValues {
  patientId: string;
  accession: string;
  reason: string;
}

/**
 * Başvuru doğrulaması. Hasta numarası zorunlu (veri sahibinin kimliği); erişim
 * numarası isteğe bağlı ve verilirse eşleşmeyi daraltır.
 */
export function validateErasureRequest(input: ErasureInput | null | undefined): { ok: true; value: ErasureValues } | { ok: false; error: string } {
  const patientId = typeof input?.patientId === "string" ? input.patientId.trim() : "";
  const accession = typeof input?.accession === "string" ? input.accession.trim() : "";
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (patientId.length < 2) return { ok: false, error: "Hasta numarası gerekli (en az 2 karakter)." };
  if (patientId.length > 64) return { ok: false, error: "Hasta numarası çok uzun (en fazla 64)." };
  // `--`/`TR-000000` birçok kişide aynıdır; onay başkalarının kaydını da değiştirirdi.
  if (isPlaceholderPatientId(patientId)) return { ok: false, error: "Bu değer tek bir hastayı göstermiyor; veri sahibinin gerçek hasta numarasını girin." };
  if (accession.length > 64) return { ok: false, error: "Erişim numarası çok uzun (en fazla 64)." };
  if (reason.length < ERASURE_REASON_MIN) return { ok: false, error: `Gerekçe en az ${ERASURE_REASON_MIN} karakter olmalı (başvuru dayanağı yazılmalı).` };
  if (reason.length > ERASURE_REASON_MAX) return { ok: false, error: `Gerekçe en fazla ${ERASURE_REASON_MAX} karakter olabilir.` };
  return { ok: true, value: { patientId, accession, reason } };
}

/** Karar verme yetkisi: yalnız yönetici (veri sorumlusu temsilcisi). */
export function canDecideErasure(role: string): boolean {
  return role === "yonetici";
}

/** Durum geçişi: yalnız `talep` → `onaylandi` | `reddedildi`; geri dönüş yok. */
export function canTransition(from: ErasureStatus, to: ErasureStatus, role: string): { ok: boolean; error?: string } {
  if (!canDecideErasure(role)) return { ok: false, error: "Bu başvuruya yalnız yönetici karar verebilir." };
  if (from !== "talep") return { ok: false, error: "Başvuru zaten sonuçlanmış; karar değiştirilemez." };
  if (to !== "onaylandi" && to !== "reddedildi") return { ok: false, error: "Karar 'onaylandi' veya 'reddedildi' olmalı." };
  return { ok: true };
}

/**
 * Ölçüm, lezyon ve doz kayıtlarına yazılan **başvuruya özgü** numara. Ortak
 * `TR-000000` yazılsaydı iki anonim hastanın ölçümleri tek hastanın geçmişi gibi
 * birleşir, büyüme hesabı farklı kişileri karşılaştırırdı.
 */
export function anonymizedRecordId(requestId: number): string {
  return `${ANON_PATIENT_ID}-${requestId}`;
}

/** Onayda yazılacak anonim alanlar (kimlik taşımayan değerler). */
export function anonymizedStudyFields(): { patientName: string; patientId: string; patientAge: string } {
  return { patientName: ANON_NAME, patientId: ANON_PATIENT_ID, patientAge: ANON_AGE };
}

/** Durumun Türkçe etiketi (UI ve denetim metinleri aynı sözcükleri kullansın). */
export function erasureStatusLabel(s: ErasureStatus): string {
  return s === "onaylandi" ? "onaylandı" : s === "reddedildi" ? "reddedildi" : "talep";
}

/**
 * Başvuru özeti: hangi çalışmaların etkileneceğini kullanıcıya söylemek için.
 * `studyCount` bilinmiyorsa `null`.
 */
export function erasureSummary(patientId: string, studyCount: number | null, accession = ""): string {
  const who = accession ? `${patientId} / erişim ${accession}` : patientId;
  if (studyCount === null) return `${who} için eşleşen çalışmalar değerlendirilecek.`;
  if (studyCount === 0) return `${who} için eşleşen çalışma bulunamadı; yine de başvuru kaydı tutulur.`;
  return `${who} için ${studyCount} çalışmanın kimlik alanları anonimleştirilecek.`;
}
