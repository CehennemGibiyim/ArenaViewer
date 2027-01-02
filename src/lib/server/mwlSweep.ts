/**
 * MWL otomatik sipariş çekme turu (e-hl7-mwl) — bağımlılık enjeksiyonlu çekirdek.
 *
 * Akış: MWL öğelerini çek → saf plan (`planMwlImport`) → işlenecekleri tek tek yaz.
 * Tek öğenin yazım hatası turu düşürmez; "yazma-hatasi" olarak sayılır ve
 * sonraki turlarda yeniden denenebilir (idempotent plan: zaten-var elenir).
 * Sonuç yalnız sayaçlar taşır — erişim numaraları ve hasta verisi dönmez.
 */
import type { MwlItem } from "@/lib/mwl";
import {
  countSkipped, planMwlImport, MWL_IMPORT_MAX_PER_SWEEP, type MwlOrder,
} from "@/lib/mwlImport";

export interface MwlSweepDeps {
  fetchItems(q: { date: string; modality: string; stationAe: string; limit: number }): Promise<MwlItem[]>;
  existingAccessions(org: string): Promise<ReadonlySet<string>>;
  importOne(order: MwlOrder, org: string): Promise<{ created: boolean }>;
}

export interface MwlSweepResult {
  fetched: number;
  planned: number;
  imported: number;
  created: number;
  updated: number;
  skipped: Record<string, number>;
  dryRun: boolean;
}

export async function runMwlImportSweep(
  deps: MwlSweepDeps,
  opts: {
    org: string;
    date?: string;
    modality?: string;
    stationAe?: string;
    dryRun?: boolean;
    /** Çekim üst sınırı (kaynak liste); işleme üst sınırı ayrıca `importLimit`. */
    fetchLimit?: number;
    importLimit?: number;
  },
): Promise<MwlSweepResult> {
  const dryRun = opts.dryRun === true;
  const items = await deps.fetchItems({
    date: opts.date ?? "",
    modality: opts.modality ?? "",
    stationAe: opts.stationAe ?? "",
    limit: opts.fetchLimit ?? 500,
  });
  const existing = await deps.existingAccessions(opts.org);
  const plan = planMwlImport(items, existing, {
    limit: opts.importLimit ?? MWL_IMPORT_MAX_PER_SWEEP,
  });
  const skipped = countSkipped(plan.skipped);
  let imported = 0;
  let created = 0;
  let updated = 0;
  if (!dryRun) {
    for (const order of plan.toImport) {
      try {
        const r = await deps.importOne(order, opts.org);
        imported++;
        if (r.created) created++;
        else updated++;
      } catch {
        skipped["yazma-hatasi"] = (skipped["yazma-hatasi"] ?? 0) + 1;
      }
    }
  }
  return {
    fetched: items.length,
    planned: plan.toImport.length,
    imported,
    created,
    updated,
    skipped,
    dryRun,
  };
}
