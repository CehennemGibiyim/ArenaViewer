/**
 * Triyaj eşikleri — **kurum politikası** (saf kurallar).
 *
 * Neden: kuyruk önceliği sabit 0,8 / 0,6 eşikleriyle hesaplanıyordu; her
 * kurumun farklı çalışma yükü ve doğrulama geçmişi var. Eşik kurumun kararıysa
 * kaydı da kurumda olmalı ve kimin değiştirdiği denetimde görünmeli.
 *
 * Dürüstlük sınırı: bu eşikler **klinik önceliklendirme değildir**. Skor
 * doğrulanmamış bir model çıktısıdır; eşiği düşürmek «daha çok kritik» üretir,
 * daha doğru triyaj üretmez. Kuyruk ekranı bunu her zaman yazar.
 */
import type { StudyRow } from "./types";

/** Ayarlar tablosundaki anahtar (kurum kapsamı `ai.triagePolicy.<org>`). */
export const TRIAGE_POLICY_KEY = "ai.triagePolicy";

export interface TriagePolicy {
  /** Bu skorun **üstü** «kritik aday». */
  kritik: number;
  /** Bu skorun **üstü** «yüksek aday» (ve kritiğin altında). */
  yuksek: number;
}

/** Sabit eşikler (eski davranış): 0,8 üstü kritik, 0,6 üstü yüksek. */
export const DEFAULT_TRIAGE_POLICY: TriagePolicy = { kritik: 0.8, yuksek: 0.6 };

/** İki eşik arasında en az bu kadar ayrım olmalı (0,62/0,61 gibi anlamsız politika yok). */
export const TRIAGE_MIN_GAP = 0.05;

export function triagePolicyKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${TRIAGE_POLICY_KEY}.${clean}` : TRIAGE_POLICY_KEY;
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/**
 * Ayar değerini politikaya çevirir: `{kritik, yuksek}` ya da `"0.8/0.6"`.
 *
 * Geçersiz kayıt **sessizce varsayılana düşmez**: hata metni döner, çağıran
 * varsayılanı kullanırken bunu kullanıcıya söyleyebilir (uydurma «kurum
 * politikası» göstermeyiz).
 */
export function parseTriagePolicy(
  raw: unknown
): { ok: true; policy: TriagePolicy } | { ok: false; error: string } {
  let kritik: number | null = null;
  let yuksek: number | null = null;
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!t) return { ok: false, error: "Politika boş" };
    if (t.startsWith("{")) {
      try {
        return parseTriagePolicy(JSON.parse(t));
      } catch {
        return { ok: false, error: "Politika geçersiz JSON" };
      }
    }
    const [a, b] = t.split(/[\/,;]/).map((x) => x.trim());
    kritik = num(a);
    yuksek = num(b);
  } else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    kritik = num(o.kritik);
    yuksek = num(o.yuksek);
  } else {
    return { ok: false, error: "Politika nesne ya da sayı çifti olmalı" };
  }
  if (kritik === null || yuksek === null) return { ok: false, error: "İki eşik de sayı olmalı (kritik, yuksek)" };
  if (kritik <= 0 || kritik > 1 || yuksek <= 0 || yuksek > 1) {
    return { ok: false, error: "Eşikler 0 ile 1 arasında olmalı (skor 0–1)" };
  }
  if (kritik <= yuksek) return { ok: false, error: "Kritik eşiği yüksek eşiğinden büyük olmalı" };
  if (kritik - yuksek < TRIAGE_MIN_GAP - 1e-9) {
    return { ok: false, error: `Eşikler arasında en az ${TRIAGE_MIN_GAP} ayrım olmalı` };
  }
  return { ok: true, policy: { kritik: round2(kritik), yuksek: round2(yuksek) } };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function serializeTriagePolicy(p: TriagePolicy): string {
  return JSON.stringify({ kritik: p.kritik, yuksek: p.yuksek });
}

export function isDefaultPolicy(p: TriagePolicy): boolean {
  return p.kritik === DEFAULT_TRIAGE_POLICY.kritik && p.yuksek === DEFAULT_TRIAGE_POLICY.yuksek;
}

export type TriageGroup = "kritik" | "yuksek" | "diger" | "analiz-yok";

/**
 * Çalışmayı kurum eşikleriyle gruplar. Sıra korunur:
 * 1) analiz yoksa (ya da motor triyaj üretmiyorsa) «analiz-yok»,
 * 2) skor > kritik, 3) skor > yuksek, 4) «diger».
 *
 * `>` (≥ değil): eşik «bu skorun üstü» demektir; tam eşikteki çalışma bir alt
 * gruba düşer — kurum eşiği yükselttiğinde sınırda kalanlar sessizce kritik
 * sayılmasın.
 */
export function triageGroupWithPolicy(
  s: Pick<StudyRow, "triageLevel" | "triageScore" | "aiEngine">,
  policy: TriagePolicy = DEFAULT_TRIAGE_POLICY
): TriageGroup {
  if (!s.triageLevel || !s.aiEngine || s.aiEngine === "no-model" || s.aiEngine === "image-review" || !Number.isFinite(s.triageScore)) {
    return "analiz-yok";
  }
  if (s.triageScore > policy.kritik) return "kritik";
  if (s.triageScore > policy.yuksek) return "yuksek";
  return "diger";
}

export function triageCountsWithPolicy(rows: StudyRow[], policy: TriagePolicy = DEFAULT_TRIAGE_POLICY): Record<TriageGroup, number> {
  const counts: Record<TriageGroup, number> = { kritik: 0, yuksek: 0, diger: 0, "analiz-yok": 0 };
  for (const row of rows) counts[triageGroupWithPolicy(row, policy)]++;
  return counts;
}

/** Yönetim/kuyruk ekranında gösterilen tek satırlık açıklama. */
export function triagePolicyNote(policy: TriagePolicy, source: "kurum" | "varsayilan"): string {
  const eşik = `Kritik > ${policy.kritik}, yüksek > ${policy.yuksek}`;
  return source === "kurum"
    ? `${eşik} (kurum politikası). Eşikler klinik önceliklendirme değildir; model skoru doğrulanmamıştır.`
    : `${eşik} (varsayılan). Kurum politikası tanımlı değil; eşikler klinik önceliklendirme değildir.`;
}
