/**
 * Cümle → bulgu bağlarının **rapora yazılması** (r-link kalanı).
 *
 * Neden: bağlar yalnız ekranda anlık hesaplanıyordu. Rapor kaydedilince hangi
 * cümlenin hangi bulguya/kesite bağlandığı kayboluyor; hekimin **elle düzelttiği**
 * bağ yeniden açılışta siliniyordu. Artık bağ anlık görüntüsü `reports` satırında
 * saklanır ve elle düzeltmeler yeniden uygulanır.
 *
 * Sözleşme:
 *  - **Otomatik** bağlar her açılışta metinden yeniden hesaplanır (metin
 *    değişirse bayat bağ gösterilmez); kalıcı kayıt kanıt/denetim içindir.
 *  - **Elle** bağlar (`manual: true`) metni aynı kalan cümleye yeniden uygulanır;
 *    cümle metni değiştiyse düşer (yanlış bulguya sessizce bağlanmaz).
 *  - Cümle metni kişisel veri içerebilir; bu yüzden denetime **içerik** değil
 *    sayaç yazılır. Satırdaki metin raporun kendi alanıyla aynı korumaya tabidir.
 *  - Sınırlar: en çok 200 cümle, cümle metni en çok 400 karakter, `findingId`
 *    yalnız raporda gerçekten var olan bulgular.
 */
import { linkSentences, targetSlice, type LinkedSentence, type LinkTarget } from "./sentenceLinks";

export const REPORT_LINKS_MAX = 200;
export const REPORT_LINK_TEXT_MAX = 400;
export const REPORT_LINK_TARGETS = ["kesit", "etiket", "elle", null] as const;

export interface StoredReportLink {
  index: number;
  text: string;
  findingId: string | null;
  sliceNumber: number | null;
  matchedBy: "kesit" | "etiket" | "elle" | null;
  manual: boolean;
}

/** Cümle kimliği: boşluklar sadeleştirilmiş hâli (index kaymasına dayanmaz). */
export function sentenceKey(text: string): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Kayıtlı/gelen bağ dizisini doğrular. Geçersiz ögeler **atılır** (uydurma bağ
 * yazılmaz); `findingIds` verilirse raporda olmayan bulguya bağ `null`'a düşer.
 */
export function sanitizeReportLinks(
  raw: unknown,
  opts: { findingIds?: Set<string>; max?: number } = {},
): StoredReportLink[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredReportLink[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (out.length >= (opts.max ?? REPORT_LINKS_MAX)) break;
    if (!isObj(item)) continue;
    const index = typeof item.index === "number" && Number.isInteger(item.index) && item.index >= 0 ? item.index : null;
    const text = typeof item.text === "string" ? item.text.trim().slice(0, REPORT_LINK_TEXT_MAX) : "";
    if (index === null || !text || seen.has(index)) continue;
    let findingId = typeof item.findingId === "string" && item.findingId.trim() ? item.findingId.trim().slice(0, 100) : null;
    const sliceRaw = item.sliceNumber;
    const sliceNumber = typeof sliceRaw === "number" && Number.isInteger(sliceRaw) && sliceRaw > 0 && sliceRaw < 10_000 ? sliceRaw : null;
    let matchedBy: StoredReportLink["matchedBy"] = (REPORT_LINK_TARGETS as readonly unknown[]).includes(item.matchedBy)
      ? (item.matchedBy as StoredReportLink["matchedBy"])
      : null;
    // Elle bağ yalnız gerçek bir bulguya olur; otomatik bağ bulgusuz olabilir (yalnız kesit).
    if (findingId && opts.findingIds && !opts.findingIds.has(findingId)) {
      findingId = null;
      matchedBy = null;
    }
    if (findingId && matchedBy === null) matchedBy = "elle";
    seen.add(index);
    out.push({ index, text, findingId, sliceNumber, matchedBy, manual: item.manual === true || matchedBy === "elle" });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Ekrandaki bağları kalıcı biçime çevirir. */
export function buildLinkSnapshot(links: LinkedSentence[]): StoredReportLink[] {
  return sanitizeReportLinks(
    links.map((l) => ({
      index: l.index, text: l.text, findingId: l.findingId, sliceNumber: l.sliceNumber,
      matchedBy: l.matchedBy, manual: l.manual === true,
    })),
  );
}

/**
 * Elle düzeltmeleri otomatik bağlara uygular. Yalnız **metni aynı kalan** cümle
 * eşleşir; hedef bulgu artık yoksa otomatik bağ korunur (sessiz yanlış bağ yok).
 * `findingId: null` olan elle kayıt «bağ yok» kararıdır ve otomatik bağı susturur.
 */
export function applyManualLinks(
  auto: LinkedSentence[],
  stored: StoredReportLink[],
  findings: LinkTarget[],
): { links: LinkedSentence[]; applied: number; dropped: number } {
  // `findingId: null` elle "bağ yok" demektir — otomatik bağı susturur.
  const manual = stored.filter((l) => l.manual);
  let applied = 0;
  let dropped = 0;
  const links = auto.map((l) => {
    const hit = manual.find((m) => sentenceKey(m.text) === sentenceKey(l.text));
    if (!hit) return { ...l, manual: false };
    if (hit.findingId === null) {
      applied++;
      return { ...l, findingId: null, sliceNumber: null, matchedBy: null, manual: true };
    }
    const target = findings.find((f) => f.id === hit.findingId);
    if (!target) { dropped++; return { ...l, manual: false }; }
    applied++;
    return { ...l, findingId: target.id, sliceNumber: targetSlice(target), matchedBy: "elle" as const, manual: true };
  });
  return { links, applied, dropped };
}

/** Tek cümle için elle bağ kurar/kaldırır (arayüz düzenlemesi). */
export function relinkSentence(
  links: LinkedSentence[],
  index: number,
  findingId: string | null,
  findings: LinkTarget[],
): LinkedSentence[] {
  const target = findingId ? findings.find((f) => f.id === findingId) ?? null : null;
  return links.map((l) => {
    if (l.index !== index) return l;
    if (!target) return { ...l, findingId: null, matchedBy: null, manual: true };
    return { ...l, findingId: target.id, sliceNumber: targetSlice(target), matchedBy: "elle", manual: true };
  });
}

/** Bir tur için bağ istatistiği (denetim/arayüz; hasta kimliği yok). */
export function linkStats(links: LinkedSentence[]): { total: number; linked: number; manual: number; unmatched: number } {
  const total = links.length;
  const linked = links.filter((l) => l.findingId !== null).length;
  const manual = links.filter((l) => l.manual === true).length;
  return { total, linked, manual, unmatched: total - linked };
}

/**
 * Rapor açılışı: otomatik bağlar yeniden hesaplanır, elle düzeltmeler uygulanır.
 * `storedSnapshot` yalnız «kayıtlı bağ» bilgisi için sayılır (bayat otomatik bağ
 * gösterilmez).
 */
export function resolveReportLinks(
  text: string,
  findings: LinkTarget[],
  stored: StoredReportLink[],
): { links: LinkedSentence[]; appliedManual: number; droppedManual: number; storedSnapshot: number } {
  const auto = linkSentences(text ?? "", findings);
  const { links, applied, dropped } = applyManualLinks(auto, stored, findings);
  return { links, appliedManual: applied, droppedManual: dropped, storedSnapshot: stored.length };
}
