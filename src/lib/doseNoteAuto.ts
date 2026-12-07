/**
 * Kümülatif doz notunun **otomatik** eklenmesi — kurum politikası (r-dose).
 *
 * Bugüne kadar cümle yalnız «☢ Kümülatif doz notu» düğmesine basılınca
 * ekleniyordu; unutulursa rapor doz bilgisi olmadan onaylanıyordu. Bu modül
 * politikayı ve kararı **saf** tutar:
 *
 *  - varsayılan **kapalıdır** (hekim onayı olmadan rapora metin eklenmez),
 *  - yalnız **taslak** raporda çalışır (onaylı rapor sessizce değiştirilmez),
 *  - kayıtlı doz yoksa hiçbir şey yazmaz,
 *  - raporda zaten doz cümlesi varsa **dokunmaz** (otomatik güncelleme yok;
 *    toplam değişince güncelleme hekimin düğmesiyle, bilinçli yapılır),
 *  - eklenen cümle `doseReportNote` ile aynı kaynaktan gelir; çift cümle olmaz.
 *
 * Dürüst sınır: otomatik ekleme **yalnız istemcide** (rapor penceresi açılırken)
 * çalışır; rapor kaydedilmeden pencere kapanırsa metin kaybolur. Bu bir kalite
 * hatırlatıcısıdır, dozimetri kaydı değildir.
 */
import { hasDoseNote } from "./doseReportNote";

export const CUM_NOTE_AUTO_DEFAULT = "kapali";
export const CUM_NOTE_AUTO_MODES = ["kapali", "acik"] as const;
export type CumNoteAutoMode = (typeof CUM_NOTE_AUTO_MODES)[number];

const BASE_KEY = "dose.cumNoteAuto";

/** Ayar anahtarı: kurum varsa kuruma özel, yoksa genel. */
export function cumNoteAutoSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

export function parseCumNoteAuto(raw: unknown): CumNoteAutoMode {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "acik" || v === "açık" || v === "1" || v === "on" ? "acik" : CUM_NOTE_AUTO_DEFAULT;
}

export function serializeCumNoteAuto(mode: CumNoteAutoMode): string {
  return mode === "acik" ? "acik" : CUM_NOTE_AUTO_DEFAULT;
}

export type CumNoteAutoReason = "kapali" | "onayli" | "doz-yok" | "zaten-var" | "hazir";
export interface CumNoteAutoDecision {
  /** `true` ise cümle eklenmeli. */
  insert: boolean;
  reason: CumNoteAutoReason;
}

/**
 * Otomatik ekleme kararı. Girdi **sunucudan gelen** doz özeti ve rapor
 * durumudur; istemci uydurma toplam yazmaz.
 */
export function decideCumNoteAuto(p: {
  mode: CumNoteAutoMode;
  status: string;
  studyCount: number;
  recommendation: string;
}): CumNoteAutoDecision {
  if (p.mode !== "acik") return { insert: false, reason: "kapali" };
  if (p.status !== "taslak") return { insert: false, reason: "onayli" };
  if (!Number.isFinite(p.studyCount) || p.studyCount <= 0) return { insert: false, reason: "doz-yok" };
  if (hasDoseNote(p.recommendation)) return { insert: false, reason: "zaten-var" };
  return { insert: true, reason: "hazir" };
}

/** Kullanıcıya gösterilecek kısa açıklama (sessiz ekleme yok). */
export function cumNoteAutoMessage(reason: CumNoteAutoReason): string {
  switch (reason) {
    case "hazir":
      return "Kurum politikası gereği kümülatif doz cümlesi Öneri alanına otomatik eklendi; istemezseniz kaldırabilirsiniz.";
    case "zaten-var":
      return "Raporda kümülatif doz cümlesi var; otomatik olarak değiştirilmedi (güncellemek için düğmeyi kullanın).";
    case "doz-yok":
      return "Kayıtlı doz olmadığı için otomatik not eklenmedi.";
    case "onayli":
      return "Onaylı raporda metin otomatik değiştirilmez; düzenleme yeni sürümle yapılmalıdır.";
    default:
      return "Otomatik kümülatif doz notu kapalı.";
  }
}
