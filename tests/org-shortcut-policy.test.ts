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
  effectiveShortcuts, ORG_SHORTCUT_POLICY_KEY, parseOrgShortcutPolicy, policyFromRow,
  policyOrgLabel, policySummary,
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
eq(policySummary({ ...DEFAULT_SHORTCUTS, rotate: [] }), { actions: SHORTCUT_ACTIONS.length, keys: 7, emptyActions: 1 }, "özet tuş ve boş eylem sayar");
eq(policySummary(parseOrgShortcutPolicy({})), { actions: SHORTCUT_ACTIONS.length, keys: 8, emptyActions: 0 }, "varsayılan özet 6 tuş");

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
  ok(read("src/components/AdminPanel.tsx").includes('["policy", "Kurum politikası"]'), "sekmeye tıklanabilir giriş eklenir");
  eq(ORG_SHORTCUT_POLICY_KEY, "shortcuts", "anahtar sabit");
}

console.log(`org-shortcut-policy: ${pass} doğrulama geçti`);
