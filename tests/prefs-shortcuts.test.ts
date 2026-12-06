/**
 * Kısayolların hesaba bağlanması — saf kurallar.
 *
 * Kanıtlanan: kayıtlı harita eksik/bozuk eylemlerde varsayılana düşer, kısmi
 * yama yalnız gönderilen eylemleri değiştirir (diğer atamalar korunur), tuş
 * adları normalize edilip tekilleştirilir ve eylem başına 4 tuşla sınırlanır,
 * bilinmeyen eylem yok sayılır, boş liste «kısayol yok» olarak geçerlidir,
 * çakışan tuş tespit edilir ve çakışma metni eylem adlarını taşır.
 */
import assert from "node:assert/strict";
import { MAX_KEYS_PER_ACTION, SHORTCUT_ACTIONS, DEFAULT_SHORTCUTS } from "../src/lib/shortcuts";
import {
  conflictMessage, mergeShortcutPatch, sameShortcutMap, sanitizeShortcutPatch, shortcutMapConflicts,
  shortcutMapFromStored,
} from "../src/lib/prefsShortcuts";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Kayıtlı haritayı okuma ──
const empty = shortcutMapFromStored(undefined);
ok(SHORTCUT_ACTIONS.every((a) => empty[a].join(",") === DEFAULT_SHORTCUTS[a].join(",")), "kayıt yoksa varsayılan harita");
ok(shortcutMapFromStored("bozuk").sliceUp.length > 0 && shortcutMapFromStored(42).sliceUp.length > 0, "nesne olmayan girdi varsayılana düşer");
const stored = shortcutMapFromStored({ rotate: ["  R ", "r", "R2", "R3", "R4", "R5"], uydurma: ["q"] });
ok(stored.rotate.join(",") === "r,R2,R3,R4", "normalize + tekilleştir + 4 tuşla sınırla (çok harfli ad korunur)");
ok(stored.sliceUp.join(",") === DEFAULT_SHORTCUTS.sliceUp.join(","), "gönderilmeyen eylem varsayılanda kalır");
ok(!("uydurma" in stored), "bilinmeyen eylem yok sayılır");
ok(shortcutMapFromStored({ rotate: ["", "   "] }).rotate.join(",") === DEFAULT_SHORTCUTS.rotate.join(","), "tamamen geçersiz giriş varsayılanda kalır");
ok(shortcutMapFromStored({ rotate: [] }).rotate.length === 0, "boş dizi «kısayol yok» olarak korunur");
ok(shortcutMapFromStored({ rotate: "r" }).rotate.join(",") === DEFAULT_SHORTCUTS.rotate.join(","), "dizi olmayan değer yok sayılır");

// ── 2) Kısmi yama doğrulama ──
ok(sanitizeShortcutPatch(null) === null, "null yama reddedilir");
ok(sanitizeShortcutPatch([]) === null, "dizi yama reddedilir");
ok(sanitizeShortcutPatch({}) === null, "boş nesne yama reddedilir");
ok(sanitizeShortcutPatch({ rotate: ["Q"] })?.rotate?.join(",") === "q", "tuş küçük harfe normalize edilir");
const many = sanitizeShortcutPatch({ rotate: ["a", "b", "c", "d", "e"] });
ok(many?.rotate?.length === MAX_KEYS_PER_ACTION && many.rotate.join(",") === "a,b,c,d", "yalnız 4 tuş saklanır");
const partial = sanitizeShortcutPatch({ rotate: ["x"], uydurma: ["z"] });
ok(!!partial && Object.keys(partial).length === 1 && partial.rotate?.join(",") === "x", "bilinmeyen eylem yamada yer almaz");
ok(sanitizeShortcutPatch({ rotate: ["x"], flipV: ["v"], keyImage: [] })?.keyImage?.length === 0, "boş dizi geçerli (eylem kapalı)");
ok(sanitizeShortcutPatch({ rotate: "x", flipV: 5 }) === null, "dizi olmayan değerler yamayı geçersiz kılar");

// ── 3) Birleştirme: diğer eylemler korunur ──
const base = shortcutMapFromStored({ rotate: ["r"], flipH: ["h"] });
const merged = mergeShortcutPatch(base, { rotate: ["t"] });
ok(merged.rotate.join(",") === "t" && merged.flipH.join(",") === "h", "yama yalnız hedef eylemi değiştirir");
ok(base.rotate.join(",") === "r", "girdi haritası değişmez (saf fonksiyon)");
const cleared = mergeShortcutPatch(base, { flipH: [] });
ok(cleared.flipH.length === 0 && cleared.rotate.join(",") === "r", "boş liste eylemi kapatır");
ok(merged !== base && merged.rotate !== base.rotate, "yeni nesne ve yeni dizi döner");

// ── 4) Çakışma ──
const clash = mergeShortcutPatch(base, { flipV: ["r"] });
const conflicts = shortcutMapConflicts(clash);
ok(conflicts.length === 1 && conflicts[0].key === "r", "aynı tuş iki eylemde çakışma sayılır");
ok(conflicts[0].actions.length === 2 && conflicts[0].actions.includes("rotate") && conflicts[0].actions.includes("flipV"), "çakışan eylemler listelenir");
const msg = conflictMessage(conflicts);
ok(msg.includes("r") && msg.includes("rotate") && msg.includes("flipV"), "çakışma metni eylem adlarını taşır");
ok(conflictMessage([]) === "", "çakışma yoksa boş metin");
ok(shortcutMapConflicts(DEFAULT_SHORTCUTS).length === 0, "varsayılan harita çakışmasız");
ok(shortcutMapConflicts(shortcutMapFromStored({ rotate: ["R"], flipV: ["r"] })).length === 1, "kayıttan okurken büyük/küçük harf çakışması yakalanır");

// ── 5) Eşitlik ──
ok(sameShortcutMap(DEFAULT_SHORTCUTS, { ...DEFAULT_SHORTCUTS }), "aynı harita eşit");
ok(sameShortcutMap({ ...base, rotate: ["r", "R2"] }, { ...base, rotate: ["R2", "r"] }), "sıralama farkı eşitliği bozmaz");
ok(!sameShortcutMap(base, merged), "farklı harita eşit değil");

if (n < 25) { console.error(`Beklenen en az 25 doğrulama, ${n} çalıştı`); process.exit(1); }
console.log(`Tüm kısayol-hesap testleri geçti (${n} doğrulama).`);
