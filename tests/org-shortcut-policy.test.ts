/**
 * Kurum düzeyi kısayol politikası (f-prefs) — saf sözleşme testleri.
 *
 * Kapsam: katman sırası (hesap > kurum > varsayılan), bozuk politika kaydının
 * «yok» sayılması, org etiketi/özet, kısmi yama + çakışma reddi ve uçların
 * bağlanması (statik kontrat).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyShortcutLock, effectiveShortcuts, ORG_SHORTCUT_POLICY_KEY, parseLockedActions,
  parseOrgShortcutPolicy, parsePolicyValue, planShortcutWrite, policyFromRow, policyOrgLabel, policySummary,
} from "../src/lib/orgShortcutPolicy";
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, normalizeKey } from "../src/lib/shortcuts";
import { mergeShortcutPatch, sanitizeShortcutPatch, shortcutMapConflicts, type ShortcutMap } from "../src/lib/prefsShortcuts";

let pass = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); pass++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); pass++; };

const custom = (action: keyof ShortcutMap, keys: string[]): ShortcutMap => ({
  ...DEFAULT_SHORTCUTS, [action]: keys,
});

// ── katman sırası ───────────────────────────────────────────────────────────
eq(effectiveShortcuts({ personal: null, policy: null }).source, "varsayilan", "kayıt yoksa yerleşik varsayılan");
eq(effectiveShortcuts({ personal: null, policy: null }).shortcuts, DEFAULT_SHORTCUTS, "varsayılan harita aynen döner");
const policyMap = custom("rotate", ["r"]);
eq(effectiveShortcuts({ personal: null, policy: policyMap }).source, "kurum", "kişisel yoksa kurum politikası");
eq(effectiveShortcuts({ personal: null, policy: policyMap }).shortcuts.rotate, ["r"], "kurum değeri uygulanır");
const personal = custom("rotate", ["t"]);
const eff = effectiveShortcuts({ personal, policy: policyMap });
eq(eff.source, "hesap", "kişisel kayıt politikayı ezer");
eq(eff.shortcuts.rotate, ["t"], "kişisel değer kazanır");
const emptyPersonal = { ...DEFAULT_SHORTCUTS, rotate: [] as string[] };
eq(effectiveShortcuts({ personal: emptyPersonal, policy: policyMap }).source, "hesap", "boş harita kişisel kayıttır");
eq(effectiveShortcuts({ personal: emptyPersonal, policy: policyMap }).shortcuts.rotate, [], "tüm tuşları kapatma kararı korunur");

// Döndürülen harita girdilerle paylaşılmaz (panel düzenlemesi politikayı bozmaz).
const resolved = effectiveShortcuts({ personal: null, policy: policyMap });
resolved.shortcuts.rotate.push("zz");
eq(policyMap.rotate, ["r"], "sonuç haritası politika nesnesini değiştirmez");

// ── kayıtlı değer doğrulama ─────────────────────────────────────────────────
eq(parseOrgShortcutPolicy(null), DEFAULT_SHORTCUTS, "boş değer varsayılana döner");
eq(parseOrgShortcutPolicy("x"), DEFAULT_SHORTCUTS, "metin değer varsayılana döner");
const parsed = parseOrgShortcutPolicy({ rotate: ["  R  ", "r", "q"], bilinmeyen: ["x"], flipH: "bozuk" });
eq(parsed.rotate, [normalizeKey("r"), "q"], "tuşlar normalize ve tekilleşir");
ok(!("bilinmeyen" in parsed), "bilinmeyen eylem politikaya girmez");
eq(parsed.flipH, DEFAULT_SHORTCUTS.flipH, "bozuk eylem varsayılanda kalır");

// ── satır → politika ────────────────────────────────────────────────────────
eq(policyFromRow(null), null, "satır yoksa politika yok");
eq(policyFromRow({ org: "A", value: null }), null, "değer yoksa politika yok");
eq(policyFromRow({ org: "A", value: [] }), null, "dizi değer politika değildir");
const row = policyFromRow({
  org: "KURUM-A", value: { rotate: ["r"] }, updatedByName: "Dr. Yönetici",
  updatedAt: new Date("2026-01-02T03:04:05Z"),
});
eq(row?.org, "KURUM-A", "kurum kodu taşınır");
eq(row?.shortcuts.rotate, ["r"], "harita çözülür");
eq(row?.updatedByName, "Dr. Yönetici", "son düzenleyen taşınır");
eq(row?.updatedAt, "2026-01-02T03:04:05.000Z", "zaman ISO biçimine çevrilir");
eq(policyFromRow({ org: "", value: {}, updatedAt: null })?.updatedAt, "", "zaman yoksa boş");

// ── etiket ve özet ─────────────────────────────────────────────────────────
eq(policyOrgLabel("RAD-A"), "Kurum: RAD-A", "kurum etiketi");
eq(policyOrgLabel(""), "Kurum atanmamış hesaplar (org tanımsız)", "boş kurum açıkça yazılır");
eq(policyOrgLabel("  "), "Kurum atanmamış hesaplar (org tanımsız)", "boşluk kurum sayılmaz");
const allKeys = (m: Record<string, string[]>) => SHORTCUT_ACTIONS.reduce((n, a) => n + (m[a] ?? []).length, 0);
eq(
  policySummary({ ...DEFAULT_SHORTCUTS, rotate: [] }),
  { actions: SHORTCUT_ACTIONS.length, keys: allKeys({ ...DEFAULT_SHORTCUTS, rotate: [] }), emptyActions: 1 },
  "özet tuş ve boş eylem sayar",
);
eq(
  policySummary(parseOrgShortcutPolicy({})),
  { actions: SHORTCUT_ACTIONS.length, keys: allKeys(DEFAULT_SHORTCUTS), emptyActions: 0 },
  "varsayılan özet tüm tuşları sayar",
);

// ── kısmi yama + çakışma ───────────────────────────────────────────────────
const partial = sanitizeShortcutPatch({ rotate: ["t"], flipV: ["t"] });
ok(partial, "geçerli yama kabul edilir");
const merged = mergeShortcutPatch(DEFAULT_SHORTCUTS, partial!);
eq(merged.rotate, ["t"], "gönderilen eylem değişir");
eq(merged.flipV, ["t"], "ikinci eylem değişir");
eq(merged.keyImage, DEFAULT_SHORTCUTS.keyImage, "gönderilmeyen eylem korunur");
const conflicts = shortcutMapConflicts(merged);
eq(conflicts.length, 1, "aynı tuş iki eylemde çakışma üretir");
eq(sanitizeShortcutPatch({ rotate: "r" }), null, "dizi olmayan yama reddedilir");
eq(sanitizeShortcutPatch({ bilinmeyen: ["x"] }), null, "bilinmeyen eylemli yama 400'lük");

// ── bağlanma sözleşmesi (statik) ────────────────────────────────────────────
{
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const admin = read("src/app/api/admin/preferences/shortcuts/route.ts");
  ok(admin.includes('authorize(req, ["yonetici"])'), "politika ucu yalnız yönetici");
  ok(admin.includes("shortcutMapConflicts(next)"), "politika çakışmayı yazmadan reddeder");
  ok(admin.includes('"admin.shortcut_policy"'), "politika değişikliği denetime yazılır");
  const prefs = read("src/app/api/profile/preferences/route.ts");
  ok(prefs.includes("effectiveShortcuts("), "tercih ucu katman sırasını uygular");
  ok(prefs.includes("shortcutsPolicy:"), "tercih ucu politikayı bildirir");
  ok(read("src/db/schema.ts").includes("org_preference_policies"), "politika tablosu şemada");
  ok(read("src/instrumentation.ts").includes("ensureOrgPolicyTable"), "tablo açılışta hazırlanır");
  ok(read("src/components/PreferencesPanel.tsx").includes('scSource === "kurum"'), "panel kurum kaynağını gösterir");
  ok(read("src/components/AdminPanel.tsx").includes("<OrgShortcutPolicyPanel />"), "yönetim panelinde politika sekmesi var");
  // Sekme listesi tek kaynakta (`helpDock.ADMIN_TABS`); AdminPanel ondan üretir.
  // Aranan şey **ekranda tıklanabilir bir "Kurum politikası" sekmesi** olması.
  const adminTabs = read("src/lib/helpDock.ts");
  ok(adminTabs.includes('id: "policy"') && adminTabs.includes('label: "Kurum politikası"'), "sekmeye tıklanabilir giriş eklenir");
  eq(ORG_SHORTCUT_POLICY_KEY, "shortcuts", "anahtar sabit");
}

// ── kurum kilidi (f-prefs kalanı) ───────────────────────────────────────────
{
  const policy: ShortcutMap = { ...DEFAULT_SHORTCUTS, rotate: ["t"], keyImage: ["j"] };
  // 1) Kilit listesi doğrulanır: bilinmeyen atılır, tekrarsız, sıra korunur.
  eq(parseLockedActions(["rotate", "bilinmeyen", "rotate", 5, "keyImage"]), ["rotate", "keyImage"], "kilit listesi süzülür");
  eq(parseLockedActions(null), [], "kilit yoksa boş liste");
  eq(parseLockedActions("rotate"), [], "metin kilit listesi sayılmaz");

  // 2) Politika değeri: yeni biçim ve eski (yalnız harita) biçim.
  const modern = parsePolicyValue({ shortcuts: policy, locked: ["rotate"] });
  eq(modern.locked, ["rotate"], "yeni biçimden kilit okunur");
  eq(modern.shortcuts.rotate.join(), "t", "yeni biçimde harita okunur");
  const legacy = parsePolicyValue(policy);
  eq(legacy.locked, [], "eski kayıtta kilit yok (kilit sessizce uydurulmaz)");
  eq(legacy.shortcuts.rotate.join(), "t", "eski kayıt harita olarak okunur");

  // 3) Etkin harita: kilitli eylem politikadan, diğerleri kişiselden.
  const personal: ShortcutMap = { ...DEFAULT_SHORTCUTS, rotate: ["r"], flipH: ["f"] };
  const eff = effectiveShortcuts({ personal, policy, locked: ["rotate"] });
  eq(eff.shortcuts.rotate.join(), "t", "kilitli eylem kurum değerini korur");
  eq(eff.shortcuts.flipH.join(), "f", "kilitsiz eylem kişisel değeri korur");
  eq(eff.source, "hesap", "kaynak yine hesap (kilit yalnız o eylemde)");
  eq(eff.locked, ["rotate"], "kilit listesi yanıtta döner");

  // 4) Kilit yokken davranış eskisi gibi (kişisel kazanır).
  const free = effectiveShortcuts({ personal, policy });
  eq(free.shortcuts.rotate.join(), "r", "kilitsiz politikada kişisel kazanır");
  eq(free.locked, [], "kilit listesi boş");

  // 5) Politika yoksa kilit uygulanmaz (yetim kilit yok).
  const orphan = effectiveShortcuts({ personal, policy: null, locked: ["rotate"] });
  eq(orphan.shortcuts.rotate.join(), "r", "politika yoksa kilit etkisiz");
  eq(orphan.locked, [], "politika yoksa kilit listesi boş döner");

  // 6) Kişisel kayıt yoksa politika + kilit birlikte geçerli.
  const onlyPolicy = effectiveShortcuts({ personal: null, policy, locked: ["keyImage"] });
  eq(onlyPolicy.source, "kurum", "kişisel kayıt yoksa kaynak kurum");
  eq(onlyPolicy.shortcuts.keyImage.join(), "j", "kilitli eylem politika değerinde");

  // 7) `applyShortcutLock`: yok sayılan eylemler açıkça raporlanır.
  const applied = applyShortcutLock({ ...DEFAULT_SHORTCUTS, rotate: ["r"] }, policy, ["rotate", "keyImage"]);
  eq(applied.shortcuts.rotate.join(), "t", "kilitli eylem kurum değerine döner");
  eq(applied.ignored, ["rotate", "keyImage"], "yok sayılan eylemler raporlanır");
  const alreadySame = applyShortcutLock(policy, policy, ["rotate"]);
  eq(alreadySame.ignored, [], "zaten aynı olan eylem «yok sayıldı» sayılmaz");
  const untouched = applyShortcutLock({ ...DEFAULT_SHORTCUTS, flipH: ["f"] }, policy, ["rotate"]);
  eq(untouched.shortcuts.flipH.join(), "f", "kilitsiz eylem dokunulmadan kalır");

  // 8) Politika satırı `locked` alanını taşır (panel ve profil ucu okur).
  const row = policyFromRow({
    org: "k1", value: { shortcuts: policy, locked: ["rotate"] }, updatedByName: "adm",
    updatedAt: new Date("2026-11-01T10:00:00.000Z"),
  });
  eq(row?.locked, ["rotate"], "satırdan kilit okunur");
  eq(policyFromRow({ org: "k1", value: [], updatedByName: "", updatedAt: null }), null, "dizi kayıt politika sayılmaz");
}

// ── kilit sözleşmesi (statik) ───────────────────────────────────────────────
{
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const admin = read("src/app/api/admin/preferences/shortcuts/route.ts");
  ok(admin.includes("parseLockedActions"), "yönetim ucu kilidi doğrular");
  ok(admin.includes("Kilitli eylem tuşsuz olamaz"), "kilitli ama tuşsuz eylem reddedilir");
  ok(admin.includes("{ shortcuts: next, locked }"), "kilit politikayla birlikte yazılır");
  const prefs = read("src/app/api/profile/preferences/route.ts");
  ok(prefs.includes("planShortcutWrite"), "profil ucu kilitli kişisel değeri koruyarak etkin haritayı hesaplar");
  ok(prefs.includes("shortcutsLocked:"), "profil ucu kilit listesini bildirir");
  ok(prefs.includes("lockedIgnored"), "yok sayılan kişisel atama sessiz yutulmaz");
  const ws = read("src/components/Workstation.tsx");
  ok(ws.includes("/api/profile/preferences"), "görüntüleyici etkin kısayolları sunucudan alır");
  ok(ws.includes('action === "invert"') && ws.includes('action === "nextSeries"'), "yeni eylemler görüntüleyiciye bağlı");
  const panel = read("src/components/PreferencesPanel.tsx");
  ok(panel.includes("scLocked.includes(action)"), "kişisel panel kilitli eylemi kilitli gösterir");
  ok(panel.includes("if (d.shortcutsPolicyAvailable !== false) setScLocked(d.shortcutsLocked ?? [])"), "panel ilk yüklemede kilitleri alır");
  const adminPanel = read("src/components/OrgShortcutPolicyPanel.tsx");
  ok(adminPanel.includes("eylemini kilitle"), "yönetim panelinde kilit seçimi var");
  ok(adminPanel.includes("setLocked"), "yönetim paneli kilidi gönderir");
}

// Yazma planı: kişisel kayıt ayrı, çakışma kapısı yok sayılan alanla atlanamaz.
{
  const policy = { org: "A", shortcuts: { ...DEFAULT_SHORTCUTS, rotate: ["z"] }, locked: ["rotate" as const], updatedByName: "", updatedAt: "" };
  const personal = { ...DEFAULT_SHORTCUTS, rotate: ["y"] };
  const blocked = planShortcutWrite({ personal, policy, patch: { rotate: ["x"], invert: ["i"] } });
  eq(blocked.personal?.rotate, ["y"], "kilit eski kişisel tuşu silmez");
  eq(blocked.effective.shortcuts.rotate, ["z"], "kilit etkin haritaya uygulanır");
  eq(blocked.ignored, ["rotate"], "yalnız gönderilen kilitli değişiklik raporlanır");
  eq(blocked.conflicts, [], "çakışmasız kayıt kabul edilir");
  eq(effectiveShortcuts({ personal: blocked.personal, policy: policy.shortcuts }).shortcuts.rotate, ["y"], "kilit kalkınca eski değer geri gelir");
  const unrelated = planShortcutWrite({ personal, policy, patch: { invert: ["i"] } });
  eq(unrelated.ignored, [], "gönderilmeyen kilitli eylem yok sayılmış olarak raporlanmaz");
  const conflict = planShortcutWrite({ personal, policy, patch: { rotate: ["x"], flipV: ["z"] } });
  eq(conflict.ignored, ["rotate"], "kilitli alan da raporlanır");
  ok(conflict.conflicts.some((c) => c.key === "z"), "kilitli yazma girişimi etkin çakışma denetimini atlatmaz");
  const latent = planShortcutWrite({ personal, policy, patch: { flipV: ["y"] } });
  ok(latent.conflicts.some((c) => c.key === "y"), "kilit kalkınca doğacak kişisel harita çakışması reddedilir");
  const noPersonal = planShortcutWrite({ personal: null, policy, patch: { rotate: ["x"] } });
  eq(noPersonal.personal, null, "yalnız kilitli deneme kişisel kayıt oluşturmaz");
  eq(noPersonal.effective.source, "kurum", "kaynak kurum olarak kalır");
  const partial = planShortcutWrite({ personal: null, policy, patch: { invert: ["q"] } });
  eq(partial.personal?.rotate, ["z"], "ilk kişisel harita kurum değerlerinden başlar");
  eq(partial.personal?.invert, ["q"], "açık seçim yazılır");
}

console.log(`org-shortcut-policy: ${pass} doğrulama geçti`);
