/**
 * f-prefs: kurum görünüm politikası (tema, yazı tipi ölçeği, kontrast).
 *
 * Sözleşmeler:
 *  1. Politika **varsayılan**dır; kullanıcı alanı açıkça kaydettiyse o kazanır.
 *  2. **Kilit** her zaman kazanır ve kişisel yazma denemesi sessizce yutulmaz:
 *     hangi alanların yok sayıldığı döner.
 *  3. Kilitli alanın kurum değeri olmak zorundadır («kilitli ama değersiz» reddedilir).
 *  4. Uçlar kurum kapsamı bildirir ve yönetici dışına kapalıdır (kaynak sözleşmesi).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_DISPLAY_VALUES, DISPLAY_FIELDS, DISPLAY_FIELD_LABELS, DISPLAY_POLICY_CHOICES, ORG_DISPLAY_POLICY_KEY,
  THEME_LABELS, applyDisplayLock, displayPolicyFromRow, displayPolicyOrgLabel, displayPolicyProblems,
  displayPolicySummary, displayPolicyValues, displayValuesFromPrefs, displayValuesSummary, effectiveDisplay,
  isThemeChoice, lockedFieldsLabel, parseDisplayPolicyValue, parseLockedDisplayFields, sanitizeDisplayDefaults,
  storedDisplayFields, planDisplayWrite, prefsPatchForSave, type OrgDisplayPolicy,
} from "../src/lib/displayPolicy";
import { DEFAULT_PREFS } from "../src/lib/prefs";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ── 1) Sabitler ve doğrulama ────────────────────────────────────────────────
ok(ORG_DISPLAY_POLICY_KEY === "display", "politika anahtarı `display` (kısayoldan ayrı)");
ok(DISPLAY_FIELDS.length === 3 && DISPLAY_FIELDS.join(",") === "theme,fontScale,contrast", "üç alan: tema, ölçek, kontrast");
ok(DISPLAY_FIELDS.every((f) => typeof DISPLAY_FIELD_LABELS[f] === "string" && DISPLAY_FIELD_LABELS[f].length > 3), "her alanın okunur etiketi var");
ok(DEFAULT_DISPLAY_VALUES.theme === DEFAULT_PREFS.theme && DEFAULT_DISPLAY_VALUES.fontScale === 1 && DEFAULT_DISPLAY_VALUES.contrast === "normal", "varsayılan görünüm nötr");
ok(DISPLAY_POLICY_CHOICES.themes.length === 4 && DISPLAY_POLICY_CHOICES.fontScales.length === 4 && DISPLAY_POLICY_CHOICES.contrasts.length === 3, "seçenek listeleri tercih katmanıyla aynı");
ok(THEME_LABELS["slate-light"] === "Açık tema" && isThemeChoice("clinic-blue") && !isThemeChoice("aydinlik"), "tema etiketleri ve doğrulaması");

ok(sanitizeDisplayDefaults({ theme: "slate-light", fontScale: 1.25, contrast: "artan" }).fontScale === 1.25, "geçerli üçlü süzülür");
ok(sanitizeDisplayDefaults({ theme: "yok", fontScale: 2, contrast: "asiri" }).constructor === Object && Object.keys(sanitizeDisplayDefaults({ theme: "yok", fontScale: 2, contrast: "asiri" })).length === 0, "geçersiz değerler atılır");
ok(sanitizeDisplayDefaults({ fontScale: "1.4" }).fontScale === 1.4, "sayısal dizgi ölçek kabul edilir");
ok(sanitizeDisplayDefaults(null).constructor === Object && Object.keys(sanitizeDisplayDefaults(null)).length === 0, "boş girdi boş yama");
ok(sanitizeDisplayDefaults([1, 2]).constructor === Object && Object.keys(sanitizeDisplayDefaults([1, 2])).length === 0, "dizi girdisi reddedilir");

ok(parseLockedDisplayFields(["theme", "yok", "theme", 5]).join(",") === "theme", "kilit listesi süzülür, tekrarsız, sıralı");
ok(parseLockedDisplayFields("theme").length === 0, "dizgi kilit listesi sayılmaz");

// ── 2) Politika çözümleme ──────────────────────────────────────────────────
const nested = parseDisplayPolicyValue({ defaults: { theme: "koyu", fontScale: 1.1 }, locked: ["fontScale"] });
ok(nested.defaults.fontScale === 1.1 && nested.locked.join(",") === "fontScale", "iç içe değer çözülür");
const legacy = parseDisplayPolicyValue({ theme: "slate-light" });
ok(legacy.defaults.theme === "slate-light" && legacy.locked.length === 0, "eski (düz) kayıt varsayılan sayılır");
ok(Object.keys(parseDisplayPolicyValue(null).defaults).length === 0, "boş değer politika üretmez");

const row = { org: "KURUM-A", value: { defaults: { contrast: "yuksek" }, locked: ["contrast"] }, updatedByName: "Dr. Yönetici", updatedAt: "2026-01-02T03:04:05Z" };
const policy = displayPolicyFromRow(row);
ok(policy?.org === "KURUM-A" && policy.locked.join(",") === "contrast", "satırdan politika okunur");
ok(policy?.updatedByName === "Dr. Yönetici" && policy.updatedAt === "2026-01-02T03:04:05.000Z", "son düzenleyen ve zaman ISO olarak taşınır");
ok(displayPolicyFromRow(null) === null, "satır yoksa politika yok");
ok(displayPolicyFromRow({ org: "A", value: { defaults: {}, locked: ["theme"] } }) === null, "varsayılansız kayıt politika sayılmaz");
ok(displayPolicyFromRow({ org: "A", value: [1, 2] }) === null, "dizi değer politika sayılmaz");

// ── 3) Tutarlılık: kilitli alanın değeri olmalı ─────────────────────────────
const problems = displayPolicyProblems({ theme: "koyu" }, ["theme", "contrast"]);
ok(problems.length === 1 && problems[0].field === "contrast", "değersiz kilit alanı yakalanır");
ok(problems[0].reason.includes("Kontrast ölçeği") && problems[0].reason.includes("varsayılan"), "gerekçe alanı adıyla yazılır");
ok(displayPolicyProblems({ theme: "koyu", fontScale: 1.1, contrast: "artan" }, ["theme", "fontScale", "contrast"]).length === 0, "tam tanımlı kilit listesi geçer");
ok(displayPolicyProblems({}, []).length === 0, "kilit yoksa sorun yok");

// ── 4) Etkin görünüm ───────────────────────────────────────────────────────
const personal = { theme: "clinic-blue", fontScale: 1.1, contrast: "normal" } as const;
const noPolicy = effectiveDisplay({ personal, personalFields: ["theme"], policy: null });
ok(noPolicy.values.theme === "clinic-blue" && noPolicy.sources.theme === "hesap", "politika yokken kişisel değer geçerli");
ok(noPolicy.policyApplied.length === 0 && noPolicy.locked.length === 0, "politika yokken uygulanan alan yok");

const defaultPolicy: OrgDisplayPolicy = { org: "A", defaults: { theme: "slate-light", fontScale: 1.25 }, locked: [], updatedByName: "", updatedAt: "" };
const unsetFields = effectiveDisplay({ personal, personalFields: [], policy: defaultPolicy });
ok(unsetFields.values.theme === "slate-light" && unsetFields.values.fontScale === 1.25, "hiç kaydetmemiş kullanıcıya kurum varsayılanı uygulanır");
ok(unsetFields.values.contrast === "normal" && unsetFields.sources.contrast === "hesap", "politikada olmayan alan kişisel kalır");
ok(unsetFields.sources.theme === "kurum" && unsetFields.policyApplied.join(",") === "theme,fontScale", "kaynak ve uygulanan alanlar raporlanır");

const explicit = effectiveDisplay({ personal, personalFields: ["theme", "fontScale", "contrast"], policy: defaultPolicy });
ok(explicit.values.theme === "clinic-blue" && explicit.values.fontScale === 1.1, "kullanıcı alanı açıkça kaydettiyse o kazanır");
ok(explicit.policyApplied.length === 0, "açık kişisel kayıtta politika uygulanmaz");

const lockedPolicy: OrgDisplayPolicy = { ...defaultPolicy, locked: ["theme"] };
const locked = effectiveDisplay({ personal, personalFields: ["theme", "fontScale", "contrast"], policy: lockedPolicy });
ok(locked.values.theme === "slate-light" && locked.sources.theme === "kurum", "kilit kişisel kaydı ezer");
ok(locked.values.fontScale === 1.1 && locked.sources.fontScale === "hesap", "kilitsiz alan kişisel kalır");
ok(locked.locked.join(",") === "theme", "kilit listesi yanıtta taşınır");

const inertLock = effectiveDisplay({ personal, personalFields: ["theme"], policy: { ...defaultPolicy, defaults: {}, locked: ["theme"] } });
ok(inertLock.values.theme === "clinic-blue" && inertLock.locked.length === 0, "değersiz kilit etkisiz sayılır (uydurma değer yok)");

// ── 5) Kişisel yazma + kilit ───────────────────────────────────────────────
const attempted = applyDisplayLock({ theme: "high-contrast", fontScale: 1.4 }, lockedPolicy);
ok(attempted.values.theme === "slate-light" && attempted.ignored.join(",") === "theme", "kilitli alana yazma geri alınır ve raporlanır");
ok(attempted.values.fontScale === 1.4 && attempted.ignored.length === 1, "kilitsiz alan yazılır");
const same = applyDisplayLock({ theme: "slate-light" }, lockedPolicy);
ok(same.ignored.length === 0, "aynı değeri yazmak «yok sayıldı» sayılmaz");
ok(applyDisplayLock({ theme: "koyu" }, null).values.theme === "koyu", "politika yokken kilit uygulanmaz");
ok(applyDisplayLock({}, lockedPolicy).ignored.length === 0, "boş yamada yok sayılan alan yok");

// ── 6) Kayıt okuma ve özet ─────────────────────────────────────────────────
ok(storedDisplayFields({ theme: "koyu", layout: "2x2" }).join(",") === "theme", "yalnız görünüm alanları sayılır");
ok(storedDisplayFields(null).length === 0 && storedDisplayFields({ layout: "1x1" }).length === 0, "görünüm alanı yoksa boş");
ok(storedDisplayFields({ displaySet: ["theme"], theme: "koyu", fontScale: 1.25 }).join(",") === "theme", "displaySet açıkça seçilen alanları sınırlar");
ok(storedDisplayFields({ displaySet: ["zoom"] }).length === 0, "displaySet bilinmeyen alanı saymaz");
ok(displayValuesFromPrefs({ ...DEFAULT_PREFS, fontScale: 1.25 }).fontScale === 1.25, "kayıttan değer okunur");
ok(displayValuesFromPrefs(null).theme === DEFAULT_PREFS.theme, "kayıt yoksa varsayılan");
ok(displayPolicyValues(policy).contrast === "yuksek" && displayPolicyValues(null).theme === "koyu", "politika değerleri varsayılanla tamamlanır");
ok(displayPolicySummary(policy).locked === 1 && displayPolicySummary(null).fields === 0, "özet kapsamı sayar");
ok(displayPolicyOrgLabel("KURUM-A").includes("KURUM-A") && displayPolicyOrgLabel("").includes("atanmamış"), "kurum etiketi yazılır");
ok(lockedFieldsLabel(["fontScale", "contrast"]) === "Yazı tipi ölçeği, Kontrast ölçeği", "kilit listesi okunur metne çevrilir");
ok(displayValuesSummary({ theme: "koyu", fontScale: 1.1, contrast: "normal" }) === "koyu/110%/normal", "denetim özeti kısa ve PHI'siz");

// ── 7) Uçların kaynak sözleşmesi ───────────────────────────────────────────
const adminRoute = read("src/app/api/admin/preferences/display/route.ts");
const profileDisplay = read("src/app/api/profile/display/route.ts");
const prefsRoute = read("src/app/api/profile/preferences/route.ts");
const panel = read("src/components/PreferencesPanel.tsx");
const init = read("src/components/DisplayScaleInit.tsx");
const workstation = read("src/components/Workstation.tsx");
const admin = read("src/components/AdminPanel.tsx");
const shimAdmin = read("src/components/StaticAdminShim.tsx");
const shimApi = read("src/components/StaticApiShim.tsx");

ok(adminRoute.includes('authorize(req, ["yonetici"])'), "politika ucu yalnız yöneticiye açık");
ok(adminRoute.includes("enterTenantScope(") && profileDisplay.includes("enterTenantScope("), "uçlar kurum kapsamı bildirir");
ok(adminRoute.includes("admin.display_policy") && adminRoute.includes("admin.display_policy.reset"), "yazma ve silme denetim kaydına düşer");
ok(profileDisplay.includes("/api/profile/display") === false && profileDisplay.includes("policyAvailable"), "açılış ucu politika durumunu dürüstçe bildirir");
ok(prefsRoute.includes("displayPolicy") && prefsRoute.includes("displayLockedIgnored"), "tercih ucu politika ve yok sayılan alanı döner");
ok(prefsRoute.includes("displaySet"), "açıkça seçilen alanlar kalıcı işaretlenir (varsayılan sessizce kapanmaz)");
ok(panel.includes("Kurumunuzun görünüm politikası uygulanıyor") && panel.includes("isLocked(\"fontScale\")"), "panel politikayı gösterir ve kilitli alanı kapatır");
ok(init.includes("/api/profile/display"), "açılış bileşeni etkin görünümü sunucudan alır");
ok(workstation.includes("themeLocked"), "iş istasyonu tema kilidini uygular");
ok(admin.includes("<OrgDisplayPolicyPanel") && read("src/components/OrgDisplayPolicyPanel.tsx").includes("/api/admin/preferences/display"), "yönetim paneli politika kartını gösterir");
ok(shimAdmin.includes('p === "/api/admin/preferences/display"') && shimAdmin.includes("503"), "statik demo politika yazmayı 503 ile reddeder (sahte başarı yok)");
ok(shimApi.includes('p === "/api/profile/display"'), "statik demo açılış ucunu karşılar");

// Davranışsal yazma zinciri: kilit altında eski kişisel seçim kaybolmaz.
const writePolicy: OrgDisplayPolicy = { org: "A", defaults: { theme: "slate-light", fontScale: 1.25 }, locked: ["theme"], updatedByName: "", updatedAt: "" };
const personalBase = { ...DEFAULT_PREFS, theme: "clinic-blue" as const };
const blockedWrite = planDisplayWrite({ base: personalBase, stored: { ...personalBase, displaySet: ["theme"] }, patch: { theme: "high-contrast" }, policy: writePolicy });
assert.equal(blockedWrite.prefs.theme, "clinic-blue");
assert.equal(blockedWrite.display.values.theme, "slate-light");
assert.deepEqual(blockedWrite.ignored, ["theme"]);
assert.equal(effectiveDisplay({ personal: displayValuesFromPrefs(blockedWrite.prefs), personalFields: blockedWrite.personalFields, policy: { ...writePolicy, locked: [] } }).values.theme, "clinic-blue");
const noPersonal = planDisplayWrite({ base: DEFAULT_PREFS, stored: null, patch: { theme: "slate-light" }, policy: writePolicy });
assert.deepEqual(noPersonal.personalFields, []);
assert.equal(noPersonal.prefs.theme, DEFAULT_PREFS.theme);
const effectivePrefs = { ...DEFAULT_PREFS, ...noPersonal.display.values, layout: "2x2" as const };
const unrelatedPatch = prefsPatchForSave(effectivePrefs, []);
assert.equal("theme" in unrelatedPatch, false);
assert.equal("fontScale" in unrelatedPatch, false);
const unrelated = planDisplayWrite({ base: noPersonal.prefs, stored: { ...noPersonal.prefs, displaySet: [] }, patch: unrelatedPatch, policy: { ...writePolicy, locked: [] } });
assert.deepEqual(unrelated.personalFields, []);
assert.equal(effectiveDisplay({ personal: displayValuesFromPrefs(unrelated.prefs), personalFields: unrelated.personalFields, policy: { ...writePolicy, defaults: { theme: "high-contrast" }, locked: [] } }).values.theme, "high-contrast");
assert.equal(prefsPatchForSave(effectivePrefs, ["fontScale"]).fontScale, 1.25);
console.log("PASS kilit/kilit kaldırma ve yalnız değiştirilen alanın kaydı");

if (failed) {
  console.error(`${failed} görünüm politikası testi başarısız`);
  process.exit(1);
}
assert.equal(failed, 0);
console.log("Tüm görünüm politikası testleri geçti.");
