/** Süreli paylaşım bağlantısı (F5) mantık testleri. */
import { SHARE_FRAME_SESSION_MS, SHARE_MAX_VIEWS_LIMIT, formatExpiry, isUsable, parseMaxViews, shareFrameAllowed, shareState, shareViewLimitReached, shareViewsLeft, summarizeShares, ttlToExpiresAt, watermarkText, type ShareRow } from "../src/lib/share";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const NOW = new Date("2026-01-15T12:00:00Z");
const HOUR = 3_600_000;

ok(ttlToExpiresAt(24, NOW).getTime() === NOW.getTime() + 24 * HOUR, "Süre → sona erme");

const row = (over: Partial<ShareRow>): ShareRow => ({
  id: 1, token: "a".repeat(48), kind: "report", reportId: 7, studyId: null, createdBy: 1,
  createdByName: "Dr A", expiresAt: new Date(NOW.getTime() + 2 * HOUR), revokedAt: null,
  accessCount: 0, lastAccessAt: null, createdAt: NOW, ...over,
});
const active = row({});
ok(isUsable(active, NOW) && shareState(active, NOW) === "aktif", "Aktif bağlantı");
ok(!isUsable(row({ expiresAt: new Date(NOW.getTime() - 1) }), NOW) && shareState(row({ expiresAt: new Date(NOW.getTime() - 1) }), NOW) === "suresi doldu", "Süresi dolmuş");
ok(!isUsable(row({ revokedAt: new Date(NOW.getTime() - 100) }), NOW) && shareState(row({ revokedAt: new Date(NOW.getTime() - 100) }), NOW) === "kapatildi", "Kapatılmış");
ok(isUsable(active, new Date(NOW.getTime() + 48 * HOUR)) === false, "Sonradan süresi dolar");

ok(formatExpiry(active, NOW).includes("saat"), `Biçim ${formatExpiry(active, NOW)}`);
ok(formatExpiry(row({ expiresAt: new Date(NOW.getTime() - 5) }), NOW) === "süresi doldu", "Bitti etiketi");

const rows = [active, row({ id: 2, expiresAt: new Date(NOW.getTime() - 1) }), row({ id: 3, revokedAt: new Date(NOW) })];
const s = summarizeShares(rows, NOW);
ok(s.total === 3 && s.active === 1 && s.expired === 1 && s.revoked === 1, `Özet ${JSON.stringify(s)}`);

ok(watermarkText("abcdef0123456789").startsWith("ATIKVIEWER · SÜRELİ PAYLAŞIM · ABCDEF01"), "Filigran metni token önekli");

// ── Azami görüntüleme sayısı (f-share) ──
const mvOk = (v: unknown): number | null | string => { const r = parseMaxViews(v); return r.ok ? r.value : "HATA"; };
ok(parseMaxViews(undefined).ok && mvOk(undefined) === null, "maxViews yok → sınırsız");
ok(mvOk(null) === null && mvOk("") === null && mvOk("  ") === null, "boş maxViews → sınırsız");
ok(mvOk(1) === 1 && mvOk(1000) === 1000 && mvOk(SHARE_MAX_VIEWS_LIMIT) === 1000, "sınır değerler geçer");
ok(mvOk("5") === 5 && mvOk(" 12 ") === 12, "metin tam sayı kabul edilir");
for (const bad of [0, -1, 1001, 1.5, Number.NaN, "abc", "1.5", "-3", "1e3", true, {}, []]) {
  const r = parseMaxViews(bad);
  ok(!r.ok, `geçersiz maxViews reddedilir: ${JSON.stringify(bad)}`);
}
const bad0 = parseMaxViews(0);
ok(!bad0.ok && bad0.error.includes("1–1000"), "hata metni aralığı yazar (sessiz sınırsız yok)");

const lim = (over: Partial<ShareRow>) => row({ maxAccessCount: 3, accessCount: 0, lastAccessAt: null, ...over });
ok(!shareViewLimitReached(lim({ accessCount: 2 })), "limit altında kapı açık");
ok(shareViewLimitReached(lim({ accessCount: 3 })), "limit dolunca kapı kapalı");
ok(shareViewLimitReached(lim({ accessCount: 9 })), "limit aşılmışsa da kapalı");
ok(!shareViewLimitReached(lim({ maxAccessCount: null, accessCount: 999 })), "sınırsızda sayaç limiti olmaz");
ok(!shareViewLimitReached(row({ accessCount: 999 })), "eski satır (alan yok) sınırsız sayılır");
ok(shareViewsLeft(lim({ accessCount: 1 })) === 2, "kalan hak hesaplanır");
ok(shareViewsLeft(lim({ accessCount: 5 })) === 0, "kalan hak 0'ın altına inmez");
ok(shareViewsLeft(lim({ maxAccessCount: null })) === null, "sınırsızda kalan hak null");

// Kare oturumu: limit dolmuş olsa bile son açılışın oturumunda kareler sunulur.
const lastOpen = new Date(NOW.getTime() - 1000);
ok(shareFrameAllowed(lim({ accessCount: 1 })), "limit dolmadan kare serbest");
ok(shareFrameAllowed(lim({ accessCount: 3, lastAccessAt: lastOpen }), NOW), "son oturumda kare sunulur");
ok(!shareFrameAllowed(lim({ accessCount: 3, lastAccessAt: lastOpen }), new Date(NOW.getTime() + SHARE_FRAME_SESSION_MS + 1)), "oturum bitince kare kesilir");
ok(!shareFrameAllowed(lim({ accessCount: 3, lastAccessAt: null }), NOW), "açılış hiç olmadıysa dolu limit kareyi de keser");
ok(shareFrameAllowed(lim({ maxAccessCount: null, accessCount: 50 }), NOW), "sınırsız bağlantıda kare her zaman serbest");

if (failed) { console.error(`${failed} paylaşım testi başarısız`); process.exit(1); }
console.log("Tüm paylaşım testleri geçti.");
