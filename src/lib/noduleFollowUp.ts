/**
 * Nodül takip önerisi güvenlik durdurması. Önceki Fleischner özeti eksik
 * bileşeni sıfır, bilinmeyen riski düşük sayabiliyordu ve uygunluk bağlamını
 * doğrulamıyordu. Hiçbir bağlamda otomatik takip kararı üretilmez.
 */
import type { NoduleKind } from "./lungrads";

export type NoduleContext = "tarama" | "insidental";
export type NoduleRisk = "dusuk" | "yuksek";

/** Eski çağıranların girdi sözleşmesi; bu değerlerden tavsiye üretilmez. */
export interface FollowUpInput {
  kind: NoduleKind;
  diameterMm: number;
  solidMm?: number;
  risk?: NoduleRisk;
  multiple?: boolean;
}

export interface FollowUpResult {
  context: NoduleContext;
  framework: string;
  /** null = değerlendirilmedi; takip gerekmediği anlamına gelmez. */
  followUpMonths: null;
  followUpLabel: string;
  actions: string[];
  note: string;
  caution: string | null;
}

/** Rutin takip gerekip gerekmediğine dair sonuç veya işlem önerisi vermez. */
export function followUpRecommendation(
  _input: FollowUpInput,
  context: NoduleContext = "insidental",
): FollowUpResult {
  return {
    context,
    framework: context === "tarama" ? "Lung-RADS (tarama)" : "Fleischner (rastlantısal nodül)",
    followUpMonths: null,
    followUpLabel: "Değerlendirilmedi — otomatik öneri kapalı",
    actions: [],
    note: "Güvenlik incelemesi nedeniyle otomatik kategori, izlem aralığı ve işlem önerisi üretilmez.",
    caution: "Bu durum izlem gerekmediği anlamına gelmez; yetkili uzman güncel kılavuzu ve klinik bağlamı değerlendirmelidir.",
  };
}
