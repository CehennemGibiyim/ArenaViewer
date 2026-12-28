/**
 * Çalışma listesi görünüm tercihleri — GERÇEK PostgreSQL + gerçek rota.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   WORKLIST_PREFS_INTEGRATION=1 npm run test:worklist-prefs-integration
 *
 * Kanıtlanan: oturumsuz 401; kayıt yokken varsayılan + `worklistSource:"varsayilan"`;
 * geçerli yama 200 ve **başka istekte** okunur; kısmi yama diğer alanları ve sütun
 * görünürlüklerini korur; yalnız geçersiz alan 400 (sekme/durum/boolean/sütun);
 * uzun arama metni kırpılır; kısayol yaması görünümü, görünüm yaması kısayolları
 * **silmez**; kullanıcılar birbirini görmez; DELETE ikisini birlikte sıfırlar.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.WORKLIST_PREFS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: çalışma listesi tercihi entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… WORKLIST_PREFS_INTEGRATION=1 npm run test:worklist-prefs-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-worklist-prefs-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { inArray } = await import("drizzle-orm");
  const { users, userPreferences } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { DEFAULT_WORKLIST_PREFS, WORKLIST_SEARCH_MAX } = await import("../src/lib/worklistPrefs");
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

  type Body = {
    worklist?: { tab: string; status: string; q: string; mwlModality: string; mwlOpen: boolean; columns: Record<string, boolean> };
    worklistSource?: string;
    shortcuts?: Record<string, string[]>;
    error?: string;
  };

  try {
    const u1 = await mkUser(`wl-a-${tag}`);
    const u2 = await mkUser(`wl-b-${tag}`);
    const h1 = await cookieFor(u1);
    const h2 = await cookieFor(u2);

    // 1) Kimlik
    assert.equal((await get({})).status, 401, "oturumsuz 401");
    assert.equal((await patch({ worklist: { tab: "liste" } }, {})).status, 401, "oturumsuz yazma 401");

    // 2) Varsayılan
    const d0 = (await (await get(h1)).json()) as Body;
    assert.equal(d0.worklistSource, "varsayilan", "kayıt yokken kaynak varsayılan");
    assert.deepEqual(d0.worklist, DEFAULT_WORKLIST_PREFS, "varsayılan görünüm");

    // 3) Geçersiz gövdeler
    assert.equal((await patch({}, h1)).status, 400, "boş gövde 400");
    assert.equal((await patch({ worklist: {} }, h1)).status, 400, "boş görünüm nesnesi 400");
    assert.equal((await patch({ worklist: { tab: "uydurma" } }, h1)).status, 400, "geçersiz sekme 400");
    assert.equal((await patch({ worklist: { status: "yok" } }, h1)).status, 400, "geçersiz durum 400");
    assert.equal((await patch({ worklist: { mwlOpen: "evet" } }, h1)).status, 400, "boolean olmayan mwlOpen 400");
    assert.equal((await patch({ worklist: { columns: { uydurma: true } } }, h1)).status, 400, "bilinmeyen sütun 400");
    assert.equal((await patch({ worklist: { columns: { tarih: "false" } } }, h1)).status, 400, "boolean olmayan sütun 400");

    // 4) Kaydet + oku
    const s1 = await patch({ worklist: { tab: "pacs", status: "onayli", q: "kemik", mwlModality: "ct", mwlOpen: false } }, h1);
    assert.equal(s1.status, 200, "görünüm kaydedildi");
    const sb = (await s1.json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(sb.worklist.tab, "pacs");
    assert.equal(sb.worklist.mwlModality, "CT", "modalite normalize edilir");
    const r1 = (await (await get(h1)).json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(r1.worklist.tab, "pacs", "başka istekte okunur");
    assert.equal(r1.worklist.status, "onayli");
    assert.equal(r1.worklist.mwlOpen, false);
    assert.equal(r1.worklistSource, "hesap");

    // 5) Kısmi yama diğer alanları korur
    assert.equal((await patch({ worklist: { q: "toraks" } }, h1)).status, 200, "kısmi yama 200");
    const r2 = (await (await get(h1)).json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(r2.worklist.q, "toraks");
    assert.equal(r2.worklist.tab, "pacs", "kısmi yama sekmeyi korur");
    assert.equal(r2.worklist.status, "onayli", "kısmi yama durumu korur");

    // 5b) Sütun görünürlüğü: kısmi yama + başka istekte okuma, bilinmeyen atlanır
    const colSave = await patch({ worklist: { columns: { tarih: false, rapor: false, uydurma: true } } }, h1);
    assert.equal(colSave.status, 200, "sütun yaması 200");
    const colBody = (await colSave.json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(colBody.worklist.columns.tarih, false, "gizli sütun kaydedildi");
    assert.equal(colBody.worklist.columns.rapor, false, "ikinci gizli sütun kaydedildi");
    assert.equal(colBody.worklist.columns.hasta, true, "dokunulmayan sütun görünür kalır");
    assert.ok(!("uydurma" in colBody.worklist.columns), "bilinmeyen sütun yazılmaz");
    assert.equal(colBody.worklist.tab, "pacs", "sütun yaması diğer alanları korur");
    const r2b = (await (await get(h1)).json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(r2b.worklist.columns.tarih, false, "sütun tercihi başka istekte okunur");

    // 6) Uzun arama metni kırpılır (hata değil)
    const long = await patch({ worklist: { q: "b".repeat(WORKLIST_SEARCH_MAX + 25) } }, h1);
    assert.equal(long.status, 200, "uzun arama 200");
    const lb = (await long.json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(lb.worklist.q.length, WORKLIST_SEARCH_MAX, "arama metni 80'e kırpılır");

    // 7) Özellikler birbirini silmez
    assert.equal((await patch({ shortcuts: { rotate: ["t"] } }, h1)).status, 200, "kısayol yaması 200");
    const afterSc = (await (await get(h1)).json()) as Body & { worklist: NonNullable<Body["worklist"]> };
    assert.equal(afterSc.worklist.tab, "pacs", "kısayol yaması görünümü silmez");
    assert.equal(afterSc.worklist.columns.tarih, false, "kısayol yaması sütun tercihini silmez");
    assert.deepEqual(afterSc.shortcuts?.rotate, ["t"]);
    assert.equal((await patch({ worklist: { status: "taslak" } }, h1)).status, 200, "görünüm yaması 200");
    const afterWl = (await (await get(h1)).json()) as Body & { shortcuts?: Record<string, string[]> };
    assert.deepEqual(afterWl.shortcuts?.rotate, ["t"], "görünüm yaması kısayolları silmez");
    assert.equal(afterWl.worklist?.columns.tarih, false, "filtre yaması sütun tercihini silmez");

    // 8) Kullanıcı ayrımı
    const b2 = (await (await get(h2)).json()) as Body;
    assert.equal(b2.worklistSource, "varsayilan", "başka kullanıcı etkilenmez");
    assert.deepEqual(b2.worklist, DEFAULT_WORKLIST_PREFS);

    // 9) DELETE sıfırlar
    const d1 = (await (await del(h1)).json()) as Body;
    assert.deepEqual(d1.worklist, DEFAULT_WORKLIST_PREFS, "DELETE varsayılan görünümü döner");
    assert.deepEqual(d1.shortcuts, DEFAULT_SHORTCUTS, "DELETE kısayolları da sıfırlar");
    const afterDel = (await (await get(h1)).json()) as Body;
    assert.equal(afterDel.worklistSource, "varsayilan", "silme sonrası kaynak varsayılan");

    console.log("PASS Çalışma listesi tercihleri: 401 → varsayılan → 400×6 → kaydet/oku → kısmi koruma → sütun görünürlüğü → kırpma → özellikler birbirini silmez → kullanıcı ayrımı → DELETE.");
  } finally {
    if (created.length) {
      await db.delete(userPreferences).where(inArray(userPreferences.userId, created)).catch(() => {});
      await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

void main();
