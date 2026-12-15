import {
  OFFLINE_WORKLIST_MAX_ITEMS, OFFLINE_WORKLIST_TTL_MS, OFFLINE_WORKLIST_VERSION, buildOfflineCache, clearAllOfflineCaches, clearLegacyOfflineCaches,
  OFFLINE_WORKLIST_WARN_MS, formatRemaining, isOfflineCacheFresh, maskPatientId, maskPatientName,
  offlineCopyStatus, offlineWorklistKey, parseOfflineCache, peekOfflineCache,
  readOfflineCache, toOfflineItem, writeOfflineCache, type OfflineWorklistItem,
} from "../src/lib/offlineWorklist";
import type { StudyRow } from "../src/lib/types";

let passed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) throw new Error(`${name}: got ${g}, want ${w}`);
  passed++;
}
function ok(name: string, cond: boolean) { if (!cond) throw new Error(name); passed++; }

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    dump: () => Object.fromEntries(m),
  };
}

function row(patch: Partial<StudyRow> = {}): StudyRow {
  return {
    id: 42, studyUid: "1.2.3.4", patientName: "ahmet yılmaz", patientId: "12345678",
    patientAge: 55, patientSex: "E", modality: "MR", bodyPart: "Beyin", studyDate: "2026-11-01",
    seriesDescription: "T2 aksiyel", institution: "Trabzon EAH", sliceCount: 24, workStatus: "okunuyor",
    triageLevel: 2, reportStatus: "taslak", hasFiles: true, updatedAt: "2026-11-01T10:00:00Z",
    ...patch,
  } as StudyRow;
}

// ── maskeleme ───────────────────────────────────────────────────────────────
eq("ad maskesi", maskPatientName("ahmet yılmaz"), "A*** Y***");
eq("tek kelime", maskPatientName("Ayşe"), "A***");
eq("boş ad", maskPatientName("   "), "—");
eq("numara maskesi", maskPatientId("12345678"), "***78");
eq("kısa numara", maskPatientId("12"), "***");
eq("boş numara", maskPatientId(""), "***");
ok("tam ad sızmıyor", !JSON.stringify(toOfflineItem(row())).toLowerCase().includes("yılmaz"));
ok("tam numara sızmıyor", !JSON.stringify(toOfflineItem(row())).includes("12345678"));
ok("institution saklanmıyor", !("institution" in toOfflineItem(row())));
ok("studyUid saklanmıyor", !("studyUid" in toOfflineItem(row())));
// Sentetik kimlik serbest açıklamaya ve serbest metin alanlarına taşındığında
// yalnız ad/no alanını maskelemek yeterli değildir.
const adversarial = row({ seriesDescription: "ahmet yılmaz 12345678", modality: "ahmet yılmaz", studyDate: "12345678", workStatus: "12345678" });
const minimized = toOfflineItem(adversarial);
const serialized = JSON.stringify(buildOfflineCache([adversarial]));
ok("seri açıklaması saklanmıyor", !("description" in minimized));
ok("serbest alandan tam ad sızmıyor", !serialized.includes("yılmaz"));
ok("serbest alandan tam numara sızmıyor", !serialized.includes("12345678"));
eq("geçersiz modalite atılır", minimized.modality, "");
eq("geçersiz tarih atılır", minimized.studyDate, "");
eq("geçersiz iş durumu atılır", minimized.workStatus, "");
eq("izinli tarih korunur", toOfflineItem(row()).studyDate, "2026-11-01");
eq("geçersiz takvim tarihi atılır", toOfflineItem(row({ studyDate: "2026-02-30" })).studyDate, "");
eq("DICOM tarihi korunur", toOfflineItem(row({ studyDate: "20261201" })).studyDate, "20261201");
eq("izinli durum korunur", toOfflineItem(row()).workStatus, "okunuyor");
eq("isim maskeleme üst sınırı", maskPatientName("A B C D E F G H I").split(" ").length, 8);

// ── kapsam sınırı ───────────────────────────────────────────────────────────
const many = Array.from({ length: 250 }, (_, i) => row({ id: i + 1 }));
eq("üst sınır", buildOfflineCache(many).items.length, OFFLINE_WORKLIST_MAX_ITEMS);
eq("ilk satır korunur", buildOfflineCache(many).items[0].id, 1);

// ── tazelik ─────────────────────────────────────────────────────────────────
const now = 1_700_000_000_000;
const cache = buildOfflineCache([row()], now);
ok("taze", isOfflineCacheFresh(cache, now + 1000));
ok("TTL son anı taze", isOfflineCacheFresh(cache, now + OFFLINE_WORKLIST_TTL_MS));
ok("TTL aşımı bayat", !isOfflineCacheFresh(cache, now + OFFLINE_WORKLIST_TTL_MS + 1));
ok("ileri tarih reddedilir", !isOfflineCacheFresh(cache, now - 1));

// ── biçim koruması ──────────────────────────────────────────────────────────
eq("bozuk JSON → null", parseOfflineCache("{"), null);
eq("null → null", parseOfflineCache(null), null);
eq("sürüm uyuşmazlığı", parseOfflineCache({ version: 99, savedAt: now, items: [] }), null);
eq("v1 reddedilir", parseOfflineCache({ version: 1, savedAt: now, items: [row()] }), null);
eq("eksik items", parseOfflineCache({ version: OFFLINE_WORKLIST_VERSION, savedAt: now }), null);
eq("bozuk satır", parseOfflineCache({ version: OFFLINE_WORKLIST_VERSION, savedAt: now, items: [{ id: "x" }] }), null);
eq("maskesiz adlı bozuk v2 reddedilir", parseOfflineCache({ ...cache, items: [{ ...cache.items[0], patientLabel: "ahmet yılmaz" }] }), null);
eq("serbest modaliteli v2 reddedilir", parseOfflineCache({ ...cache, items: [{ ...cache.items[0], modality: "ahmet yılmaz" }] }), null);
const round = parseOfflineCache(JSON.parse(JSON.stringify(cache)));
eq("gidiş-dönüş", round?.items[0].patientLabel, "A*** Y***");
eq("gidiş-dönüş id", round?.items[0].id, 42);

// ── depolama ────────────────────────────────────────────────────────────────
const st = memStorage();
eq("boş depo", readOfflineCache(st, 7, now), null);
writeOfflineCache(st, 7, [row()], now);
eq("anahtar", offlineWorklistKey(7), "av_offline_worklist:7");
eq("okundu", readOfflineCache(st, 7, now + 60_000)?.items.length, 1);
eq("başka kullanıcı görmüyor", readOfflineCache(st, 8, now), null);
const old = JSON.stringify({ version: 1, savedAt: now, items: [{ ...cache.items[0], description: "ahmet yılmaz 12345678" }] });
st.setItem(offlineWorklistKey(8), old);
eq("eski kopya okunmaz", readOfflineCache(st, 8, now), null);
eq("eski kopya okuma sırasında silinir", st.getItem(offlineWorklistKey(8)), null);
st.setItem(offlineWorklistKey(8), old);
st.setItem(offlineWorklistKey(9), old);
st.setItem(offlineWorklistKey(10), "{bozuk kimlik 12345678");
st.setItem(offlineWorklistKey(11), JSON.stringify({ version: 3, items: [] }));
st.setItem("av_offline_worklist_on:8", "1");
eq("açılışta tüm eski ve bozuk kopyalar temizlenir", clearLegacyOfflineCaches(st), 3);
ok("gelecek sürüm silinmez", st.getItem(offlineWorklistKey(11)) !== null);
st.removeItem(offlineWorklistKey(11));
ok("yeni kopya ve opt-in korunur", st.getItem(offlineWorklistKey(7)) !== null && st.getItem("av_offline_worklist_on:8") === "1");
st.removeItem("av_offline_worklist_on:8");
// bayat kayıt okununca silinir
eq("bayat → null", readOfflineCache(st, 7, now + OFFLINE_WORKLIST_TTL_MS + 1), null);
eq("bayat kayıt silindi", st.getItem(offlineWorklistKey(7)), null);
// bozuk kayıt silinir
st.setItem(offlineWorklistKey(7), "bozuk");
eq("bozuk → null", readOfflineCache(st, 7, now), null);
eq("bozuk kayıt silindi", st.getItem(offlineWorklistKey(7)), null);
// çıkışta tüm kullanıcılar silinir
writeOfflineCache(st, 7, [row()], now);
writeOfflineCache(st, 9, [row()], now);
st.setItem("av_offline_worklist_on:7", "1");
eq("hijyen sayısı", clearAllOfflineCaches(st), 2);
eq("depo boş (opt-in anahtarı kalır)", st.dump(), { "av_offline_worklist_on:7": "1" });

// ── kopya durumu / kalan süre (i-mobile: süre dolmadan uyarı) ───────────────
eq("kopya yok", offlineCopyStatus(null, now), { state: "yok", remainingMs: 0 });
eq("taze kopya", offlineCopyStatus(now, now + 1000).state, "taze");
eq("TTL tam sınırında uyarı", offlineCopyStatus(now, now + OFFLINE_WORKLIST_TTL_MS).state, "yakinda_doluyor");
eq("uyarı eşiği tam sınırında uyarı", offlineCopyStatus(now, now + OFFLINE_WORKLIST_TTL_MS - OFFLINE_WORKLIST_WARN_MS).state, "yakinda_doluyor");
eq("eşiğin 1 ms öncesi taze", offlineCopyStatus(now, now + OFFLINE_WORKLIST_TTL_MS - OFFLINE_WORKLIST_WARN_MS - 1).state, "taze");
eq("TTL aşımı dolmuş", offlineCopyStatus(now, now + OFFLINE_WORKLIST_TTL_MS + 1).state, "suresi_gecte");
eq("gelecek tarih dolmuş sayılır", offlineCopyStatus(now, now - 1).state, "suresi_gecte");
ok("kalan süre monoton azalır", offlineCopyStatus(now, now + 60_000).remainingMs > offlineCopyStatus(now, now + 120_000).remainingMs);
eq("kalan süre taze kopyada TTL'e eşit", offlineCopyStatus(now, now).remainingMs, OFFLINE_WORKLIST_TTL_MS);
eq("dolmuş kopyada kalan süre 0", offlineCopyStatus(now, now + OFFLINE_WORKLIST_TTL_MS + 5).remainingMs, 0);
eq("geçersiz savedAt yok", offlineCopyStatus(Number.NaN, now).state, "yok");
// biçimlendirme
eq("saat+dk", formatRemaining(2 * 3_600_000 + 5 * 60_000), "2 sa 05 dk");
eq("yalnız dk", formatRemaining(45 * 60_000), "45 dk");
eq("bir dakikadan az", formatRemaining(30_000), "1 dk'dan az");
eq("sıfır süre", formatRemaining(0), "—");
eq("negatif süre", formatRemaining(-5), "—");
// durum ile okuma aynı kuralı kullanır: bayat kopya okumada silinir, durumda «dolmuş»
const st2 = memStorage();
writeOfflineCache(st2, 5, [row()], now);
ok("dosyadaki kopya taze okunur", readOfflineCache(st2, 5, now + 1000) !== null);
eq("durum da taze", offlineCopyStatus(peekOfflineCache(st2, 5)!.savedAt, now + 1000).state, "taze");
eq("peek bayat kopyayı silmez", peekOfflineCache(st2, 5)?.items.length, 1);
eq("bayat kopya okumada silinir", readOfflineCache(st2, 5, now + OFFLINE_WORKLIST_TTL_MS + 1), null);
eq("okuma sonrası dosya boş", peekOfflineCache(st2, 5), null);
eq("peek bozuk kayıtta null", (() => { st2.setItem(offlineWorklistKey(5), "bozuk"); return peekOfflineCache(st2, 5); })(), null);

// ── rapor durumu daraltması ─────────────────────────────────────────────────
const odd = toOfflineItem(row({ reportStatus: "yok" as unknown as OfflineWorklistItem["reportStatus"] }));
eq("bilinmeyen rapor durumu", odd.reportStatus, null);
eq("bilinen rapor durumu", toOfflineItem(row()).reportStatus, "taslak");

console.log(`offline-worklist: ${passed} assert OK`);
