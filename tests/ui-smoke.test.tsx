/**
 * m-seg / v-multimon: bileşen düzeyi duman testi (sunucu tarafı render).
 *
 * Amaç gerçek tarayıcı E2E'sinin yerini almak değil; hook sırası, koşullu hook
 * ve render-time çökme gibi hataları (ekran açılmadan) yakalamak. Etkileşim
 * mantığı `tests/seg.test.ts`, `tests/mirror.test.ts`, `tests/gestures.test.ts`
 * içinde saf fonksiyonlarla doğrulanır.
 */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MirrorView from "../src/components/MirrorView";
import KneeDicomExportNotice from "../src/components/KneeDicomExportNotice";
import KneeSegPanel from "../src/components/KneeSegPanel";
import RefPanel from "../src/components/RefPanel";
import CurvedMprPanel from "../src/components/CurvedMprPanel";
import SegEditor from "../src/components/SegEditor";
import NoduleTracker from "../src/components/NoduleTracker";
import MeasureHistoryPanel from "../src/components/MeasureHistoryPanel";
import LungQuantPanel from "../src/components/LungQuantPanel";
import NuclearPanel from "../src/components/NuclearPanel";
import TicPanel from "../src/components/TicPanel";
import PatientLetterModal from "../src/components/PatientLetterModal";
import GapAnalysis from "../src/components/GapAnalysis";
import StructuredScorePanel from "../src/components/StructuredScorePanel";
import CalciumPanel from "../src/components/CalciumPanel";
import IndicationCatalogPanel from "../src/components/IndicationCatalogPanel";
import LayoutPicker from "../src/components/LayoutPicker";
import type { SeriesData } from "../src/lib/types";

const kneeExport = renderToStaticMarkup(<KneeDicomExportNotice />);
assert.equal((kneeExport.match(/<button[^>]*disabled=""/g) ?? []).length, 4, "diz SEG/RTSTRUCT indirme ve PACS düğmeleri kapalı");
for (const label of ["SEG indir", "RTSTRUCT indir", "SEG → PACS", "RTSTRUCT → PACS"]) assert.ok(kneeExport.includes(label), `kapalı diz seçeneği bildirilmeli: ${label}`);
assert.ok(kneeExport.includes("geometrisi doğrulanmadığı"), "diz dışa aktarımının kapalı olma nedeni açıklanır");
console.log("PASS diz dışa aktarım seçenekleri devre dışı render edilir.");

const mirror = renderToStaticMarkup(<MirrorView />);
assert.ok(mirror.includes("İKİNCİ EKRAN"), "ikinci ekran başlığı render edilir");
assert.ok(mirror.includes("yayın bekleniyor"), "yayın gelmeden bekleme durumu gösterilir");
assert.ok(!mirror.includes("Kesit 1"), "veri yokken sahte kesit etiketi yazılmaz");
console.log("PASS ikinci ekran: boş durum çökmeden render edilir.");

// i-mobile: kaydırmalı düzen seçici SSR'da çökmeden 8 radyo düğmesi üretir;
// seçili düzen `aria-checked` ile bildirilir (etkileşim testi: display-scale.test.ts).
const pickerHtml = renderToStaticMarkup(<LayoutPicker value="2x2" onChange={() => {}} />);
assert.ok(pickerHtml.includes('role="radiogroup"'), "düzen seçici radyo grubu olarak render edilir");
assert.equal((pickerHtml.match(/role="radio"/g) ?? []).length, 8, "sekiz düzen düğmesi basılır");
assert.ok(pickerHtml.includes('aria-checked="true"'), "seçili düzen işaretlenir");
assert.ok(pickerHtml.includes('aria-label="2×2 — 4 panel"'), "düzen düğmesi panel sayısını bildirir");
console.log("PASS i-mobile: kaydırmalı düzen seçici SSR'da çökmeden render edilir.");

const series = {
  id: "test-1", modality: "CT", description: "Beyin BT", bodyPart: "BEYİN",
  patientName: "TEST", patientId: "T1", patientAge: "040Y", patientSex: "O",
  studyDate: "20260101", institution: "TEST", studyUid: "1.2.3",
  width: 4, height: 4, pixelSpacing: 0.5, sliceThickness: 1,
  slices: [new Float32Array(16), new Float32Array(16)],
} as unknown as SeriesData;

// SSR yalnız ilk/bekleyen görünümü sınar, çıkarım veya etkileşim testi değildir.
const kneePanel = renderToStaticMarkup(<KneeSegPanel series={{ ...series, modality: "MR" }} onClose={() => {}} />);
assert.ok(kneePanel.includes("çalışan model kimliği doğrulanmadı"), "diz paneli başlıkta kimlik sınırını gösterir");
assert.ok(!kneePanel.includes("cascade (MIT)"), "diz paneli doğrulanmamış lisansı çalışan modele atfetmez");
console.log("PASS diz paneli model kimliği sınırını belirtir.");

// v-compare: görünüm kilidi (zoom/pan paylaşımı) — referans paneli SSR'da
// paylaşılan zoom/pan ile çökmeden render edilir ve 1:1 sıfırlama düğmesi taşınır.
const prior = { ...series, id: "prior-1", description: "Önceki Toraks BT" } as unknown as SeriesData;
const ref = renderToStaticMarkup(
  <RefPanel
    allSeries={[series as unknown as SeriesData, prior]}
    seriesId="prior-1"
    onSeriesChange={() => {}}
    primary={series as unknown as SeriesData}
    primarySlice={0}
    syncSlice
    tool="wl"
    invert={false}
    rotation={0}
    flipH={false}
    flipV={false}
    onPrimarySlice={() => {}}
    label="Önceki tetkik"
    viewSync
    syncZoom={1.75}
    syncPan={{ x: 24, y: -12 }}
    onViewSync={() => {}}
  />
);
assert.ok(ref.includes("Önceki tetkik"), "referans paneli etiketi render edilir");
assert.ok(ref.includes("1:1"), "görünüm sıfırlama düğmesi render edilir");
assert.ok(ref.includes("senkron"), "paylaşılan kesit senkronu etiketi render edilir");
assert.ok(ref.includes("Oto"), "düğmesiz oto hizalama anahtarı render edilir");
assert.ok(ref.includes("Hizala"), "manuel yeniden hizalama düğmesi render edilir");
console.log("PASS referans paneli: görünüm kilidi ile SSR render edilir.");

// v-mpr: kavisli MPR — aksiyel önizleme + düzleştirme düğmeleri SSR'da çökmeden render edilir.
const curved = renderToStaticMarkup(
  <CurvedMprPanel series={series as unknown as SeriesData} wl={40} ww={80} invert={false} />
);
for (const marker of ["Kavisli MPR", "Düzleştir", "Son noktayı sil", "Yarım genişlik", "Kalın kesit", "Ölçüm olarak kaydet", "ÖLÇÜMLER", "hekim sorumluluğundadır"]) {
  assert.ok(curved.includes(marker), `kavisli MPR panelinde "${marker}" bulunmalı`);
}
assert.ok(curved.includes('data-testid="curved-src"') && curved.includes('data-testid="curved-out"'), "kaynak ve sonuç kanvasları işaretli render edilir");
console.log("PASS kavisli MPR: panel kabuk render edilir.");

const seg = renderToStaticMarkup(
  <SegEditor series={series} slice={0} wl={40} ww={80} invert={false} pxMm={0.5} onClose={() => {}} toast={() => {}} />
);
for (const marker of ["Segmentasyon editörü", "Fırça", "Silgi", "Eşik dolgusu", "Bölge büyüt", "Hacim", "Eksen:", "DICOM SEG indir", "RTSTRUCT indir"]) {
  assert.ok(seg.includes(marker), `editörde "${marker}" bulunmalı`);
}
assert.ok(seg.includes("0.00 mL"), "boş maskede hacim 0,00 mL");
assert.ok(seg.includes("hekim onayına tabidir") || seg.includes("Hacim piksel aralığına göredir"), "hacim uyarısı görünür");
assert.ok(seg.includes("1/2"), "kesit sayacı seri uzunluğunu gösterir");
console.log("PASS segmentasyon editörü: tüm araçlar ve hacim paneli render edilir.");

const empty = renderToStaticMarkup(
  <SegEditor series={null} slice={0} wl={40} ww={80} invert={false} pxMm={1} onClose={() => {}} toast={() => {}} />
);
assert.ok(empty.includes("önce bir görüntü serisi"), "seri yokken yönlendirme gösterilir");
console.log("PASS segmentasyon editörü: seri yokken güvenli boş durum.");

// a-track: nodül takibi — çalışmalar arası eşleştirme paneli SSR'da çökmeden render edilir.
const nod = renderToStaticMarkup(
  <NoduleTracker patientId="T1" patientName="TEST" studyDate="20260101" measurements={[]} onClose={() => {}} />
);
for (const marker of ["Nodül takibi", "Çalışmalar arası eşleştirme", "en az iki farklı tarihte ölçüm gerekir", "Lung-RADS", "CSV indir"]) {
  assert.ok(nod.includes(marker), `nodül takibinde "${marker}" bulunmalı`);
}
assert.ok(nod.includes('data-testid="cross-study-panel"'), "eşleştirme paneli işaretli render edilir");
assert.ok(nod.includes('role="dialog"') && nod.includes('aria-modal="true"'), "nodül takibi diyalog semantiği taşır (i-a11y)");
console.log("PASS nodül takibi: çalışmalar arası eşleştirme paneli boş durumda render edilir.");

// c-measure-history: sunucu ölçüm geçmişi paneli SSR'da çökmeden render edilir.
const hist = renderToStaticMarkup(<MeasureHistoryPanel patientId="T1" onClose={() => {}} />);
for (const marker of ["Ölçüm geçmişi · sunucu", "Hasta: T1", "Yükleniyor…", "CSV indir"]) {
  assert.ok(hist.includes(marker), `ölçüm geçmişinde "${marker}" bulunmalı`);
}
assert.ok(hist.includes('data-testid="measure-history-panel"'), "geçmiş paneli işaretli render edilir");
assert.ok(hist.includes('role="dialog"') && hist.includes('aria-modal="true"'), "ölçüm geçmişi diyalog semantiği taşır (i-a11y)");
console.log("PASS ölçüm geçmişi: sunucu paneli yükleme durumunda render edilir.");

// a-lungquant: akciğer kantitasyonu paneli SSR'da çökmeden render edilir.
const chest = { ...series, id: "chest-1", modality: "CT", description: "Toraks BT" } as unknown as SeriesData;
const lung = renderToStaticMarkup(<LungQuantPanel series={chest} onClose={() => {}} />);
for (const marker of ["Akciğer kantitasyonu · LAA-950", "Hesaplanıyor…", "Toraks BT"]) {
  assert.ok(lung.includes(marker), `akciğer panelinde "${marker}" bulunmalı`);
}
assert.ok(lung.includes('data-testid="lung-quant-panel"'), "akciğer paneli işaretli render edilir");
assert.ok(lung.includes('role="dialog"') && lung.includes('aria-modal="true"'), "akciğer paneli diyalog semantiği taşır (i-a11y)");
console.log("PASS akciğer kantitasyonu: panel hesaplama öncesi durumda render edilir.");

// a-nm: nükleer tıp paneli (SUV çarpanı yokken uyarı, TIC girişi) SSR'da render edilir.
const nuc = renderToStaticMarkup(<NuclearPanel series={chest} onClose={() => {}} />);
for (const marker of ["Nükleer tıp · MTV / SUV / TIC", "SUV çarpanı yok", "Zaman-aktivite eğrisi (TIC)", "yetersiz veri"]) {
  assert.ok(nuc.includes(marker), `nükleer panelde "${marker}" bulunmalı`);
}
assert.ok(nuc.includes('role="dialog"') && nuc.includes('aria-modal="true"'), "nükleer panel diyalog semantiği taşır");
console.log("PASS nükleer tıp: panel SUV çarpanı olmadan uyarıyla render edilir.");

// v-fusion: ROI tabanlı TIC paneli — ROI yokken yol gösteren boş durum render edilir.
const tic = renderToStaticMarkup(<TicPanel series={chest} all={[chest]} slice={0} annotations={[]} onClose={() => {}} />);
for (const marker of ["TIC · ROI zaman-yoğunluk eğrisi", "Bu kesitte ROI bulunamadı", "dikdörtgen", "elips", "poligon", "Series/Acquisition Time"]) {
  assert.ok(tic.includes(marker), `TIC panelinde "${marker}" bulunmalı`);
}
assert.ok(tic.includes('role="dialog"') && tic.includes('aria-modal="true"'), "TIC paneli diyalog semantiği taşır (i-a11y)");
console.log("PASS ROI TIC: panel ROI yokken yol gösteren durumla render edilir.");

// d-patient-letter: hasta mektubu paneli SSR'da render edilir (dil/düzey seçicileri + taslak kilidi).
const letterSource = {
  patientName: "TEST HASTA", studyDate: "20260214", modality: "CT", bodyPart: "TORAKS",
  findingsText: "Nodül izlendi.", impression: "Takip önerilir.", recommendation: "3 ay kontrol.",
  institution: "Test Hastanesi", approvedBy: "Dr Test", doctorTitle: "Radyoloji Uzmanı", approved: false,
};
const letter = renderToStaticMarkup(<PatientLetterModal source={letterSource} onClose={() => {}} />);
for (const marker of ["Hasta mektubu", "Türkçe", "sade dil", "Yazdır / PDF", "TASLAK"]) {
  assert.ok(letter.includes(marker), `hasta mektubunda "${marker}" bulunmalı`);
}
assert.ok(letter.includes('role="dialog"') && letter.includes('aria-modal="true"'), "hasta mektubu diyalog semantiği taşır");
assert.ok(letter.includes("disabled"), "onaysız raporda yazdırma kilitlidir");
console.log("PASS hasta mektubu: onaysız raporda taslak uyarısı ve kilitli yazdırma ile render edilir.");

// Kıyaslama tablosu: satır metinlerindeki **kalın** / `kod` işaretleri düz metin
// olarak basılmamalı (tablo okunmuyordu); güvenli React düğümlerine çevrilmeli.
const gap = renderToStaticMarkup(<GapAnalysis />);
assert.ok(gap.includes("<strong"), "kıyaslama satırlarında kalın metin biçimlenir");
assert.ok(gap.includes("<code"), "kıyaslama satırlarında kod (dosya yolu) biçimlenir");
assert.ok(!gap.includes("**Katı hizalama"), "ham markdown yıldızları ekrana basılmaz");
assert.ok(gap.includes("fusionDeform"), "v-fusion satırı elastik kayıt modülünü gösterir");
assert.ok(gap.includes("Durum endeksi"), "durum endeksi başlığı render edilir");
console.log("PASS kıyaslama tablosu: satır biçimlendirmesi (kalın/kod) ve elastik kayıt satırı SSR'da doğru.");

// a-mg: mamografi modunda BI-RADS sözlük yardımcısı skor panelinde gerçekten
// render edilir; tanımlayıcı alanları ve "rapora ekle" düğmesi SSR'da bulunur.
const mgPanel = renderToStaticMarkup(
  <StructuredScorePanel modality="MG" bodyPart="MEME" onApply={() => {}} onCreateTask={() => {}} />,
);
for (const m of ['data-testid="birads-lexicon"', "BI-RADS sözlüğü", "Konum", "Boyut (mm)", "Kalsifikasyon", "Kitle şekli", "Kenar", "Dansite", "aksiller lenfadenopati"]) {
  assert.ok(mgPanel.includes(m), `BI-RADS sözlük panelinde "${m}" bulunmalı`);
}
for (const c of ["BI-RADS 0", "BI-RADS 4A", "BI-RADS 4B", "BI-RADS 4C", "BI-RADS 6"]) {
  assert.ok(mgPanel.includes(c), `kategori seçeneği "${c}" bulunmalı`);
}
assert.ok(mgPanel.includes("rapora ekle"), "sözlük satırını rapora ekleme düğmesi render edilir");
assert.ok(mgPanel.includes("kategoriyi hekim seçer"), "kategori atanmadığı panelde yazılı olmalı");
console.log("PASS BI-RADS sözlüğü: mamografi modunda tanımlayıcı paneli ve kategori seçenekleri render edilir.");

// a-calcium: koroner kalsiyum paneli SSR'da çökmeden render edilir; eşik/ROI
// kontrolleri ve "model değil" sınırı görünür.
const calciumSeries = {
  id: "ct-cal", modality: "CT", description: "Kontrastsız kalp BT", bodyPart: "KALP",
  patientName: "TEST", patientId: "C1", patientAge: "055Y", patientSex: "E",
  studyDate: "20260214", institution: "TEST", studyUid: "1.2.3.4",
  width: 4, height: 4, pixelSpacing: 0.5, sliceThickness: 3,
  slices: [new Float32Array(16), new Float32Array(16)],
} as unknown as SeriesData;
const calcium = renderToStaticMarkup(
  <CalciumPanel series={calciumSeries} slice={0} onClose={() => {}} onAddToFindings={() => {}} />,
);
for (const m of ['data-testid="calcium-panel"', "Koroner kalsiyum · piksel taraması", "Yeniden tara", "≥130 HU", "en küçük odak 1 mm²", "Pikseller taranıyor…", "LAD (sol ön inen)", "ROI yok (tüm kesit)", "hekim doğrulaması gerekir"]) {
  assert.ok(calcium.includes(m), `kalsiyum panelinde "${m}" bulunmalı`);
}
assert.ok(calcium.includes('role="dialog"') && calcium.includes('aria-modal="true"'), "kalsiyum paneli diyalog semantiği taşır");
console.log("PASS koroner kalsiyum: piksel taraması paneli eşik/ROI kontrolleri ve sınır metniyle render edilir.");

// r-template: kurum endikasyon kataloğu yönetim ekranı SSR'da çökmeden render
// edilir; sınırlar ve "kurumun kendi etiketleri" uyarısı görünür.
const catalog = renderToStaticMarkup(<IndicationCatalogPanel onFlash={() => {}} />);
for (const m of ['data-testid="indication-catalog"', "Şablon endikasyonları · kurum kataloğu", "en fazla 200 giriş", "Gövde bölgesi (boş = genel)", "Henüz kurum endikasyonu yok", "RSNA RadReport/ACR seçim listesi", "+ Ekle"]) {
  assert.ok(catalog.includes(m), `endikasyon kataloğunda "${m}" bulunmalı`);
}
assert.ok(catalog.includes('data-testid="indication-catalog-summary"'), "katalog özeti alanı render edilir");
console.log("PASS endikasyon kataloğu: yönetim ekranı doğrulama/sınır metinleriyle render edilir.");

console.log("Tüm arayüz duman testleri geçti.");
