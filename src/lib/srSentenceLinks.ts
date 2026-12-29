/**
 * Rapor cümlesi → bulgu → ölçüm birleştirmesi (r-link, SR ayağı).
 *
 * Neden: Cümle–bulgu bağları rapora kalıcı yazılıyordu (`reportLinks.ts`) ama
 * TID 1500 SR çıktısında yoktu; PACS'teki SR'ı açan izleyici hangi cümlenin
 * hangi ölçümden geldiğini göremiyordu. Bu modül, aynı kesitteki (SOP Instance
 * UID ya da kesit indeksi birebir eşleşen) ölçüm gruplarına bağlı cümleleri
 * ekler. Eşleştirme **birebirdir**: etiket benzerliğiyle tahmin yapılmaz;
 * eşleşmeyen bulgulu cümle sayacı döner, çağıran bunu kullanıcıya söyler.
 */
import type { Measurement } from "./sr1500";
import { targetSlice, type LinkedSentence, type LinkTarget } from "./sentenceLinks";

export interface AttachReportSentencesResult {
  measurements: Measurement[];
  /** Ölçüm gruplarına en az bir cümlesi yazılan cümle sayısı */
  attachedSentences: number;
  /** Bulgusu olan ama eşleşen ölçümü bulunamayan cümle sayısı */
  droppedSentences: number;
}

const normText = (t: string) => (t ?? "").replace(/\s+/g, " ").trim();

/**
 * Bağlı cümleleri ölçümlere ekler (`Measurement.sentences`).
 * Aynı anotasyonun türev ölçümleri (`#cap`, `#vol`…) arasından ana ölçüm
 * seçilir; cümle her türevde tekrarlanmaz. Girdi nesneleri değiştirilmez.
 */
export function attachReportSentences(
  measurements: readonly Measurement[],
  links: readonly LinkedSentence[],
  findings: readonly LinkTarget[],
  opts: { sopUids?: readonly string[] } = {},
): AttachReportSentencesResult {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const additions = new Map<string, string[]>();
  let attachedSentences = 0;
  let droppedSentences = 0;

  for (const link of links) {
    if (!link.findingId) continue;
    const finding = byId.get(link.findingId);
    const text = normText(link.text);
    if (!finding || !text) { droppedSentences++; continue; }

    const sliceNumber = targetSlice(finding) ?? link.sliceNumber;
    const sliceIndex = typeof finding.sliceIndex === "number"
      ? finding.sliceIndex
      : sliceNumber !== null && sliceNumber !== undefined ? sliceNumber - 1 : null;
    const sopUid = sliceIndex !== null ? opts.sopUids?.[sliceIndex] : undefined;

    let matched = sopUid
      ? measurements.filter((m) => m.image?.sopUid === sopUid)
      : [];
    if (!matched.length && sliceIndex !== null) {
      matched = measurements.filter((m) => m.slice === sliceIndex);
    }
    if (!matched.length) { droppedSentences++; continue; }

    const mains = matched.filter((m) => !m.trackingId.includes("#"));
    const chosen = mains.length ? mains : matched.slice(0, 1);
    for (const m of chosen) {
      const list = additions.get(m.trackingId) ?? [];
      if (!list.includes(text)) list.push(text);
      additions.set(m.trackingId, list);
    }
    attachedSentences++;
  }

  const out = measurements.map((m) => {
    const add = additions.get(m.trackingId);
    if (!add?.length) return m;
    return { ...m, sentences: [...new Set([...(m.sentences ?? []), ...add])] };
  });
  return { measurements: out, attachedSentences, droppedSentences };
}
