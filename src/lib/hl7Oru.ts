/**
 * HL7 v2 çıkış mesajı kurucu — ORU^R01 (sonuç raporu gönderimi).
 *
 * Saf fonksiyondur; soket/HTTP yoktur (gönderim `src/lib/server/hl7Send.ts`).
 * Alan yerleşimi, gelen ORU^R01'i okuyan `resultFromHl7` (`resultPull.ts`)
 * ve `orderFromHl7` ile aynı sözleşmeyi izler, böylece kendi mesajımız
 * kendi okuyucumuzdan geri geçebilir (round-trip testi kanıtlar).
 *
 * Dürüstlük sınırları:
 *  - Hasta numarası ve erişim numarası olmadan mesaj KURULMAZ (uydurma yok).
 *  - Bulgular/sonuç metni ya da hiç ölçüm yoksa mesaj kurulmaz.
 *  - Uzun metin sessizce kırpılmaz; ≤2000 karakterlik OBX parçalarına bölünür.
 *  - Geçersiz cinsiyet/doğum tarihi gibi İSTEĞE BAĞLI alanlar uydurulmak
 *    yerine atlanır; zorunlu alan hatası açıkça bildirilir.
 *  - OBR-25 sonuç durumu yalnız F (kesin), C (düzeltme) ya da P
 *    (ön sonuç) olabilir; bilinmeyen değer reddedilir.
 */
import { escapeHl7 } from "./hl7";

export interface OruMeasurement {
  /** OBX-3 bileşeni (ör. "AP_DIAM"). */
  label: string;
  value: number;
  /** OBX-6 birimi (ör. "mm"). */
  unit?: string;
  /** OBX-3 kod sistemi adı; varsayılan 99ATIKVIEWER. */
  scheme?: string;
}

export interface OruReportInput {
  /** PID-3 — zorunlu. */
  patientId: string;
  /** "Ad Soyad" tek alanı; son sözcük soyad sayılır (XPN family^given). */
  patientName?: string;
  /** OBR-2 (placer order number) — zorunlu. */
  accessionNumber: string;
  /** OBR-4 ilk bileşeni (ör. "CT"). */
  modality?: string;
  /** OBR-16 — okuyucumuzla aynı yerleşim (bakınız resultFromHl7). */
  bodyPart?: string;
  /** OBR-4 ikinci bileşeni + OBR-13. */
  description?: string;
  /** PID-8: M/F/O/U tek harfi; geçersizse alan boş bırakılır. */
  sex?: string;
  /** PID-7: YYYYMMDD ya da ISO tarih; çözülemezse alan boş bırakılır. */
  birthDate?: string;
  findings?: string;
  impression?: string;
  measurements?: OruMeasurement[];
  /** OBR-25: F | C | P (varsayılan F). */
  status?: string;
  /** ISO zaman damgası → OBR-7/OBR-22 (HL7 DTM). */
  reportAt?: string;
  /** OBR-16 yerine geçen sıralayan değil; OBR-28 yorumlayıcı (family^given). */
  interpretingProvider?: string;
  /** MSH-10; verilmezse üretilir. */
  controlId?: string;
}

export interface OruConfig {
  sendingApp?: string;
  sendingFacility?: string;
  receivingApp?: string;
  receivingFacility?: string;
}

export interface OruBuilt {
  message: string;
  controlId: string;
  obxCount: number;
}

export type OruBuildResult = OruBuilt | { error: string };

/** Tek OBX parçasının metin üst sınırı (kırpmak yerine bölme). */
export const ORU_TEXT_CHUNK = 2000;

const pad = (fields: string[], idx: number, val: string) => {
  while (fields.length <= idx) fields.push("");
  fields[idx] = val;
};

const hl7Ts = (d: Date): string =>
  d.toISOString().replace(/[-:T]/g, "").slice(0, 14);

/** ISO/`YYYYMMDD` girdisini DTM'e çevirir; çözülemezse null. */
function toDtm(raw?: string): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) return s;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const time = m[4] ? `${m[4]}${m[5]}${m[6] ?? ""}` : "0000";
  return `${m[1]}${m[2]}${m[3]}${time}`.slice(0, 14);
}

function toDate(raw?: string): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) return s;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

/** "Ad Soyad" → "Soyad^Ad" (XPN); tek sözcük soyad hanesine yazılır. */
function xpnName(full?: string): string {
  const t = (full ?? "").trim().replace(/\s+/g, " ");
  if (!t) return "";
  const parts = t.split(" ");
  if (parts.length === 1) return escapeHl7(parts[0]);
  const family = parts[parts.length - 1];
  const given = parts.slice(0, -1).join(" ");
  return `${escapeHl7(family)}^${escapeHl7(given)}`;
}

/** Metni boşluk sınırında ≤limit parçalara böler (veri kaybı yok). */
function chunkText(text: string, limit: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest) out.push(rest);
  return out;
}

const VALID_STATUS = new Set(["F", "C", "P"]);

/** ORU^R01 mesajı kurar; zorunlu alan eksikse `{ error }` döner (mesaj kurulmaz). */
export function buildOruR01(
  input: OruReportInput,
  cfg: OruConfig = {},
  now: Date = new Date(),
): OruBuildResult {
  const patientId = (input.patientId ?? "").trim();
  const accession = (input.accessionNumber ?? "").trim();
  if (!patientId) return { error: "patientId gerekli" };
  if (!accession) return { error: "accessionNumber gerekli" };

  const status = (input.status ?? "F").trim().toUpperCase();
  if (!VALID_STATUS.has(status)) return { error: "status F, C veya P olmalı" };

  const findings = (input.findings ?? "").trim();
  const impression = (input.impression ?? "").trim();
  const measurements = (input.measurements ?? []).filter(
    (m) => m && typeof m.label === "string" && m.label.trim() && Number.isFinite(m.value),
  );
  if (!findings && !impression && measurements.length === 0) {
    return { error: "rapor metni (findings/impression) veya ölçüm gerekli" };
  }

  const controlId = (input.controlId ?? "").trim()
    || `AV${hl7Ts(now)}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(controlId)) {
    return { error: "controlId geçersiz (en çok 40 karakter, harf/rakam/. _ -)" };
  }

  const esc = escapeHl7;
  const e = (s?: string) => esc((s ?? "").trim());

  const msh = [
    "MSH", "^~\\&",
    e(cfg.sendingApp) || "AtikViewer",
    e(cfg.sendingFacility) || "ATIK",
    e(cfg.receivingApp) || "HIS",
    e(cfg.receivingFacility) || "HIS",
    hl7Ts(now),
    "",
    "ORU^R01",
    controlId,
    "P",
    "2.5",
  ].join("|");

  const pid: string[] = ["PID", "1"];
  pad(pid, 3, esc(patientId));
  pad(pid, 5, xpnName(input.patientName));
  const dob = toDate(input.birthDate);
  if (dob) pad(pid, 7, dob);
  const sex = (input.sex ?? "").trim().toUpperCase();
  if (/^[MFOU]$/.test(sex)) pad(pid, 8, sex);

  const reportDtm = toDtm(input.reportAt) ?? hl7Ts(now);
  const modality = e(input.modality);
  const description = e(input.description);
  const obr4 = [modality, description].filter(Boolean).join("^");
  const obr: string[] = ["OBR", "1"];
  pad(obr, 2, esc(accession));
  pad(obr, 4, obr4);
  pad(obr, 7, reportDtm);
  if (description) pad(obr, 13, description);
  pad(obr, 16, e(input.bodyPart));
  pad(obr, 22, reportDtm);
  pad(obr, 25, status);
  if (input.interpretingProvider) pad(obr, 28, xpnName(input.interpretingProvider));

  const segments: string[] = [msh, pid.join("|"), obr.join("|")];
  let seq = 0;
  const obxTx = (baseCode: string, meaning: string, text: string) => {
    const chunks = chunkText(text, ORU_TEXT_CHUNK);
    chunks.forEach((chunk, i) => {
      seq++;
      const code = i === 0 ? baseCode : `${baseCode}_${i + 1}`;
      segments.push(`OBX|${seq}|TX|${code}^${esc(meaning)}||${esc(chunk)}`);
    });
  };
  if (findings) obxTx("FINDING", "Bulgular", findings);
  if (impression) obxTx("IMPRESSION", "Sonuç", impression);
  for (const m of measurements) {
    seq++;
    const code = `${esc(m.label.trim())}^${esc(m.label.trim())}^${esc(m.scheme || "99ATIKVIEWER")}`;
    const unit = e(m.unit);
    segments.push(`OBX|${seq}|NM|${code}||${String(m.value)}${unit ? `|${unit}` : ""}`);
  }

  return { message: segments.join("\r"), controlId, obxCount: seq };
}
