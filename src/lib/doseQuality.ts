/**
 * Kurum doz kalitesi — DRL aşım panosunun **saf** kuralları.
 *
 * Neden gerekli: kümülatif doz hastayı anlatır, ama kalite sorusu «bizim
 * protokollerimiz kurum DRL'sinin üstünde mi» sorusudur. Bu modül kayıtlı
 * çalışmaları bölgeye eşler, DRL ile karşılaştırır ve **yalnız** sayı üretir.
 *
 * Dürüstlük sınırları:
 *  - Bölge eşlemesi gövde bölümü metnine dayalı **tahmindir**; eşlenemeyen
 *    çalışma orana **girmez** ve `noRegion` olarak sayılır (sessizce yutulmaz).
 *  - DRL değeri tanımlı olmayan bölge orana girmez (`noDrl`).
 *  - Aşım = DLP **kurum DRL'sinin üstünde** (eşitlik aşım sayılmaz).
 *  - MR/US gibi iyonlaştırıcı olmayan modaliteler hesaba katılmaz.
 *  - Bu oran kalite kanıtı değildir; DRL'ler doğrulanmış referans değil,
 *    kurumun kendi politikasıdır.
 */
import { EFFECTIVE_DOSE_REGIONS, type DrlEntry, type EffectiveDoseRegion } from "./dose";

export const QUALITY_DEFAULT_DAYS = 90;
export const QUALITY_MIN_DAYS = 7;
export const QUALITY_MAX_DAYS = 730;
/** Tek istekte incelenecek en fazla kayıt (bellek sınırı). */
export const QUALITY_MAX_RECORDS = 20000;
/** Panoda gösterilen en fazla cihaz/protokol satırı (tam liste `byStationTotal` ile). */
export const QUALITY_STATION_LIMIT = 10;

/** `?days=` parametresi: boş → varsayılan, geçersiz → `null` (uç 400 verir). */
export function parseQualityDays(raw: string | null | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!s) return QUALITY_DEFAULT_DAYS;
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < QUALITY_MIN_DAYS || n > QUALITY_MAX_DAYS) return null;
  return n;
}

/** Türkçe karakterleri sadeleştirir (gövde bölümü metni Türkçe/İngilizce karışık). */
const fold = (s: string) =>
  s
    // Noktalı İ küçültünce «i + birleşik nokta» olur; önce sadeleştirilir ki
    // «KRANİYAL» → «kraniyal» eşleşsin (Türkçe büyük harf metni yaygın).
    .replace(/İ/g, "i").replace(/I/g, "i")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s").replace(/ğ/g, "g")
    .replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c");

const REGION_KEYS: { region: EffectiveDoseRegion; keys: string[] }[] = [
  { region: "head", keys: ["beyin", "kafa", "kranyal", "kraniyal", "head", "skull", "serebral", "sinus", "kbb"] },
  { region: "neck", keys: ["boyun", "neck", "larenks", "larinks", "tiroid"] },
  { region: "spine", keys: ["omurga", "lomber", "lumbar", "torakal", "vertebra", "spine", "servikal", "cervical", "sakral"] },
  { region: "pelvis", keys: ["pelvis", "pelvik", "pelvic", "kalca"] },
  // Abdomen chest'ten **önce** denenir: «TORAKS+ABDOMEN» birleşik metninde
  // daha geniş alan (abdomen) kazanır; «TORAKS» tek başına yine chest olur.
  { region: "abdomen", keys: ["abdomen", "abdominal", "abdomin", "karin", "batin", "batın"] },
  { region: "chest", keys: ["toraks", "thorax", "akciger", "pulmoner", "chest", "gogus"] },
];

/**
 * Çalışmayı DRL bölgesine eşler — **tahmin**.
 *
 * Yalnız iyonlaştırıcı modaliteler (CT) eşlenir; tanınmayan gövde bölümünde
 * `null` döner (uydurma bölge ataması yapılmaz). Kalıplar **sıralı** denenir:
 * «TORAKS+ABDOMEN» gibi birleşik metinlerde abdomen kazanır (daha geniş alan).
 */
export function regionForStudy(modality: string | undefined | null, bodyPart: string | undefined | null): EffectiveDoseRegion | null {
  const mod = fold((modality ?? "").trim());
  // "BT" Türkçe kısaltmadır (bilgisayarlı tomografi); MR/US iyonlaştırıcı değil.
  if (!(mod.startsWith("ct") || mod.startsWith("bt"))) return null;
  const part = fold((bodyPart ?? "").trim());
  if (!part) return null;
  for (const { region, keys } of REGION_KEYS) {
    // Sıra önemli: pelvis/chest/abdomen birleşik metinlerde abdomen kazansın diye
    // abdomen en sonda; ama "abdomen" içeren "torakoabdominal" da abdomen olur.
    if (keys.some((k) => part.includes(k))) return region;
  }
  return null;
}

export interface QualityStudyInput {
  studyUid: string;
  totalDlp: number;
  maxCtdiVol?: number;
  modality?: string;
  bodyPart?: string;
  /** DICOM StationName — cihaz kırılımı (kimlik değil). */
  stationName?: string;
  /** DICOM ProtocolName — protokol kırılımı. */
  protocolName?: string;
  /** ISO 8601; okunamazsa kayıt `invalid` sayılır. */
  capturedAt: string;
}

export interface StationQuality {
  /** Cihaz adı; bilinmiyorsa `"—"` (uydurma ad yazılmaz). */
  station: string;
  /** Protokol adı; bilinmiyorsa `"—"`. */
  protocol: string;
  /** Oranın paydası: bölgesi eşlenen **ve** DRL'si tanımlı kayıtlar. */
  studies: number;
  exceeded: number;
  ratePct: number;
  medianDlp: number;
  /** Kayıtların kaçında cihaz adı var (kırılımın güvenilirliği için). */
  named: number;
}

export interface RegionQuality {
  region: EffectiveDoseRegion;
  label: string;
  /** DRL değeri tanımlı bölgedeki kayıt sayısı (oranın paydası). */
  studies: number;
  exceeded: number;
  /** Yüzde, bir ondalık. */
  ratePct: number;
  medianDlp: number;
  maxDlp: number;
  drlDlp: number;
}

export interface DoseQuality {
  windowDays: number;
  since: string;
  /** Pencere içindeki geçerli kayıt sayısı (modalite/bölge ayrımı yapılmadan). */
  studies: number;
  /** Oranın paydası: bölgesi eşlenen **ve** DRL'si tanımlı kayıtlar. */
  withDrl: number;
  exceeded: number;
  ratePct: number;
  /** CT olmayan / bölgesi tanınmayan kayıtlar (orana girmez). */
  noRegion: number;
  /** Bölgesi eşlendi ama kurumda DRL değeri yok. */
  noDrl: number;
  /** DLP'si geçersiz ya da tarihi okunamayan kayıtlar. */
  invalid: number;
  /** DRL tanımlı bölgeler, aşım oranına göre azalan. */
  byRegion: RegionQuality[];
  /** En çok aşan ilk üç bölge (pano üstü). */
  top: RegionQuality[];
  /**
   * Cihaz + protokol kırılımı, aşım oranına göre azalan (ilk
   * `QUALITY_STATION_LIMIT`). Yalnız DRL'li bölgedeki kayıtlar sayılır —
   * bölge eşlenemeyen çalışma cihaz kırılımına da girmez.
   */
  byStation: StationQuality[];
  /** Kırılımdaki toplam farklı cihaz/protokol kombinasyonu (liste kırpılmış olabilir). */
  byStationTotal: number;
  /** Cihaz adı olmayan (eski/aleyhte kayıt) çalışma sayısı — kırılımın kapsamı. */
  stationUnknown: number;
  note: string;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return r1(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

const labelOf = (r: EffectiveDoseRegion) => EFFECTIVE_DOSE_REGIONS.find((x) => x.id === r)?.label ?? r;

/**
 * Pencere içindeki kayıtlardan kalite özeti.
 *
 * Aynı çalışma iki kez gelirse **en yeni `capturedAt`** kazanır (depoda da
 * `(org, study_uid)` tekil; burada da savunma var — iki farklı DLP toplanmaz).
 */
export function doseQuality(p: {
  records: QualityStudyInput[];
  drl: DrlEntry[];
  windowDays: number;
  now?: number;
}): DoseQuality {
  const days = Math.max(QUALITY_MIN_DAYS, Math.min(QUALITY_MAX_DAYS, Math.floor(p.windowDays)));
  const now = p.now ?? Date.now();
  const sinceMs = now - days * 86_400_000;
  const since = new Date(sinceMs).toISOString();

  const drlDlp = new Map<EffectiveDoseRegion, number>();
  for (const e of p.drl) {
    if (typeof e.dlp === "number" && Number.isFinite(e.dlp) && e.dlp > 0) drlDlp.set(e.region, e.dlp);
  }

  // Aynı çalışma için en yeni kayıt.
  const latest = new Map<string, QualityStudyInput>();
  let invalid = 0;
  for (const rec of p.records) {
    const t = Date.parse(rec.capturedAt ?? "");
    if (!Number.isFinite(t) || !(rec.totalDlp > 0) || !Number.isFinite(rec.totalDlp)) {
      invalid++;
      continue;
    }
    if (t < sinceMs) continue;
    const prev = latest.get(rec.studyUid);
    if (!prev || Date.parse(prev.capturedAt) <= t) latest.set(rec.studyUid, rec);
  }

  let noRegion = 0;
  let noDrl = 0;
  let stationUnknown = 0;
  const buckets = new Map<EffectiveDoseRegion, { dlps: number[]; drl: number }>();
  const stations = new Map<string, { station: string; protocol: string; dlps: number[]; named: number; drl: number }>();
  for (const rec of latest.values()) {
    const region = regionForStudy(rec.modality, rec.bodyPart);
    if (!region) { noRegion++; continue; }
    const drl = drlDlp.get(region);
    if (drl === undefined) { noDrl++; continue; }
    const b = buckets.get(region) ?? { dlps: [], drl };
    b.dlps.push(rec.totalDlp);
    buckets.set(region, b);

    const station = (rec.stationName ?? "").trim().slice(0, 64);
    const protocol = (rec.protocolName ?? "").trim().slice(0, 64);
    if (!station) stationUnknown++;
    const key = `${station.toLowerCase()}||${protocol.toLowerCase()}`;
    const s = stations.get(key) ?? { station: station || "—", protocol: protocol || "—", dlps: [], named: 0, drl };
    s.dlps.push(rec.totalDlp);
    if (station) s.named++;
    stations.set(key, s);
  }

  const byRegion: RegionQuality[] = [...buckets.entries()]
    .map(([region, b]) => {
      const exceeded = b.dlps.filter((d) => d > b.drl).length;
      return {
        region,
        label: labelOf(region),
        studies: b.dlps.length,
        exceeded,
        ratePct: r1((exceeded / b.dlps.length) * 100),
        medianDlp: median(b.dlps),
        maxDlp: r1(Math.max(...b.dlps)),
        drlDlp: b.drl,
      };
    })
    .sort((a, b) => b.ratePct - a.ratePct || b.exceeded - a.exceeded || b.studies - a.studies);

  const allStations: StationQuality[] = [...stations.values()]
    .map((s) => {
      const exceeded = s.dlps.filter((d) => d > s.drl).length;
      return {
        station: s.station,
        protocol: s.protocol,
        studies: s.dlps.length,
        exceeded,
        ratePct: r1((exceeded / s.dlps.length) * 100),
        medianDlp: median(s.dlps),
        named: s.named,
      };
    })
    .sort((a, b) => b.ratePct - a.ratePct || b.exceeded - a.exceeded || b.studies - a.studies || a.station.localeCompare(b.station, "tr"));

  const withDrl = byRegion.reduce((s, r) => s + r.studies, 0);
  const exceeded = byRegion.reduce((s, r) => s + r.exceeded, 0);
  const studies = latest.size + invalid;

  const parts = [
    `Oran yalnız DRL'si tanımlı bölgelerdeki ${withDrl} kayıtlı çalışmayı kapsar`,
    noDrl ? `${noDrl} çalışmanın bölgesi için kurum DRL'si yok` : "",
    noRegion ? `${noRegion} çalışma bölgeye eşlenemedi (yalnız CT)` : "",
    invalid ? `${invalid} kayıt geçersiz (DLP/tarih)` : "",
    stationUnknown ? `${stationUnknown} çalışmada cihaz adı yok (DICOM StationName)` : "",
  ].filter(Boolean);

  return {
    windowDays: days,
    since,
    studies,
    withDrl,
    exceeded,
    ratePct: withDrl ? r1((exceeded / withDrl) * 100) : 0,
    noRegion,
    noDrl,
    invalid,
    byRegion,
    top: byRegion.slice(0, 3),
    byStation: allStations.slice(0, QUALITY_STATION_LIMIT),
    byStationTotal: allStations.length,
    stationUnknown,
    note: `${parts.join("; ")}. Aşım = DLP kurum DRL'sinin üstünde. DRL değerleri doğrulanmış kalite kanıtı değil, kurum politikasıdır.`,
  };
}
