import {
  OFFLINE_WORKLIST_MAX_ITEMS, OFFLINE_WORKLIST_TTL_MS, buildOfflineCache, clearAllOfflineCaches,
  isOfflineCacheFresh, maskPatientId, maskPatientName, offlineWorklistKey, parseOfflineCache,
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
eq("eksik items", parseOfflineCache({ version: 1, savedAt: now }), null);
eq("bozuk satır", parseOfflineCache({ version: 1, savedAt: now, items: [{ id: "x" }] }), null);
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

// ── rapor durumu daraltması ─────────────────────────────────────────────────
const odd = toOfflineItem(row({ reportStatus: "yok" as unknown as OfflineWorklistItem["reportStatus"] }));
eq("bilinmeyen rapor durumu", odd.reportStatus, null);
eq("bilinen rapor durumu", toOfflineItem(row()).reportStatus, "taslak");

console.log(`offline-worklist: ${passed} assert OK`);
