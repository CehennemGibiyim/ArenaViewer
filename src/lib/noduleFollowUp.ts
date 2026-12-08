/**
 * Nodül takip önerisi — **bağlama duyarlı** (a-track).
 *
 * Neden: paneldeki Lung-RADS özeti **tarama** (LDCT) bağlamı içindir ve bugüne
 * kadar her nodüle uygulanıyordu. Rastlantısal (insidental) nodüllerde geçerli
 * kılavuz Fleischner 2017'dir; özellikle **kısmen solid / buzlu cam** nodüllerde
 * izlem aralıkları Lung-RADS'tan farklıdır. Bu modül ikisini ayırır ve hangi
 * kılavuzun kullanıldığını **açıkça** yazar.
 *
 * Kaynak (özet): MacMahon H ve ark. "Guidelines for Management of Incidental
 * Pulmonary Nodules Detected on CT Images: From the Fleischner Society 2017",
 * Radiology 2017;284(1):228–243. Tarama tarafı: ACR Lung-RADS v2022 (özet).
 *
 * DÜRÜST SINIRLAR:
 *  - Bu bir **karar aracı değildir**; öneri özettir. Kılavuzlar; immünsüpresyon,
 *    bilinen malignite, sınırda boyut ölçümü ve yerel protokol durumlarında
 *    uygulanmaz — hekim değerlendirmesi zorunludur.
 *  - Risk sınıfı (düşük/yüksek) kılavuzun tanımına göre verilir (yaş, sigara,
 *    aile öyküsü, önceki kanser); bu modül riski **hesaplamaz**, kullanıcıdan alır.
 *  - Ölçüm belirsizliği (±1–2 mm) ve hacim ölçümü burada modellenmez.
 */

import type { NoduleKind } from "./lungrads";

export type NoduleContext = "tarama" | "insidental";
export type NoduleRisk = "dusuk" | "yuksek";

export interface FollowUpInput {
  kind: NoduleKind;
  /** Ortalama çap (mm). */
  diameterMm: number;
  /** Kısmen solid nodülde solid bileşen (mm). */
  solidMm?: number;
  /** Fleischner risk sınıfı; varsayılan `dusuk`. */
  risk?: NoduleRisk;
  /** Birden çok nodül: en şüpheli nodül belirleyicidir (öneri değişmez, not düşer). */
  multiple?: boolean;
}

export interface FollowUpResult {
  context: NoduleContext;
  framework: string;
  /** Kılavuzun önerdiği ilk izlem (ay); null → rutin izlem gerekmez. */
  followUpMonths: number | null;
  /** İzlem aralığının insan-okur biçimi (`6–12 ay`). */
  followUpLabel: string;
  /** Uygulanacak adımlar (PET/BT, biyopsi, yıllık izlem…). */
  actions: string[];
  /** Bağlam/kılavuz değişince ne olduğunu söyleyen dürüst not. */
  note: string;
  /** Kılavuzun kapsamadığı durum uyarısı (varsa). */
  caution: string | null;
}

const n = (v: unknown, d = 0): number => (Number.isFinite(Number(v)) ? Number(v) : d);

/** Fleischner 2017 (insidental nodül) özet önerisi. */
function fleischner(input: FollowUpInput): FollowUpResult {
  const risk: NoduleRisk = input.risk === "yuksek" ? "yuksek" : "dusuk";
  const d = Math.max(0, n(input.diameterMm));
  const solid = Math.max(0, n(input.solidMm));
  const base = {
    context: "insidental" as const,
    framework: "Fleischner 2017 (insidental nodül)",
    note: "Öneri özettir; boyut ölçüm belirsizliği, immünsüpresyon, bilinen malignite ve yerel protokol hekim değerlendirmesindedir.",
    caution: null as string | null,
  };
  const multipleNote = input.multiple
    ? " Birden çok nodülde en şüpheli (en büyük/bileşeni kalın) nodül belirleyicidir."
    : "";

  if (input.kind === "ggn") {
    if (d < 6) {
      return {
        ...base,
        followUpMonths: null,
        followUpLabel: "Rutin izlem gerekmez",
        actions: ["Rutin izlem önerilmez; semptom/klinik değişiklikte yeniden değerlendir."],
        note: base.note + multipleNote,
      };
    }
    return {
      ...base,
      followUpMonths: 6,
      followUpLabel: "6–12 ay, sonra 2 yılda bir (5 yıla kadar)",
      actions: [
        "6–12 ay arasında kontrol BT.",
        "Stabilse 5. yıla kadar 2 yılda bir kontrol.",
        "Solid bileşen gelişirse kısmen solid algoritmasına geç.",
      ],
      note: base.note + multipleNote,
    };
  }

  if (input.kind === "partsolid") {
    if (d < 6) {
      return {
        ...base,
        followUpMonths: null,
        followUpLabel: "Rutin izlem gerekmez (boyut <6 mm)",
        actions: ["Rutin izlem önerilmez; solid bileşen büyürse yeniden değerlendir."],
        note: base.note + multipleNote,
      };
    }
    if (solid >= 8) {
      return {
        ...base,
        followUpMonths: 3,
        followUpLabel: "3 ay kontrol; solid bileşen ≥8 mm → ileri değerlendirme",
        actions: [
          "3 ay kontrol BT veya doğrudan PET/BT.",
          "Solid bileşen ≥8 mm: doku örneklemesi / rezeksiyon konsültasyonu.",
        ],
        note: base.note + multipleNote,
      };
    }
    return {
      ...base,
      followUpMonths: 3,
      followUpLabel: "3–6 ay, sonra 5 yıla kadar yılda bir",
      actions: [
        "3–6 ay kontrol BT.",
        "Kalıcı ve solid bileşen <6 mm ise 5 yıla kadar yılda bir izlem.",
        "Solid bileşen ≥6 mm'ye çıkarsa PET/BT veya biyopsi değerlendir.",
      ],
      note: base.note + multipleNote,
    };
  }

  // Solid
  if (d < 6) {
    return risk === "yuksek"
      ? {
          ...base,
          followUpMonths: 12,
          followUpLabel: "Rutin izlem gerekmez; yüksek riskte 12 ay düşünülebilir",
          actions: ["Yüksek riskli hastada 12 ay kontrol BT düşünülebilir."],
          note: base.note + multipleNote,
        }
      : {
          ...base,
          followUpMonths: null,
          followUpLabel: "Rutin izlem gerekmez",
          actions: ["Rutin izlem önerilmez."],
          note: base.note + multipleNote,
        };
  }
  if (d <= 8) {
    return {
      ...base,
      followUpMonths: 6,
      followUpLabel:
        risk === "yuksek" ? "6–12 ay, sonra 18–24 ay" : "6–12 ay; gerekirse 18–24 ay",
      actions: [
        "6–12 ay arasında kontrol BT.",
        "Stabilse 18–24 ay arasında bir kontrol daha düşünülebilir.",
      ],
      note: base.note + multipleNote,
    };
  }
  return {
    ...base,
    followUpMonths: 3,
    followUpLabel: "3 ay kontrol; PET/BT ve/veya biyopsi değerlendir",
    actions: [
      "3 ay kontrol BT düşünülebilir.",
      "PET/BT ve/veya doku örneklemesi değerlendir.",
      "Morfoloji (spikülasyon, plevral çekinti) ve klinik risk hekim değerlendirmesinde.",
    ],
    note: base.note + multipleNote,
  };
}

/**
 * Bağlama göre öneri üretir.
 *
 * `tarama` bağlamında Lung-RADS v2022 **özet** eşikleri kullanılır (paneldeki
 * kategori hesabıyla aynı kaynak); `insidental` bağlamında Fleischner 2017.
 */
export function followUpRecommendation(
  input: FollowUpInput,
  context: NoduleContext = "insidental",
): FollowUpResult {
  if (context === "tarama") {
    // /lib/lungrads ile döngüsel import olmaması için eşikler burada yalnız
    // yönlendirme amaçlı özetlenir; asıl kategori hesabı `lungrads.ts`'tedir.
    return {
      context,
      framework: "Lung-RADS v2022 (tarama, özet)",
      followUpMonths: null,
      followUpLabel: "Lung-RADS kategori özeti panelde hesaplanır",
      actions: [
        "Tarama bağlamında kategoriyi Lung-RADS v2022 tablosuna göre belirle.",
        "Rastlantısal nodüllerde Fleischner 2017 bağlamını seç.",
      ],
      note: "Tarama bağlamında Lung-RADS kullanılır; kategori ve izlem aralığı paneldeki özet hesaptan okunur.",
      caution: "Lung-RADS tarama programı dışındaki hastalara uygulanmaz.",
    };
  }
  return fleischner(input);
}
