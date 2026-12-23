/**
 * Serbest metin raporlarında kimlik sızıntısı taraması (t-privacy).
 *
 * Silme/anonimleştirme onayı **kimlik kolonlarını** temizler; rapor serbest
 * metni (bulgular, izlenim, öneri) ve DICOM pikselleri kendiliğinden temizlenmez.
 * Bu modül, elle incelemenin nereye bakacağını söyler: hasta adı, hasta no ve
 * erişim numarasının rapor metinlerinde geçtiği yerleri **maskeli** olarak
 * listeler.
 *
 * Kesin sınırlar:
 *  - **Hiçbir şeyi değiştirmez/silmez**: tarama yalnız okur. Otomatik redaksiyon
 *    tıbbi kaydı bozabilir; karar hekim/veri sorumlusuna aittir.
 *  - Çıktıda **açık kimlik yoktur**: eşleşen parça ve bağlam maskelenir.
 *  - Tarama sezgiseldir (Türkçe katlama + rakam karşılaştırma); kısaltmalar,
 *    takma adlar ve görüntü içindeki yazılar bu kapsamda **yakalanmaz**.
 */
import { createHash } from "node:crypto";

export type LeakKind = "ad" | "hasta-no" | "erisim-no";
export type LeakRisk = "yok" | "dusuk" | "orta" | "yuksek";

export const MAX_SCAN_TEXT = 200_000;
export const MAX_HITS_PER_REPORT = 40;
export const MAX_FLAGGED_REPORTS = 100;

/** Türkçe/batı harflerini ASCII'ye katlar; arama büyük/küçük ve aksandan bağımsız olur. */
export function foldTurkish(s: string | undefined | null): string {
  return String(s ?? "")
    .replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i")
    .replace(/Ş/g, "s").replace(/ş/g, "s")
    .replace(/Ğ/g, "g").replace(/ğ/g, "g")
    .replace(/Ç/g, "c").replace(/ç/g, "c")
    .replace(/Ö/g, "o").replace(/ö/g, "o")
    .replace(/Ü/g, "u").replace(/ü/g, "u")
    .toLowerCase();
}

export interface IdentityNeedles {
  /** Katlanmış, tek boşluklu ad varyantları (ad soyad ve soyad ad). */
  nameVariants: string[];
  /** Rakam dizisi olarak hasta numarası (baştaki sıfırlar atılmış). */
  patientIdDigits: string;
  /** Noktalama atılmış erişim numarası (küçük harf). */
  accessionCompact: string;
}

const digitsOnly = (s: string | undefined): string => String(s ?? "").replace(/\D/g, "");
const compactAlnum = (s: string | undefined): string => foldTurkish(s).replace(/[^a-z0-9]/g, "");

/** Aynı hastanın aranan en çok ad yazımı (ad soyad / soyad ad çiftleriyle iki katı). */
export const MAX_NAME_NEEDLES = 10;

/** Tarama kimliği. Aynı hasta çalışmalarda farklı yazılmış olabilir → birden çok ad. */
export interface ScanIdentity {
  patientName?: string | readonly string[];
  patientId?: string;
  accession?: string;
}

/**
 * Kimlik alanlarından arama iğneleri üretir. Çok kısa değerler (≤3 karakter)
 * yanlış pozitif üretmemek için **kullanılmaz**; iğne yoksa tarama "temiz"
 * sayılmaz, "taranamadı" denir (çağıran taraf bunu raporlar).
 */
export function buildIdentityNeedles(input: ScanIdentity): IdentityNeedles {
  const names = typeof input.patientName === "string" ? [input.patientName] : input.patientName ?? [];
  const variants = new Set<string>();
  for (const name of names) {
    const tokens = foldTurkish(name.trim())
      .replace(/[^\p{L}\s.-]/gu, " ")
      .split(/\s+/)
      .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
      .filter((t) => t.length >= 3);
    if (tokens.length >= 2) {
      variants.add(tokens.join(" "));
      variants.add([...tokens].reverse().join(" "));
    } else if (tokens.length === 1) {
      const only = tokens[0] ?? "";
      if (only.length >= 5) variants.add(only);
    }
  }
  const pid = digitsOnly(input.patientId);
  const acc = compactAlnum(input.accession);
  return {
    nameVariants: [...variants].slice(0, MAX_NAME_NEEDLES * 2),
    patientIdDigits: pid.length >= 4 ? String(Number(pid)) : "",
    accessionCompact: acc.length >= 4 ? acc : "",
  };
}

export function hasAnyNeedle(n: IdentityNeedles): boolean {
  return n.nameVariants.length > 0 || !!n.patientIdDigits || !!n.accessionCompact;
}

/** Kimlik parçasını maskeler — çıktıda açık veri kalmaz. */
export function maskLeak(kind: LeakKind, raw: string): string {
  const s = String(raw ?? "");
  if (kind === "ad") {
    return s
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => (w.length <= 1 ? "*" : `${w[0].toUpperCase()}***`))
      .join(" ");
  }
  if (kind === "hasta-no") return `***${s.slice(-2)}`;
  return `${s.slice(0, 2)}***`;
}

export interface LeakHit {
  kind: LeakKind;
  /** Alan adı (bulgular/izlenim/öneri/teknik/klinik bilgi). */
  field: string;
  /** Orijinal metindeki başlangıç/bitiş (0 tabanlı). */
  start: number;
  end: number;
  /** Maskeli eşleşme (açık kimlik yok). */
  masked: string;
  /** Eşleşmenin çevresi, eşleşme maskelenmiş olarak (en çok 120 karakter). */
  context: string;
}

const isWordChar = (c: string): boolean => /[a-z0-9]/i.test(c);

/**
 * Tek metinde iğneleri arar. Ad için kelime sınırı, hasta/erişim no için rakam
 * dizisi karşılaştırması kullanılır; sonuçlar `MAX_HITS_PER_REPORT` ile sınırlanır.
 */
export function scanText(text: string, needles: IdentityNeedles, field = "metin"): LeakHit[] {
  const src = String(text ?? "").slice(0, MAX_SCAN_TEXT);
  if (!src.trim() || !hasAnyNeedle(needles)) return [];

  // Katlanmış metin + orijinal metne geri eşleme (Türkçe katlama uzunluğu korur).
  const folded = foldTurkish(src); // katlama karakter sayısını korur (1:1)
  const pending: { kind: LeakKind; start: number; end: number; raw: string }[] = [];

  // 1) Ad varyantları (kelime sınırı ile).
  for (const variant of needles.nameVariants) {
    if (variant.length < 3) continue;
    let from = 0;
    for (let guard = 0; guard < MAX_HITS_PER_REPORT; guard++) {
      const idx = folded.indexOf(variant, from);
      if (idx < 0) break;
      from = idx + variant.length;
      const before = idx > 0 ? folded[idx - 1] ?? "" : "";
      const after = idx + variant.length < folded.length ? folded[idx + variant.length] ?? "" : "";
      if ((before && isWordChar(before)) || (after && isWordChar(after))) continue;
      pending.push({ kind: "ad", start: idx, end: idx + variant.length, raw: src.slice(idx, idx + variant.length) });
    }
  }

  // 2) Hasta numarası: 4+ haneli diziler sayısal olarak karşılaştırılır.
  //    Biçimlendirilmiş yazım ("000.123", "0 001 23") ayrıca taranır; ayırıcılar
  //    atılıp rakamlar birleştirilir, baştaki sıfırlar sayıya çevrilirken düşer.
  if (needles.patientIdDigits) {
    const consider = (raw: string, at: number) => {
      const digits = raw.replace(/\D/g, "");
      if (digits.length < 4 || String(Number(digits)) !== needles.patientIdDigits) return false;
      pending.push({ kind: "hasta-no", start: at, end: at + raw.length, raw });
      return true;
    };
    const plain = /\d{4,}/g;
    let m: RegExpExecArray | null;
    while ((m = plain.exec(folded))) {
      if (consider(m[0], m.index) && pending.length >= MAX_HITS_PER_REPORT) break;
    }
    if (pending.length < MAX_HITS_PER_REPORT) {
      const formatted = /\d(?:[.\s/-]?\d){3,}/g;
      while ((m = formatted.exec(folded))) {
        if (!/[.\s/-]/.test(m[0])) continue; // ayırıcısız yazım yukarıda işlendi
        if (consider(m[0], m.index) && pending.length >= MAX_HITS_PER_REPORT) break;
      }
    }
  }

  // 3) Erişim numarası: noktalama atılmış akışta aranır.
  if (needles.accessionCompact) {
    let compact = "";
    const idxMap: number[] = [];
    for (let i = 0; i < folded.length; i++) {
      const c = folded[i] ?? "";
      if (/[a-z0-9]/.test(c)) {
        compact += c;
        idxMap.push(i);
      }
    }
    let from = 0;
    for (let guard = 0; guard < MAX_HITS_PER_REPORT; guard++) {
      const at = compact.indexOf(needles.accessionCompact, from);
      if (at < 0) break;
      from = at + needles.accessionCompact.length;
      const start = idxMap[at];
      const lastIdx = idxMap[Math.min(at + needles.accessionCompact.length - 1, idxMap.length - 1)];
      if (start === undefined || lastIdx === undefined) continue;
      pending.push({ kind: "erisim-no", start, end: lastIdx + 1, raw: src.slice(start, lastIdx + 1) });
      if (pending.length >= MAX_HITS_PER_REPORT) break;
    }
  }

  // Bağlamda BAŞKA kimlik parçaları da görünmemeli: eşleşen aralıkların dışında
  // kalan ad/numara geçişleri aynı uzunlukta maskelenir (indeksler kaymaz).
  const safe = src.split("");
  const cover = (a: number, b: number, ch: string) => {
    for (let i = Math.max(0, a); i < b && i < safe.length; i++) safe[i] = ch;
  };
  for (const h of pending) cover(h.start, h.end, h.kind === "ad" ? "*" : "#");
  if (needles.patientIdDigits) {
    for (const m of src.matchAll(/\d{4,}/g)) cover(m.index, m.index + m[0].length, "#");
  }
  for (const variant of needles.nameVariants) {
    let from = 0;
    for (;;) {
      const idx = folded.indexOf(variant, from);
      if (idx < 0) break;
      from = idx + variant.length;
      const before = idx > 0 ? folded[idx - 1] ?? "" : "";
      const after = idx + variant.length < folded.length ? folded[idx + variant.length] ?? "" : "";
      if ((before && isWordChar(before)) || (after && isWordChar(after))) continue;
      cover(idx, idx + variant.length, "*");
    }
  }
  const maskedText = safe.join("");
  const contextOf = (start: number, end: number, masked: string): string => {
    const a = Math.max(0, start - 40);
    const b = Math.min(maskedText.length, end + 40);
    const before = maskedText.slice(a, start);
    const after = maskedText.slice(end, b);
    return `${a > 0 ? "…" : ""}${before}[${masked}]${after}${b < maskedText.length ? "…" : ""}`
      .replace(/\s+/g, " ")
      .slice(0, 140);
  };

  const seen = new Set<string>();
  const hits: LeakHit[] = [];
  for (const p of pending) {
    const key = `${p.kind}|${p.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const masked = maskLeak(p.kind, p.raw);
    hits.push({
      kind: p.kind,
      field,
      start: p.start,
      end: p.end,
      masked,
      context: contextOf(p.start, p.end, masked),
    });
    if (hits.length >= MAX_HITS_PER_REPORT) break;
  }
  return hits;
}

export interface ReportTextInput {
  reportId: number;
  studyId: number;
  /** Alan adı → metin (şifreli klinik bilgi çağıran tarafta çözülür). */
  fields: Record<string, string>;
}

export interface FlaggedReport {
  reportId: number;
  studyId: number;
  hitCount: number;
  counts: Record<LeakKind, number>;
  hits: LeakHit[];
}

export interface LeakScanResult {
  scannedReports: number;
  skippedReports: number;
  totalHits: number;
  counts: Record<LeakKind, number>;
  risk: LeakRisk;
  /** En çok `MAX_FLAGGED_REPORTS` rapor ayrıntısı (kimlik maskeli). */
  flagged: FlaggedReport[];
  /** Kullanıcıya gösterilecek, açık kimlik içermeyen özet. */
  summary: string;
  manualReviewRequired: boolean;
  /** Tarama yapılamadıysa nedeni (ör. kimlik alanı çok kısa). */
  note?: string;
}

const zeroCounts = (): Record<LeakKind, number> => ({ ad: 0, "hasta-no": 0, "erisim-no": 0 });

function riskOf(counts: Record<LeakKind, number>, flaggedCount: number): LeakRisk {
  if (counts.ad > 0) return "yuksek";
  const total = counts["hasta-no"] + counts["erisim-no"];
  if (total === 0) return "yok";
  if (flaggedCount >= 3 || total >= 5) return "orta";
  return "dusuk";
}

/**
 * Rapor metinlerini tarar. Girdi sınırlanır (`MAX_FLAGGED_REPORTS`); kimlik
 * iğnesi üretilemiyorsa sonuç "tarama yapılamadı" olur — "temiz" denmez.
 */
export function scanReports(reports: readonly ReportTextInput[], identity: ScanIdentity): LeakScanResult {
  const needles = buildIdentityNeedles(identity);
  const counts = zeroCounts();
  if (!hasAnyNeedle(needles)) {
    return {
      scannedReports: 0,
      skippedReports: reports.length,
      totalHits: 0,
      counts,
      risk: "yuksek", // bilinmezlik "temiz" sayılmaz; elle inceleme ister
      flagged: [],
      summary:
        "Kimlik alanları tarama için çok kısa/eksik (en az 4 karakterlik hasta no ya da erişim no, en az 3 harfli ad). " +
        "Rapor metinleri elle incelenmelidir; bu sonuç 'temiz' anlamına gelmez.",
      manualReviewRequired: true,
      note: "tarama-yapilamadi",
    };
  }

  let scanned = 0;
  let skipped = 0;
  const flagged: FlaggedReport[] = [];
  let totalHits = 0;
  for (const rep of reports) {
    const fields = Object.entries(rep.fields ?? {});
    if (!fields.length) { skipped++; continue; }
    scanned++;
    const repHits: LeakHit[] = [];
    for (const [field, text] of fields) {
      if (typeof text !== "string" || !text.trim()) continue;
      repHits.push(...scanText(text, needles, field));
    }
    if (!repHits.length) continue;
    const rc = zeroCounts();
    for (const h of repHits) { rc[h.kind]++; counts[h.kind]++; }
    totalHits += repHits.length;
    if (flagged.length < MAX_FLAGGED_REPORTS) {
      flagged.push({
        reportId: rep.reportId,
        studyId: rep.studyId,
        hitCount: repHits.length,
        counts: rc,
        hits: repHits.slice(0, 12),
      });
    }
  }

  const risk = riskOf(counts, flagged.length);
  const parts: string[] = [];
  if (counts.ad) parts.push(`${counts.ad} hasta adı`);
  if (counts["hasta-no"]) parts.push(`${counts["hasta-no"]} hasta numarası`);
  if (counts["erisim-no"]) parts.push(`${counts["erisim-no"]} erişim numarası`);
  const summary =
    totalHits === 0
      ? `${scanned} raporda kimlik eşleşmesi bulunmadı (ad, hasta no, erişim no). Bu bir garanti değildir: kısaltma, takma ad ve görüntü içi yazı taranmaz; DICOM pikselleri ayrıca elle kontrol edilmelidir.`
      : `${scanned} raporun ${flagged.length} tanesinde ${totalHits} kimlik eşleşmesi: ${parts.join(", ")}. ` +
        "Metinler otomatik değiştirilmedi; kayıtlar maskeli gösterilir, redaksiyon/karar hekim ve veri sorumlusuna aittir.";
  return {
    scannedReports: scanned,
    skippedReports: skipped,
    totalHits,
    counts,
    risk,
    flagged,
    summary,
    manualReviewRequired: true,
  };
}

/** Denetim için yalnız sayılar (kimlik yok) — DB/log'a yazılabilir. */
export function leakAuditSummary(r: LeakScanResult) {
  return {
    scannedReports: r.scannedReports,
    skippedReports: r.skippedReports,
    totalHits: r.totalHits,
    counts: r.counts,
    risk: r.risk,
    flaggedReports: r.flagged.length,
    note: r.note ?? "",
  };
}

/** Rapor metni özeti (denetimde metin taşımadan içerik parmak izi). */
export function textFingerprint(text: string): string {
  return createHash("sha256").update(String(text ?? "").slice(0, MAX_SCAN_TEXT), "utf8").digest("hex").slice(0, 16);
}
