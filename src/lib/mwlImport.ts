/**
 * MWL otomatik sipariş çekme — saf plan çekirdeği (e-hl7-mwl).
 *
 * Liste görüntüsünden farkı: bu çekirdek hangi MWL öğelerinin çalışma
 * listesine İŞLENECEĞİNE karar verir. Kararlar görünür ve sınırlıdır:
 *  - iptal edilmiş öğe işlenmez ("iptal");
 *  - siparişe çevrilemeyen (kimlik/istek kimliği yok) öğe işlenmez ("gecersiz-kayit");
 *  - erişim numarası zaten kayıtlıysa tekrar işlenmez ("zaten-var") — idempotentlik;
 *  - aynı erişim grubu içinde çift kez gelirse ikinci kopya işlenmez ("grup-ici-cift");
 *  - tur başına üst sınır aşılırsa kalanlar sonraki tura kalır ("sinir-asimi") — sessiz kırpma yok, her öğe bir gerekçeyle raporlanır.
 *
 * Tamamlanmış (COMPLETED) öğe de işlenir: aynı gün bitmiş incelemede bile
 * çalışma kabuğu PACS sonuçlarını açmak için gereklidir; çift koruması
 * erişim numarası üzerindedir. Gerçek yazım (upsertStudy) bu çekirdeğin
 * dışındadır; sunucu tarafı `src/lib/server/mwlSweep.ts` bunu çağırır.
 */
import { mwlToOrder, type MwlItem } from "./mwl";

export type MwlOrder = NonNullable<ReturnType<typeof mwlToOrder>>;

export type MwlSkipReason = "iptal" | "gecersiz-kayit" | "zaten-var" | "grup-ici-cift" | "sinir-asimi";

export const MWL_IMPORT_MAX_PER_SWEEP = 200;

export interface MwlImportPlan {
  toImport: MwlOrder[];
  skipped: { accession: string; reason: MwlSkipReason }[];
}

export function planMwlImport(
  items: readonly MwlItem[],
  existingAccessions: ReadonlySet<string>,
  opts: { limit?: number } = {},
): MwlImportPlan {
  const limit = Number.isFinite(opts.limit)
    ? Math.max(0, Math.floor(opts.limit as number))
    : MWL_IMPORT_MAX_PER_SWEEP;
  const toImport: MwlOrder[] = [];
  const skipped: MwlImportPlan["skipped"] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const label = item.accession || item.stepId || "";
    if (item.status === "CANCELLED") {
      skipped.push({ accession: label, reason: "iptal" });
      continue;
    }
    const order = mwlToOrder(item);
    if (!order) {
      skipped.push({ accession: label, reason: "gecersiz-kayit" });
      continue;
    }
    if (existingAccessions.has(order.accessionNumber)) {
      skipped.push({ accession: order.accessionNumber, reason: "zaten-var" });
      continue;
    }
    if (seen.has(order.accessionNumber)) {
      skipped.push({ accession: order.accessionNumber, reason: "grup-ici-cift" });
      continue;
    }
    if (toImport.length >= limit) {
      skipped.push({ accession: order.accessionNumber, reason: "sinir-asimi" });
      continue;
    }
    seen.add(order.accessionNumber);
    toImport.push(order);
  }
  return { toImport, skipped };
}

/** Atlanan öğelerin gerekçe bazında sayısı (denetim/yanıt özeti; değer içermez). */
export function countSkipped(
  skipped: readonly { reason: string }[],
  extra?: Readonly<Record<string, number>>,
): Record<string, number> {
  const out: Record<string, number> = { ...(extra ?? {}) };
  for (const s of skipped) out[s.reason] = (out[s.reason] ?? 0) + 1;
  return out;
}
