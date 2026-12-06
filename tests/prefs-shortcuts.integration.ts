/**
 * Kısayolların hesaba bağlanması — GERÇEK PostgreSQL + gerçek rota.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   PREFS_SHORTCUTS_INTEGRATION=1 npm run test:prefs-shortcuts-integration
 *
 * Kanıtlanan: oturumsuz 401; kısayol yokken varsayılan + `varsayilan` kaynağı;
 * kısmi kayıt (tek eylem) diğer eylemleri bozmaz; kaydedilen harita başka
 * istekte okunur; çakışan tuş **409** ile reddedilir ve **yazılmaz**; geçersiz
 * gövde 400; yalnız tema yaması kısayolları korur; kullanıcılar birbirinin
 * atamasını görmez; DELETE hem tercihi hem hesap kısayollarını sıfırlar.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.PREFS_SHORTCUTS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: kısayol-hesap entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… PREFS_SHORTCUTS_INTEGRATION=1 npm run test:prefs-shortcuts-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-prefs-shortcuts-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { inArray } = await import("drizzle-orm");
  const { users, userPreferences } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { DEFAULT_SHORTCUTS } = await import("../src/lib/shortcuts");
  const route = await import("../src/app/api/profile/preferences/route");

  const tag = randomUUID().slice(0, 8);
  const created: number[] = [];

  const mkUser = async (username: string) => {
    const ins = await db.insert(users).values({
      username, passwordHash: "-", fullName: username, role: "radyolog", active: true,
    }).returning({ id: users.id });
    created.push(ins[0].id);
    return ins[0].id;
  };
  const cookieFor = async (uid: number) => {
    const rec = await createSession({ userId: uid, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    assert.ok(rec, "oturum açıldı");
    const cookie = issueSessionCookie(uid, rec.id, 60 * 60_000);
    assert.ok(cookie);
    return { cookie: `${SESSION_COOKIE}=${cookie}` };
  };

  const url = "http://localhost/api/profile/preferences";
  const get = (h: Record<string, string>) => route.GET(new NextRequest(url, { headers: h }));
  const patch = (body: unknown, h: Record<string, string>) =>
    route.PATCH(new NextRequest(url, { method: "PATCH", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body) }));
  const del = (h: Record<string, string>) => route.DELETE(new NextRequest(url, { method: "DELETE", headers: h }));

  try {
    const u1 = await mkUser(`ps-a-${tag}`);
    const u2 = await mkUser(`ps-b-${tag}`);
    const h1 = await cookieFor(u1);
    const h2 = await cookieFor(u2);

    // 1) Kimlik
    assert.equal((await get({})).status, 401, "oturumsuz 401");
    assert.equal((await patch({ shortcuts: { rotate: ["t"] } }, {})).status, 401, "oturumsuz yazma 401");

    // 2) Başlangıç: hesapta kısayol yok → varsayılan
    const d0 = await get(h1);
    assert.equal(d0.status, 200);
    const b0 = (await d0.json()) as {
      prefs: { theme: string }; shortcuts: Record<string, string[]>; shortcutsSource: string;
      shortcutsDefault: Record<string, string[]>;
    };
    assert.equal(b0.shortcutsSource, "varsayilan", "kayıt yokken kaynak varsayılan");
    assert.deepEqual(b0.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate, "varsayılan rotasyon tuşu");
    assert.deepEqual(b0.shortcutsDefault.sliceUp, DEFAULT_SHORTCUTS.sliceUp, "varsayılanlar yanıtta");

    // 3) Geçersiz gövde
    assert.equal((await patch({}, h1)).status, 400, "boş gövde 400");
    assert.equal((await patch({ shortcuts: {} }, h1)).status, 400, "boş kısayol nesnesi 400");
    assert.equal((await patch({ shortcuts: { rotate: "t" } }, h1)).status, 400, "dizi olmayan atama 400");
    assert.equal((await patch({ shortcuts: { uydurma: ["z"] } }, h1)).status, 400, "bilinmeyen eylem 400");

    // 4) Kısmi kayıt: yalnız rotate değişir
    const s1 = await patch({ shortcuts: { rotate: ["t", "T2"] } }, h1);
    assert.equal(s1.status, 200, "kısayol kaydedildi");
    const sb1 = (await s1.json()) as { shortcuts: Record<string, string[]> };
    assert.deepEqual(sb1.shortcuts.rotate, ["t", "T2"], "normalize edilmiş atama yanıtta");
    assert.deepEqual(sb1.shortcuts.flipH, DEFAULT_SHORTCUTS.flipH, "gönderilmeyen eylem varsayılanda");
    const r1 = (await (await get(h1)).json()) as { shortcuts: Record<string, string[]>; shortcutsSource: string; prefs: { theme: string } };
    assert.deepEqual(r1.shortcuts.rotate, ["t", "T2"], "başka istekte okunur (cihazlar arası)");
    assert.equal(r1.shortcutsSource, "hesap", "kaynak hesap olarak bildirilir");

    // 5) Çakışma 409 ve **yazılmaz**
    const clash = await patch({ shortcuts: { flipV: ["t"] } }, h1);
    assert.equal(clash.status, 409, "çakışan tuş 409");
    const cb = (await clash.json()) as { error: string; conflicts: { key: string; actions: string[] }[] };
    assert.ok(cb.error.includes("t"), "hata çakışan tuşu yazar");
    assert.equal(cb.conflicts[0].key, "t");
    assert.deepEqual(cb.conflicts[0].actions.sort(), ["flipV", "rotate"], "çakışan eylemler listelenir");
    const afterClash = (await (await get(h1)).json()) as { shortcuts: Record<string, string[]> };
    assert.deepEqual(afterClash.shortcuts.flipV, DEFAULT_SHORTCUTS.flipV, "reddedilen yama yazılmadı");

    // 6) Yalnız tema yaması kısayolları korur
    const t1 = await patch({ theme: "slate-light" }, h1);
    assert.equal(t1.status, 200, "tema kaydedildi");
    const afterTheme = (await (await get(h1)).json()) as { prefs: { theme: string }; shortcuts: Record<string, string[]> };
    assert.equal(afterTheme.prefs.theme, "slate-light");
    assert.deepEqual(afterTheme.shortcuts.rotate, ["t", "T2"], "tema yaması kısayolları silmez");

    // 7) Eylemi kapatma (boş liste) geçerlidir
    assert.equal((await patch({ shortcuts: { flipH: [] } }, h1)).status, 200, "boş liste kabul edilir");
    const afterClear = (await (await get(h1)).json()) as { shortcuts: Record<string, string[]> };
    assert.deepEqual(afterClear.shortcuts.flipH, [], "eylem kısayolsuz kalır");

    // 8) Kullanıcı ayrımı
    const b2 = (await (await get(h2)).json()) as { shortcuts: Record<string, string[]>; shortcutsSource: string };
    assert.deepEqual(b2.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate, "başka kullanıcı etkilenmez");
    assert.equal(b2.shortcutsSource, "varsayilan");

    // 9) DELETE sıfırlar
    const d1 = await del(h1);
    assert.equal(d1.status, 200);
    const db1 = (await d1.json()) as { shortcuts: Record<string, string[]> };
    assert.deepEqual(db1.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate, "DELETE varsayılan kısayolları döner");
    const afterDel = (await (await get(h1)).json()) as { shortcutsSource: string; shortcuts: Record<string, string[]> };
    assert.equal(afterDel.shortcutsSource, "varsayilan", "silme sonrası kaynak varsayılan");
    assert.deepEqual(afterDel.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate);

    console.log("PASS Kısayol-hesap: 401 → 400 (4) → kısmi kayıt → okuma → çakışma 409 (yazılmaz) → tema korur → eylem kapatma → kullanıcı ayrımı → DELETE.");
  } finally {
    if (created.length) {
      await db.delete(userPreferences).where(inArray(userPreferences.userId, created)).catch(() => {});
      await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

void main();
