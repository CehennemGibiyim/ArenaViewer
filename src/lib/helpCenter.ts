/**
 * Bağlamsal yardım merkezi (`help-center-live`) — çözümleme katmanı.
 *
 * Amaç: "bu düğme ne yapar?" sorusuna ekranın **kendisinden** yerinde yanıt.
 * Bugüne kadar içerik üç yerdeydi (/resimlianlatim, /yardim, MENU_KILAVUZU) ve
 * hiçbiri ağın kendisinden bağlamsal açılmıyordu; araç çubuğundaki tek `?`
 * düğmesi sabit bir bölüme gidiyordu.
 *
 * Katmanlar:
 *  - `helpEntries.ts` — kayıtlar (veri, bağımlılıksız),
 *  - bu dosya — kılavuz bölümü/adım çözümlemesi, arama ve panel metinleri.
 *
 * Tasarım kararları (dürüst sınırlar dahil):
 *  - **Tek veri kaynağı**: her kayıt kararlı bir `helpId` taşır ve kılavuzun
 *    **var olan** bir bölümüne (`GUIDE_SECTIONS`), o bölümdeki bir adıma
 *    (`where` metni) ya da menü kılavuzundaki bölgeye bağlanır. Bağlantı
 *    hedefi uydurulmaz: `tests/help-center.test.ts` çapaların sayfada
 *    gerçekten basıldığını, bölüm/adım/bölge referanslarının diskte
 *    karşılığını bulduğunu denetler.
 *  - **Statik demoda çalışır**: içerik TS sabitidir (API/DB yok), bağlantılar
 *    göreli ve `NEXT_PUBLIC_BASE_PATH` ön ekini korur.
 *  - **Ağır iş yapmaz**: panel yalnız kayıtları süzer; düğme envanterini
 *    dolaşmaz. Envanter (`guide-coverage` testi) ayrı kuraldır.
 *  - Otomatik "her düğmeye ipucu" üretilmez: yanlış kılavuza götüren bir
 *    yardım, hiç yardım olmamasından kötüdür.
 */
import { GUIDE_SECTIONS, helpAnchor, stepAnchor, type GuideSection } from "./guideStory";
import { HELP_ENTRIES, helpEntry } from "./helpEntries";

// Adım çapası biçimi tek yerde (`guideStory.ts`); dışa aktarım korunur.
export { helpAnchor, stepAnchor };
// Dışa aktarım **liste hâlinde** yapılır: `export *` CJS derlemesinde
// `__exportStar` üretir ve modül yüklenirken `helpEntries.ts`in döngüsel
// (guideStory → helpCenter) içe aktarımında "Cannot access before
// initialization" hatasına yol açar. Adlandırılmış liste bunu engeller.
export {
  HELP_AREAS, HELP_AREA_LABELS, HELP_ENTRIES, HELP_PANEL_TEXT, TOOL_HINTS, TOOL_HELP_ENTRIES,
  ADMIN_TAB_HELP_ENTRIES, PAGE_HELP_ENTRIES,
  helpEntry, searchHelp, toolSelection, panelTabSelection, primarySelection,
  type HelpArea, type HelpEntry, type HelpTarget, type HelpSearchHit, type HelpSearchOptions,
  type HelpSelection, type PanelTab,
  PANEL_TABS, PANEL_TAB_HELP_ENTRIES,
} from "./helpEntries";

/** Kimliği doğrulanmış kaydın resimli anlatım adresi (alt yol korunur). */
export function helpEntryHref(id: string, base = ""): string {
  const e = helpEntry(id);
  if (!e) return `${base}/resimlianlatim`;
  return `${base}/resimlianlatim#${helpAnchor(e.target.section)}`;
}

/**
 * Adım çapası: kılavuz sayfası her adımı `adim-<bölüm>-<sıra>` ile işaretler;
 * kayıt bir adım başlığı taşıyorsa o adıma, taşımıyorsa bölüm başına gidilir.
 * Sıra numarası başlıktan **içerikten** türetilir (elle yazılmaz), böylece
 * adım sırası değişince bağlantı kendiliğinden doğru kalır.
 */
export function helpStepHref(id: string, base = ""): string {
  const e = helpEntry(id);
  if (!e) return `${base}/resimlianlatim`;
  const section = helpSection(e.target.section);
  const idx = e.target.step && section ? section.steps.findIndex((s) => s.title === e.target.step) : -1;
  if (idx < 0) return `${base}/resimlianlatim#${helpAnchor(e.target.section)}`;
  return `${base}/resimlianlatim#${stepAnchor(e.target.section, idx)}`;
}

export function helpSection(sectionId: string): GuideSection | undefined {
  return GUIDE_SECTIONS.find((s) => s.id === sectionId);
}
