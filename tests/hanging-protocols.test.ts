/**
 * Özel asma protokolleri — sunucu saklaması + kurum paylaşımı saf çekirdeği (v-hanging).
 *
 * Sözleşme: eşleştirme sırası kendi > paylaşılan > sistem (aynı kimlikte ilk
 * liste kazanır); `sys-` kimlikli kural kullanıcı listesine giremez; geçersiz
 * liste kaydetmeye dönüştürülmez (null); paylaşım kayıtları sahibine bağlıdır.
 */
import {
  findMatchingHangingProtocol,
  parseSharedList,
  resolveProtocolList,
  sanitizeMineForSave,
  sharedRemove,
  sharedUpsert,
  HANGING_MINE_MAX,
  HANGING_SHARED_MAX,
  SYSTEM_HANGING_PROTOCOLS,
} from "../src/lib/hangingProtocols";
import { hangingSharedKey, hangingUserKey } from "../src/lib/server/hangingProtocolRepo";
import type { HangingProtocolRule, HangingProtocolShare, SeriesData } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const rule = (id: string, o: Partial<HangingProtocolRule> = {}): HangingProtocolRule => ({
  id,
  name: `Kural ${id}`,
  description: "test",
  isSystem: false,
  match: { modalities: ["CT"] },
  layout: "1x1",
  cells: [{ cellIndex: 0, seriesMatcher: { modality: "CT", sequenceIndex: 0 } }],
  ...o,
});

const share = (id: string, ownerId: number, o: Partial<HangingProtocolShare> = {}): HangingProtocolShare => ({
  protocol: rule(id),
  ownerId,
  ownerName: `Kullanıcı ${ownerId}`,
  sharedAt: "2026-12-30T10:00:00.000Z",
  ...o,
});

// ── resolveProtocolList: öncelik + kimlik tekilleme ──
const mine = [rule("mine-1")];
const shared = [rule("mine-1", { name: "Paylaşılan kopya" }), rule("shared-1")];
const all = resolveProtocolList(mine, shared);
ok(all[0].id === "mine-1" && all[0].name === "Kural mine-1", "kendi protokol paylaşılan kopyayı ezer (aynı id)");
ok(all.some((r) => r.id === "shared-1"), "paylaşılan protokol listede");
ok(all.filter((r) => r.id === "sys-ct-chest").length === 1, "sistem protokolleri sonda bir kez");
ok(all[all.length - 1].id.startsWith("sys-"), "sistem kuralları en sonda");
ok(resolveProtocolList([], []).length === SYSTEM_HANGING_PROTOCOLS.length, "boş listelerde yalnız sistemler");

// ── sanitizeMineForSave ──
const good = sanitizeMineForSave([rule("a"), rule("b", { isSystem: true })]);
ok(good !== null && good.length === 2 && good.every((r) => r.isSystem === false), "geçerli liste: isSystem zorla false");
ok(sanitizeMineForSave([rule("a"), rule("a")])?.length === 1, "yinelenen id tekilleştirilir");
ok(sanitizeMineForSave([rule("sys-ct-chest")]) === null, "sys- kimlikli kural reddedilir");
ok(sanitizeMineForSave([{ id: "a" }]) === null, "eksik alanlı kural reddedilir (uydurma yok)");
ok(sanitizeMineForSave("dizi değil") === null, "dizi olmayan girdi reddedilir");
ok(sanitizeMineForSave(Array.from({ length: HANGING_MINE_MAX + 1 }, (_, i) => rule(`r${i}`))) === null, "100'den fazla kural reddedilir");
ok(sanitizeMineForSave([rule("kotu", { match: { modalities: ["CT"], seriesDescriptionRegex: "(" } })]) === null, "bozuk regex reddedilir");

// ── parseSharedList ──
const parsed = parseSharedList([
  share("s1", 7),
  { protocol: rule("sys-x"), ownerId: 7, ownerName: "A", sharedAt: "2026-01-01" },
  { protocol: rule("s2"), ownerId: 0, ownerName: "A", sharedAt: "2026-01-01" },
  { protocol: rule("s3"), ownerId: 1.5, ownerName: "A", sharedAt: "2026-01-01" },
  { protocol: rule("s4"), ownerId: 7, ownerName: "", sharedAt: "2026-01-01" },
  "çöp",
]);
ok(parsed.shares.length === 1 && parsed.shares[0].protocol.id === "s1", "geçerli paylaşım kaydı alınır");
ok(parsed.dropped === 5, `bozuk kayıtlar sayılır (dropped=${parsed.dropped}, beklenen 5)`);
ok(parseSharedList(null).dropped === 0, "dizi olmayan girdi boş liste, düşürme yok");

// ── sharedUpsert / sharedRemove ──
let list: HangingProtocolShare[] = [];
list = sharedUpsert(list, share("p1", 7)) ?? [];
ok(list.length === 1, "yeni paylaşım eklenir");
const updated = sharedUpsert(list, share("p1", 7, { sharedAt: "2026-12-30T11:00:00.000Z" }));
ok(updated !== null && updated.length === 1 && updated[0].sharedAt.endsWith("11:00:00.000Z"), "aynı id+sahip güncellenir");
const otherOwner = sharedUpsert(list, share("p1", 9));
ok(otherOwner !== null && otherOwner.length === 2, "aynı id farklı sahip ayrı kayıt");
const full = Array.from({ length: HANGING_SHARED_MAX }, (_, i) => share(`f${i}`, 7));
ok(sharedUpsert(full, share("yeni", 7)) === null, "dolu paylaşım listesine ekleme null");
ok(sharedUpsert(full, share("f0", 7)) !== null, "dolu listede güncelleme serbest");
const removed = sharedRemove(otherOwner ?? [], "p1", 9);
ok(removed.length === 1 && removed[0].ownerId === 7, "yalnız sahibin kaydı kaldırılır");
ok(sharedRemove(otherOwner ?? [], "p1", 42).length === 2, "başkasının kaydına dokunulmaz");

// ── findMatchingHangingProtocol: verilen liste + eşleştirme ──
const series = { id: "s1", modality: "CT", bodyPart: "CHEST", description: "CHEST ROUTINE", studyUid: "1.2.3", tags: [] } as unknown as SeriesData;
const sib = (id: string) => ({ ...series, id }) as unknown as SeriesData;
const custom = rule("custom-ct", { match: { modalities: ["CT"] } });
ok(findMatchingHangingProtocol(series, [series], [custom])?.id === "custom-ct", "özel kural eşleşir");
ok(findMatchingHangingProtocol(series, [series], [rule("mr", { match: { modalities: ["MR"] } })]) === null, "modalite uymazsa eşleşmez");
const withRegex = rule("rx", { match: { modalities: ["CT"], seriesDescriptionRegex: "ABDOMEN" } });
ok(findMatchingHangingProtocol(series, [series], [withRegex]) === null, "seri açıklaması regex'i uymazsa eşleşmez");
const minCount = rule("mc", { match: { modalities: ["CT"], minSeriesCount: 3 } });
ok(findMatchingHangingProtocol(series, [series], [minCount]) === null, "minSeriesCount tutmazsa eşleşmez");
ok(findMatchingHangingProtocol(series, [series, sib("s2"), sib("s3")], [minCount])?.id === "mc", "minSeriesCount tutarsa eşleşir");

// ── depo anahtarları ──
ok(hangingUserKey(42) === "hanging.user.42", "kullanıcı anahtarı sabit şablon");
ok(hangingSharedKey("MERKEZ") === "hanging.shared.MERKEZ", "kurum anahtarı sabit şablon");
ok(hangingSharedKey("") === null && hangingSharedKey("   ") === null, "kurumsuz paylaşım anahtarı yok");

if (failed > 0) {
  console.error(`\nFAIL hanging-protocols: ${failed} kontrol başarısız`);
  process.exit(1);
}
console.log("\nPASS hanging-protocols: tüm kontroller geçti");
