/**
 * Kıyaslama tablosu "bayat yama" (drift) testi.
 *
 * Neden: `src/lib/gapAnalysis.ts` iki katmanlıdır — `BASE_ITEMS` (satırlar) ve
 * `PATCHES` (sonradan güncellenen satırlar). `GAP_ITEMS` bunları birleştirir ve
 * **PATCHES kazanır**. Bir özellik `BASE_ITEMS` içinde güncellenip `PATCHES`
 * içindeki eski kısa metin bırakılırsa canlı sayfa eski metni gösterir; bu,
 * gerçekte var olan işi "yok" gibi gösteren sessiz bir hatadır (2026-11-25'te
 * v-fusion, f-pixel, r-dictate, t-validation, a-card, v-mip satırlarında oldu).
 *
 * Bu test:
 *  1. Bir yama, taban metni **budayamaz** (son metin taban metnin %60'ından kısa olamaz).
 *  2. Bilinen yanlış iddialar geri gelmemeli (özellik gerçekten koddayken "yok" demek).
 *  3. Sayaç/endeks, durum değerlerinden tutarlı üretilmeli.
 */
import { BASE_ITEMS, CANDIDATE_MODULES, GAP_ITEMS } from "../src/lib/gapAnalysis";
import { gapProgress } from "../src/lib/gapProgress";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

ok(GAP_ITEMS.length === 103, `tablo 103 madde taşır (${GAP_ITEMS.length})`);

// Aday kartları gerçek kısmi uygulamaları kod yok diye sunmamalı.
const candidates = new Map(CANDIDATE_MODULES.map((item) => [item.id, item]));
ok(candidates.size === CANDIDATE_MODULES.length, "aday kimlikleri tekil");
for (const id of ["admin-backup-restore-ui", "i18n-report-body", "seg-stow-return"]) {
  ok(candidates.get(id)?.partial === true, `${id}: mevcut kısmi kod işaretli`);
}
for (const id of ["validation-evidence-dossier", "translation-review-governance", "skm-tea-validation"]) {
  ok(candidates.has(id) && !candidates.get(id)?.partial, `${id}: yeni uygulama olarak gösterilmiyor`);
}
ok(candidates.get("skm-tea-validation")?.blocker.includes("HENÜZ YAPILMADI") === true, "SKM-TEA ölçümü yapılmış gösterilmez");
const vindr = candidates.get("vindr-mammo");
ok(vindr?.license.includes("Restricted Health Data") === true && vindr.license.includes("yayın kodu yükümlülüğü"), "VinDr veri lisansı ve yayın kodu yükümlülüğü belirtilir");
ok(vindr?.evidence.includes("yoğunluğu A–D") === true && vindr.evidence.includes("değerlendirmesi 1–5 farklı") && vindr.blocker.includes("aday uygulanmadı"), "VinDr yoğunluk ve BI-RADS ayrılır; aday uygulanmış gösterilmez");
const aspects = candidates.get("aspects-auto");
ok(aspects?.evidence.includes("elle") === true && aspects.evidence.includes("otomatik model değildir") && aspects.blocker.includes("uygulanmadı"), "ASPECTS atlas ve manuel skor otomatik model sanılmaz");
ok(aspects?.value.includes("kanıtlanmış kabul edilmez") === true, "ASPECTS zaman faydası kanıtlanmış sunulmaz");
const lung = candidates.get("lung-rads-layer");
ok(lung?.evidence.includes("güvenlik nedeniyle kapalı") === true && lung.blocker.includes("rapor/metinler değişmez"), "Lung-RADS kapatması kapsamıyla belirtilir");
ok(lung?.blocker.includes("Fleischner önerisi de güvenlik incelemesi için kapalı") === true, "Fleischner önerisinin güvenlik durumu belirtilir");
ok(GAP_ITEMS.find((item) => item.id === "r-structured-score")?.status === "kismi", "skor paneli eksiksiz gösterilmez");
const deidGap = GAP_ITEMS.find((item) => item.id === "w-deid");
ok(deidGap?.status === "kismi" && deidGap.ours.includes("anonimlik") && deidGap.ours.includes("beyanı yazmaz"), "de-identification kısmi ve doğrulanmamış beyanlar kapalı");
const mdrGap = GAP_ITEMS.find((item) => item.id === "t-mdr");
ok(mdrGap?.ours.includes("dosya testleri çalıştırmaz") === true && !mdrGap.ours.includes("12 doğrulanmış"), "uyum dosyası test atıflarını başarı saymaz");
const kneeGap = GAP_ITEMS.find((item) => item.id === "a-knee");
ok(kneeGap?.ours.includes("çalışan ağırlıkların kimliği/kökeni") === true && kneeGap.ours.includes("bu çıktıya atfedilemez"), "diz kaynak beyanı çalışan modele ve performansa atfedilmez");
const segGap = GAP_ITEMS.find((item) => item.id === "c-seg-rtstruct");
ok(segGap?.status === "kismi" && segGap.ours.includes("genel arayüzde kapalıdır") && segGap.ours.includes("eski kuyruk"), "SEG arayüz kilidi ve API/kuyruk sınırı canlı karşılaştırmada belirtilir");
const segReturn = candidates.get("seg-stow-return");
ok(segReturn?.evidence.includes("güvenlik için kapalıdır") === true && segReturn.blocker.includes("eski kuyruk"), "SEG kilidinin arayüz ve kuyruk sınırları belirtilir");
const colon = candidates.get("ct-colon-polyp");
ok(colon?.license.includes("CC BY 3.0") === true && colon.license.includes("CC BY 4.0") && colon.blocker.includes("eksik/hatalı"), "CTC veri lisansları ve konum sınırları ayrı belirtilir");
const hip = candidates.get("dx-hip-fracture");
ok(hip?.evidence.includes("338 kalça grafisi") === true && hip.evidence.includes("63 kırıklı görüntü"), "FracAtlas kalça alt kümesi görüntü düzeyindedir");
const pneumonia = candidates.get("cxr-rsna-pneumonia");
ok(pneumonia?.license.includes("ayrıca doğrulanmalı") === true && pneumonia.license.includes("varsayılmaz"), "RSNA ağırlık lisansı koddan varsayılmaz");
const mrnet = candidates.get("mrnet-tear");
ok(!!mrnet && !mrnet.partial && mrnet.blocker.includes("henüz uygulanmadı"), "MRNet araştırma adayı uygulanmış gösterilmez");
ok(mrnet?.license.includes("ACL dış doğrulama kodu herkese açık") === true && mrnet.license.includes("lisans belirtilmemiş"), "MRNet kodunun erişimi ve lisansı ayrı belirtilir");
ok(mrnet?.evidence.includes("ACL modeline ait") === true && mrnet.evidence.includes("menisküse genellenemez"), "MRNet dış ACL sonucu menisküse genellenmez");
const rsnaKnee = candidates.get("rsna-knee-2026");
ok(!!rsnaKnee && !rsnaKnee.partial && rsnaKnee.blocker.includes("henüz uygulanmadı"), "RSNA diz adayı uygulanmış gösterilmez");
ok(rsnaKnee?.license.includes("ticari amaçlı araştırma") === true && rsnaKnee.license.includes("çelişki"), "RSNA veri ve kazanan lisansları ayrılır, belirsizlik belirtilir");
ok(rsnaKnee?.evidence.includes("sınamada rapor yok") === true && rsnaKnee.evidence.includes("klinik validasyon değildir"), "RSNA sınama girdisi ve klinik sınırlama belirtilir");
const keros = candidates.get("keros-due-diligence");
ok(keros?.license.includes("üretici CE sınıf IIa bildiriyor") === true && keros.license.includes("ayrıca doğrulanmalı"), "KEROS CE üretici beyanı olarak nitelenir");
ok(keros?.blocker.includes("entegrasyon yapılmadı") === true && keros.value.includes("garantisi değil"), "KEROS entegrasyonu veya klinik üstünlük ima edilmez");
const grading = candidates.get("goyal-cascade-grade");
ok(grading?.title.includes("Li ve ark.") === true && grading.evidence.includes("Goyal 2025 medRxiv DOI'si bu çalışma değil"), "dereceleme çalışması Goyal yayınıyla karıştırılmaz");
ok(grading?.license.includes("Kod ve ağırlıkların erişimi ve lisansı doğrulanmadı") === true && grading.blocker.includes("dereceleme uygulanmadı"), "dereceleme kodu ve uygulama durumu doğrulanmadan sunulmaz");


// 1) Yama taban metni budamaz
const shrunk: string[] = [];
for (const base of BASE_ITEMS) {
  const live = GAP_ITEMS.find((x) => x.id === base.id);
  if (!live || !base.ours || !live.ours || live.ours === base.ours) continue;
  if (live.ours.length < base.ours.length * 0.6) {
    shrunk.push(`${base.id} (${base.ours.length} → ${live.ours.length})`);
  }
}
ok(shrunk.length === 0, `hiçbir yama taban metni budamıyor${shrunk.length ? `: ${shrunk.join(", ")}` : ""}`);

// 2) Bilinen yanlış iddialar geri gelmemeli (hepsi kodda gerçek)
const liveText = (id: string) => {
  const i = GAP_ITEMS.find((x) => x.id === id);
  return `${i?.ours ?? ""} ${i?.action ?? ""}`;
};
const staleClaims: [string, string, string][] = [
  ["v-fusion", "Kayıt (registrasyon) yapılmaz", "rigid + elastik kayıt kodda (fusionRigid.ts, fusionDeform.ts)"],
  ["r-dictate", "Tıbbi sözlük/özel model yok", "dictate.ts tıbbi sözlük düzeltmeleri içeriyor"],
  ["t-validation", "Gölge mod iş akışı ve kontrollü KLİNİK doğrulama çalışması yok", "/api/shadow ve gölge mod kodu var"],
  ["t-validation", "Gölge mod iş akışı yok", "/api/shadow var"],
];
for (const [id, claim, why] of staleClaims) {
  ok(!liveText(id).includes(claim), `"${id}" satırı "${claim}" iddiasını taşımıyor (${why})`);
}

// 3) Yeni işler satırda görünür
ok(liveText("v-fusion").includes("fusionDeform") && liveText("v-fusion").includes("Elastik"), "v-fusion satırı elastik kaydı anıyor");
ok(liveText("v-fusion").includes("ticRoi"), "v-fusion satırı ROI tabanlı TIC'i anıyor");
ok(liveText("f-pixel").includes("photometric"), "f-pixel satırı fotometri modülünü anıyor");
ok(liveText("r-dictate").includes("dictate"), "r-dictate satırı dikte modülünü anıyor");
ok(liveText("m-persist").includes("TID 1500"), "m-persist satırı ölçümlerin TID 1500 SR dışa aktarımını anıyor");
ok(liveText("m-persist").includes("gspsGraphics"), "m-persist satırı anotasyonların GSPS grafik katmanıyla yazıldığını anıyor");
ok(liveText("v-wl").includes("petWindows"), "v-wl satırı PET SUV pencere ön ayarlarını anıyor");
ok(liveText("t-disclaimer").includes("intendedUse"), "t-disclaimer satırı amaçlanan kullanım kaynağını anıyor");
ok(liveText("r-patient").includes("readability"), "r-patient satırı Ateşman okunabilirlik ölçümünü anıyor");
ok(liveText("r-link").includes("sentenceLinks"), "r-link satırı cümle bağlama modülünü anıyor");
ok(liveText("r-struct").includes("measureTable"), "r-struct satırı ölçüm tablosu modülünü anıyor");
ok(liveText("m-basic").includes("annotationEdit"), "m-basic satırı sürükleyerek düzenleme modülünü anıyor");
ok(liveText("r-review").includes("findingReview"), "r-review satırı uygulanan gerekçe zorunluluğunu (findingReview.ts) anıyor");
ok(liveText("r-patient").includes("patientLetter"), "r-patient satırı hasta mektubu modülünü (TR/EN/DE, sade/standart) anıyor");
ok(liveText("r-export").includes("TID 1500"), "r-export satırı ölçüm SR (TID 1500) çıktısını anıyor");
ok(liveText("t-automation").includes("findingsReason"), "t-automation satırı hekim kararının ayrı saklandığını (findingsReason) anıyor");
ok(liveText("a-feedback").includes("aiDisagreement"), "a-feedback satırı uyuşmazlık panosunu (aiDisagreement.ts) anıyor");
ok(liveText("w-help-live").includes("helpCenter") && liveText("w-help-live").includes("HelpCenter"), "w-help-live satırı bağlamsal yardım panelini (HelpCenter/helpCenter) anıyor");
ok(liveText("w-help-live").includes("sema-ai-worker.svg") && liveText("w-help-live").includes("sema-dicom-acilmiyor.svg"), "w-help-live satırı terminal/hata şemalarını anıyor");
ok(liveText("t-validation").includes("Fisher exact") && liveText("t-validation").includes("Hanley–McNeil"), "t-validation satırı yanlılık denetiminin destekleyici istatistiğini (Fisher/Hanley–McNeil) anıyor");
ok(!liveText("t-validation").includes("güven aralığı/permütasyon yok"), "t-validation aksiyonu tamamlanan istatistiği hâlâ yok diye yazmıyor");
ok(liveText("g-supplychain").includes("canlı doğrulanması bu sürümde yapıldı"), "g-supplychain satırı dependency-review canlı doğrulamasını anıyor");
ok(!liveText("w-help-live").includes("Kalan: görselle temsil edilemeyen"), "w-help-live aksiyonu tamamlanan şema işini kalan diye yeniden istemiyor");
ok(liveText("f-series").includes("sliceGaps"), "f-series satırı kesit aralığı denetimini (sliceGaps.ts) anıyor");
ok(liveText("v-geo").includes("shortcuts"), "v-geo satırı özelleştirilebilir kısayolları (shortcuts.ts) anıyor");
ok(liveText("m-calib").includes("suvVariants"), "m-calib satırı SUVlbm/SUVbsa varyantlarını (suvVariants.ts) anıyor");
ok(liveText("w-worklist").includes("Sütunlar") && liveText("w-worklist").includes("43 doğrulama"), "w-worklist satırı sütun görünürlüğü tercihini anıyor");
ok(liveText("a-uncert").includes("calibrationGroups"), "a-uncert satırı model/bulgu kırılımını anıyor");
ok(liveText("f-share").includes("maxViews") && liveText("f-share").includes("max_access_count"), "f-share satırı görüntüleme limitini anıyor");
ok(!liveText("f-share").includes("görüntüleme limiti bilinçli olarak yok") && liveText("f-share").includes("goruntuleme-politika") && !liveText("f-share").includes("kurum tavanı bu sürümde yok"), "f-share aksiyonu tamamlanan limiti ve kurum tavanını anıyor, yeniden istemiyor");
ok(!liveText("r-review").includes("panosunda (a-feedback) kategori bazlı gösterilmesi"), "r-review aksiyonu tamamlanan pano işini yeniden istemiyor");
ok(!liveText("m-persist").includes("Ölçümleri veritabanına kaydet"), "m-persist satırı \"ölçümleri veritabanına kaydet\" (zaten yapılan) işini aksiyon olarak önermiyor");

// 2b) Aksiyon metni, "bizde şu an" bölümünde VAR olan işi hâlâ yapılacak gibi önermemeli.
// (2026-11-25 süpürmesi: bu satırlarda aksiyon, tamamlanmış işi tekrar istiyordu.)
const recycledActions: [string, string][] = [
  ["f-series", "Kesit aralığı (spacing) hesabı ve eksik/çift kesit uyarısı"],
  ["v-wl", "Preset kalıcılığı (veritabanı/localStorage)"],
  ["v-geo", "özelleştirilebilir kısayollar"],
  ["v-compare", "ImagePositionPatient tabanlı z-senkronu"],
  ["v-hanging", "Viewport ızgara yöneticisi + kural tabanlı protokoller"],
  ["a-heat", "Model çıktısından yarı saydam örtü katmanı ve opaklık kaydırıcısı"],
  ["a-triage", "Çalışma listesi + triyaj skoruna göre otomatik sıralama"],
  ["a-card", "Her rapora model sürümü"],
  ["r-version", "Değiştirilemez sürüm tablosu, addendum akışı"],
  ["w-worklist", "Tetkik tablosu: durum (bekliyor/okunuyor/taslak/onaylı)"],
  ["w-worklist", "sütun görünürlüğü seçimi"],
  ["a-uncert", "Mevcut analiz farklı kaynakları havuzlar"],
  ["w-deid", "araştırma/paylaşım için anonim dışa aktarma"],
  ["r-struct", "Ölçüm tablosunu rapora ekleme"],
  ["r-patient", "Okuma düzeyi ayarı ve çok dilli çıktı"],
  ["a-loc", "Model çıktısını (bbox/maske) aynı Finding yapısına eşle"],
  ["m-calib", "SUVlbm/SUVbsa (boy, cinsiyet), üretici-özel PET etiketleri"],
  ["r-export", "SR içinde yapılandırılmış ölçümler (TID 1500)"],
  ["t-automation", "Hekim kararlarının AI önerisinden ayrı kaydı ve uyuşmazlık raporu"],
  ["m-persist", "anotasyonların grafik nesne olarak DICOM PR (GSPS) ile dışa aktarımı"],
  ["v-wl", "ve PET SUV penceresi"],
  ["t-disclaimer", "Amaçlanan kullanım (intended use) metni ve sürüm bilgisi"],
  ["r-patient", "kuruma özel terim sözlüğü ve okunabilirlik ölçümü"],
  ["r-link", "Rapor cümlelerine bulgu kimliği iliştir"],
  ["r-struct", "ölçüm bölümünün sütunlu tablo düzeniyle basılması"],
  ["m-basic", "ROI ve açı için sürüklenebilir düzenleme"],
  ["f-objects", "SR/PR ayrıştırıcıları, kapsüllenmiş PDF ve MPEG oynatıcı"],
];
for (const [id, phrase] of recycledActions) {
  const action = GAP_ITEMS.find((x) => x.id === id)?.action ?? "";
  ok(!action.includes(phrase) && action.length > 0, `"${id}" aksiyonu tamamlanmış işi yeniden istemiyor (${phrase})`);
}

// 4) Sayaç/endeks tutarlılığı
const c = gapProgress(GAP_ITEMS);
const varCount = GAP_ITEMS.filter((i) => i.status === "var").length;
const kismiCount = GAP_ITEMS.filter((i) => i.status === "kismi").length;
const yokCount = GAP_ITEMS.filter((i) => i.status === "yok").length;
ok(c.var === varCount && c.kismi === kismiCount && c.yok === yokCount, `sayaçlar durumlarla uyumlu (${c.var}/${c.kismi}/${c.yok})`);
ok(varCount + kismiCount + yokCount === 103, "durum toplamı 103");
ok(c.indexPercent === Math.round((100 * (varCount + 0.5 * kismiCount)) / (varCount + kismiCount + yokCount)), `endeks var + 0,5×kısmi/103 (${c.indexPercent})`);
ok(c.completedPercent === Math.round((100 * varCount) / (varCount + kismiCount + yokCount)), `tamamlanan madde oranı yalnız "var" sayar (${c.completedPercent})`);

if (failed) { console.error(`${failed} kıyaslama drift testi başarısız`); process.exit(1); }
console.log("Kıyaslama drift testleri geçti.");
