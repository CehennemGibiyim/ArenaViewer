/**
 * Kümülatif dozun **rapor metnine** eklenmesi (saf).
 *
 * Neden ayrı modül: panelde görünen toplam, hekimin rapora yazdığı cümleyle
 * aynı kaynaktan gelmeli; cümle elle kopyalanırsa eşik/rakam tutarsızlığı olur.
 * Ayrıca aynı düğmeye iki kez basmak metinde **çift cümle** bırakmamalı.
 *
 * Dürüstlük: cümle eşiklerin **kurum politikası** olduğunu ve toplamın yalnız
 * kayıtlı çalışmaları içerdiğini yazar; klinik sınır/ölçüm iddiası taşımaz.
 */
import type { CumLevel, CumThresholds } from "./doseCumulative";

/** Eklenecek cümleyi tanıyan kalıp (tekrar eklemede yenisiyle değiştirilir). */
export const DOSE_NOTE_RE = /^Kümülatif doz: kayıtlı \d+ çalışmada toplam DLP [\d.,]+ mGy·cm[^\n]*$/gm;

const tr = (n: number) => n.toFixed(1).replace(".", ",");

export interface DoseNoteInput {
  totalDlp: number;
  studyCount: number;
  level: CumLevel;
  thresholds: CumThresholds;
}

/**
 * Rapora yazılacak tek paragraf.
 *
 * - `uyari` / `bilgi`: eşiğin aşıldığını **açıkça** söyler ve gözden geçirme önerir.
 * - `normal`: eşik altında olduğunu yazar (hekim isterse yine ekleyebilir).
 * - Her durumda son cümle eşiklerin klinik sınır olmadığını söyler.
 */
export function doseNoteLine(p: DoseNoteInput): string {
  const { totalDlp, studyCount, level, thresholds } = p;
  const base = `Kümülatif doz: kayıtlı ${studyCount} çalışmada toplam DLP ${tr(totalDlp)} mGy·cm`;
  const detail =
    level === "uyari"
      ? ` (kurum uyarı eşiği ${thresholds.warnDlp} mGy·cm aşıldı). Doz kaydı ve endikasyon gözden geçirilmelidir.`
      : level === "bilgi"
        ? ` (kurum bilgi eşiği ${thresholds.infoDlp} mGy·cm aşıldı; uyarı eşiği ${thresholds.warnDlp} mGy·cm).`
        : ` (kurum eşiklerinin altında; bilgi ${thresholds.infoDlp} / uyarı ${thresholds.warnDlp} mGy·cm).`;
  return `${base}${detail} Eşikler kurum politikasıdır, klinik sınır değildir.`;
}

export function hasDoseNote(text: string): boolean {
  DOSE_NOTE_RE.lastIndex = 0;
  return DOSE_NOTE_RE.test(text ?? "");
}

/**
 * Notu metne **idempotent** ekler: aynı cümle varsa yenisiyle değiştirir.
 *
 * Neden değiştirme: hasta taburcu olmadan ikinci bir çalışma eklenirse toplam
 * değişir; eski cümleyi bırakmak raporda iki farklı DLP yazar (tehlikeli).
 */
export function mergeDoseNote(text: string, line: string): string {
  const src = text ?? "";
  DOSE_NOTE_RE.lastIndex = 0;
  if (DOSE_NOTE_RE.test(src)) {
    DOSE_NOTE_RE.lastIndex = 0;
    return src.replace(DOSE_NOTE_RE, line);
  }
  const trimmed = src.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${line}` : line;
}

/** Notu metinden çıkarır (hekim vazgeçerse); kalan boşluklar sadeleşir. */
export function stripDoseNote(text: string): string {
  DOSE_NOTE_RE.lastIndex = 0;
  return (text ?? "").replace(DOSE_NOTE_RE, "").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
}
