/**
 * Rapor cümlesi → bulgu → ölçüm birleştirmesi (r-link, SR ayağı).
 *
 * Neden: Cümle–bulgu bağları rapora kalıcı yazılıyordu (`reportLinks.ts`) ama
 * TID 1500 SR çıktısında yoktu; PACS'teki SR'ı açan izleyici hangi cümlenin
 * hangi ölçümden geldiğini göremiyordu. Bu modül, aynı kesitteki (SOP Instance
 * UID ya da kesit indeksi birebir eşleşen) ölçüm gruplarına bağlı cümleleri
 * ekler. Eşleştirme **birebirdir**: etiket benzerliğiyle tahmin yapılmaz;
 * eşleşmeyen bulgulu cümle sayacı döner, çağıran bunu kullanıcıya söyler.
 *
 * Ölçümü olmayan bulgu (r-link devamı): o bulgunun cümleleri, düzmece bir
 * ölçüm grubu UYDURMAK yerine, bulgunun kendi grubuna (`SrFindingGroup`)
 * yazılır; SR yazıcısı bunu ayrı özel-şema konteynerde taşır (bkz. sr1500).
 * Yine de "dropped" sayılanlar yalnız bulgusu bulunamayan/boş cümlelerdir.
 */
import type { Measurement, SrFindingGroup } from "./sr1500";
import { targetSlice, type LinkedSentence, type LinkTarget } from "./sentenceLinks";

export interface AttachReportSentencesResult {
  measurements: Measurement[];
  /** Sayısal ölçümü olmayan bulguların cümle grupları (SR'de ayrı bölüm) */
  findingGroups: SrFindingGroup[];
  /** Ölçüm gruplarına en az bir cümlesi yazılan cümle sayısı */
  attachedSentences: number;
  /** Ölçümsüz bulgu gruplarına yazılan cümle sayısı */
  findingSentences: number;
  /** Bulgusu bulunamayan (ya da boş) cümle sayısı */
  droppedSentences: number;
}

const normText = (t: string) => (t ?? "").replace(/\s+/g, " ").trim();

interface FindingAcc {
  findingId: string;
  label: string;
  sliceIndex: number | null;
  order: number;
  sentences: string[];
}

/**
 * Bağlı cümleleri ölçümlere ekler (`Measurement.sentences`); ölçümü olmayan
 * bulgular için bulgu gruplarına toplar. Aynı anotasyonun türev ölçümleri
 * (`#cap`, `#vol`…) arasından ana ölçüm seçilir; cümle her türevde
 * tekrarlanmaz. Girdi nesneleri değiştirilmez.
 */
export function attachReportSentences(
  measurements: readonly Measurement[],
  links: readonly LinkedSentence[],
  findings: readonly LinkTarget[],
  opts: { sopUids?: readonly string[]; seriesUid?: string; sopClassUid?: string } = {},
): AttachReportSentencesResult {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const orderOf = new Map(findings.map((f, i) => [f.id, i]));
  const additions = new Map<string, string[]>();
  const findingAcc = new Map<string, FindingAcc>();
  let attachedSentences = 0;
  let findingSentences = 0;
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
    if (!matched.length) {
      // Ölçümü olmayan bulgu: cümle, bulgunun kendi SR grubuna gider
      // (uydurma ölçüm yok, komşu kesit ölçümüne de iliştirilmez).
      const acc = findingAcc.get(finding.id) ?? {
        findingId: finding.id,
        label: finding.label ?? "",
        sliceIndex,
        order: orderOf.get(finding.id) ?? 0,
        sentences: [] as string[],
      };
      if (!acc.sentences.includes(text)) acc.sentences.push(text);
      findingAcc.set(finding.id, acc);
      findingSentences++;
      continue;
    }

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

  // Bulgu grupları: kesit sırası (kesitsizler sonda), sonra bulgu listesi sırası.
  const findingGroups: SrFindingGroup[] = [...findingAcc.values()]
    .sort((a, b) =>
      (a.sliceIndex ?? Number.POSITIVE_INFINITY) - (b.sliceIndex ?? Number.POSITIVE_INFINITY)
      || a.order - b.order)
    .map((acc) => {
      const sopUid = acc.sliceIndex !== null ? opts.sopUids?.[acc.sliceIndex] : undefined;
      const image = sopUid && opts.seriesUid && opts.sopClassUid
        ? { seriesUid: opts.seriesUid, sopClassUid: opts.sopClassUid, sopUid }
        : undefined;
      return {
        findingId: acc.findingId,
        label: acc.label.trim() || "Bulgu",
        sentences: acc.sentences,
        ...(image ? { image } : {}),
      };
    });

  return { measurements: out, findingGroups, attachedSentences, findingSentences, droppedSentences };
}
