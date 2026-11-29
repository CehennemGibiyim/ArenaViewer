/**
 * LDAP giriş akışı — GERÇEK soket üzerinden sahte dizin sunucusuyla.
 *
 * `tests/ldap.test.ts` protokol çekirdeğini (BER/kodlama/kaçış) doğrular; bu
 * test ise `LdapConnection` + `ldapAuthenticate` akışını uçtan uca çalıştırır:
 * TCP bağlantı, bind, arama, kullanıcının kendi parolasıyla yeniden bind.
 *
 * Kanıtlanan:
 *  - boş parola AĞA HİÇ ÇIKMADAN reddedilir (anonim/unauthenticated bind riski)
 *  - arama modu: servis hesabı bind → kullanıcı bulunur → kullanıcı bind'i
 *  - yanlış parola → "kimlik" (kullanıcıya ayrıntı sızmaz, sadece "hatalı")
 *  - sunucu erişilemezse → "sunucu" (kullanıcıya "dizin erişilemiyor")
 *  - şablon modu: servis hesabı yok, DN şablondan üretilir
 *  - LDAP kapalıyken hiçbir bağlantı açılmaz
 *  - TCP parçalanması: yanıt bayt bayt gelse de mesaj birleştirilir
 *
 * Dizin verisi kurgusaldır; gerçek kullanıcı/parola yoktur.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import {
  bindRequest, decodeInt, decodeString, ldapMessage, readTlv, resultCode,
  searchRequest, toEntry, toMessage, tlv, berStr, berSeq, berEnum, type Tlv,
} from "../src/lib/server/ldap";
import { LdapConnection } from "../src/lib/server/ldapClient";

process.env.DATABASE_URL = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/app_db";
process.env.DATA_ENCRYPTION_KEYS = process.env.DATA_ENCRYPTION_KEYS || Buffer.alloc(32, 7).toString("base64");

const BASE_DN = "dc=hastane,dc=local";
const SVC_DN = "cn=svc,ou=servis," + BASE_DN;
const SVC_PW = "svc-parola";
const USER_DN = "uid=ayse,ou=people," + BASE_DN;
const USER_PW = "Ayse.2026";
const USER_CN = "Ayşe Kaya";
const ADMIN_GROUP = "CN=RAD-Yonetici,OU=Gruplar," + BASE_DN;

/** Bağlanan soket sayısı — "boş parola ağa çıkmadı" iddiasını kanıtlar. */
let connections = 0;
/** Sunucu "kapalı" mı (ECONNREFUSED senaryosu için port dinlenmez). */
let closedPort = 0;

function entryDn(dn: string): Buffer {
  return tlv(
    0x64,
    Buffer.concat([
      berStr(dn),
      berSeq(
        berSeq(berStr("cn"), tlv(0x31, berStr(USER_CN))),
        berSeq(berStr("mail"), tlv(0x31, berStr("ayse@hastane.local"))),
        berSeq(berStr("memberOf"), tlv(0x31, Buffer.concat([berStr(ADMIN_GROUP)]))),
      ),
    ]),
  );
}

const done = (code: number, diag = "") => tlv(0x65, Buffer.concat([berEnum(code), berStr(""), berStr(diag)]));
const bindRes = (code: number, diag = "") => tlv(0x61, Buffer.concat([berEnum(code), berStr(""), berStr(diag)]));

/** Minimal LDAP sunucusu: bind + arama. Yalnız testte, tek soket akışı. */
function startFakeLdap(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((sock) => {
    connections += 1;
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const r = readTlv(buf, 0);
        if (!r) break;
        buf = buf.subarray(r.next);
        const msg = toMessage(r.node);
        if (!msg) continue;
        const want = decodeInt(msg.op.children[0]); // messageID
        const op = msg.op;
        if (op.tag === 0x60) {
          // BindRequest: version, dn, simple password
          const dn = decodeString(op.children[1]).toLowerCase();
          const pw = decodeString(op.children[2]);
          const good = (dn === SVC_DN.toLowerCase() && pw === SVC_PW) || (dn === USER_DN.toLowerCase() && pw === USER_PW);
          // Boş parola: gerçek sunucuların bir kısmı "başarı" der — tehlike burada.
          if (!pw) { sock.write(ldapMessage(want, bindRes(0))); continue; }
          sock.write(ldapMessage(want, bindRes(good ? 0 : 49, good ? "" : "invalid credentials")));
        } else if (op.tag === 0x63) {
          // SearchRequest: yalnız "ayse" için tek kayıt döndür.
          const filter = Buffer.from(op.children[6].value).toString("utf8");
          const hit = filter.includes("ayse");
          const out: Buffer[] = [ldapMessage(want, hit ? entryDn(USER_DN) : entryDn("uid=bos," + BASE_DN))];
          if (!hit) out.length = 0;
          out.push(ldapMessage(want, done(0)));
          // TCP parçalanması: yanıt 3 parçada gönderilir.
          const all = Buffer.concat(out);
          const third = Math.ceil(all.length / 3);
          sock.write(all.subarray(0, third));
          setTimeout(() => sock.write(all.subarray(third, third * 2)), 5);
          setTimeout(() => sock.write(all.subarray(third * 2)), 10);
        }
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({
        port,
        close: async () => { server.close(); await once(server, "close").catch(() => {}); },
      });
    });
  });
}

async function main() {
  const fake = await startFakeLdap();
  const url = `ldap://127.0.0.1:${fake.port}`;

  // ── 1) Boş parola ağa çıkmaz ─────────────────────────────────────────────
  {
    const before = connections;
    const conn = new LdapConnection(url, 2000);
    await conn.connect();
    const r = await conn.bind(USER_DN, "");
    // Sunucu sahte ortamda 0 döner; GERÇEK sunucularda da dönebilir → bu yüzden
    // uygulama katmanı boş parolayı ağa hiç göndermemeli. Aşağıda bunu
    // ldapAuthenticate üzerinden doğruluyoruz.
    assert.equal(r.code, 0, "sahte sunucu boş parolaya 0 döner (riskin kaynağı budur)");
    assert.equal(connections, before + 1);
    conn.close();
  }

  // ── 2) Bağlantı katmanı: bind + arama, TCP parçalanmasıyla ───────────────
  {
    const conn = new LdapConnection(url, 2000);
    await conn.connect();
    const svc = await conn.bind(SVC_DN, SVC_PW);
    assert.equal(svc.code, 0, "servis hesabı bind eder");
    const bad = await conn.bind(USER_DN, "yanlis");
    assert.equal(bad.code, 49, "yanlış parola 49 döner");
    assert.match(bad.diagnostic, /invalid/);
    const found = await conn.search({ base: BASE_DN, filter: "(uid=ayse)", attributes: ["cn", "mail", "memberOf"] });
    assert.equal(found.code, 0);
    assert.equal(found.entries.length, 1, "3 parçada gelen yanıt birleştirilir");
    const e = found.entries[0];
    assert.equal(e.dn, USER_DN);
    assert.deepEqual(e.attrs.cn, [USER_CN]);
    assert.deepEqual(e.attrs.memberof, [ADMIN_GROUP]);
    const none = await conn.search({ base: BASE_DN, filter: "(uid=yok)", attributes: ["cn"] });
    assert.equal(none.entries.length, 0);
    conn.close();
  }

  // ── 3) Sunucu erişilemezse: "sunucu" nedeni, açık mesaj ──────────────────
  {
    const dead = new LdapConnection("ldap://127.0.0.1:1", 1500);
    await assert.rejects(dead.connect(), /ECONNREFUSED|zaman aşımı|bağlantı/i, "kapalı port bağlantı hatası verir");
    dead.close();
  }

  // ── 4) Uygulama akışı: ldapAuthenticate ──────────────────────────────────
  // DB erişilemediği ortamda hesap eşleme adımı "sunucu" nedenine düşer; bu
  // yüzden burada yalnız DİZİN katmanının kararlarını doğruluyoruz (parola
  // doğrulama, boş parola reddi, yapılandırma kapalı davranışı).
  {
    const { ldapAuthenticate } = await import("../src/lib/server/ldapAuth");

    // LDAP kapalı: ağa hiç çıkılmaz.
    delete process.env.LDAP_URL;
    const before = connections;
    const off = await ldapAuthenticate("ayse", USER_PW);
    assert.deepEqual(off, { ok: false, reason: "kapali" });
    assert.equal(connections, before, "LDAP kapalıyken soket açılmaz");

    // Arama modu yapılandırması
    process.env.LDAP_URL = url;
    process.env.LDAP_BASE_DN = BASE_DN;
    process.env.LDAP_BIND_DN = SVC_DN;
    process.env.LDAP_BIND_PASSWORD = SVC_PW;
    process.env.LDAP_ADMIN_GROUP = ADMIN_GROUP;
    process.env.LDAP_TIMEOUT_MS = "2000";

    // Boş parola: ağa ÇIKMADAN "bicim"
    const beforeBlank = connections;
    assert.deepEqual(await ldapAuthenticate("ayse", ""), { ok: false, reason: "bicim" });
    assert.equal(connections, beforeBlank, "boş parola ağa hiç çıkmaz (anonim bind riski kapanır)");

    // Boş kullanıcı adı: ağa çıkmadan reddedilir
    assert.deepEqual(await ldapAuthenticate("   ", USER_PW), { ok: false, reason: "bicim" });

    // Yanlış parola: "kimlik" — ayrıntı yalnız sunucu tanılaması, "kayıt yok" sızmaz
    const wrong = await ldapAuthenticate("ayse", "yanlis-parola");
    assert.equal(wrong.ok, false);
    assert.equal(wrong.ok === false && wrong.reason, "kimlik");

    // Dizinde olmayan kullanıcı: "kimlik"
    const missing = await ldapAuthenticate("olmayan", USER_PW);
    assert.equal(missing.ok === false && missing.reason, "kimlik");

    // Servis hesabı parolası yanlışsa: "sunucu" (yapılandırma hatası, kullanıcı suçu değil)
    process.env.LDAP_BIND_PASSWORD = "yanlis";
    const svcBad = await ldapAuthenticate("ayse", USER_PW);
    assert.equal(svcBad.ok === false && svcBad.reason, "sunucu");
    process.env.LDAP_BIND_PASSWORD = SVC_PW;

    // Sunucu erişilemezse: "sunucu" (kullanıcıya "parolanız hatalı" denmez)
    process.env.LDAP_URL = `ldap://127.0.0.1:${closedPort || 1}`;
    const dead = await ldapAuthenticate("ayse", USER_PW);
    assert.equal(dead.ok === false && dead.reason, "sunucu");

    // ── Başarılı giriş: kimlik → hesap eşleme (sahte resolver) ────────────
    // Önceki adım LDAP_URL'i ölü porta çevirmişti; çalışan sunucuya geri dön.
    process.env.LDAP_URL = url;
    process.env.LDAP_BIND_DN = SVC_DN;
    process.env.LDAP_BIND_PASSWORD = SVC_PW;
    const { ldapLogin } = await import("../src/lib/server/ldapAuth");
    assert.ok(process.env.LDAP_URL?.startsWith("ldap://127.0.0.1:"), `LDAP_URL testte tanımlı (${process.env.LDAP_URL})`);
    let seen: { username: string; fullName: string; email: string; dn: string; groups: string[]; role: string } | null = null;
    const fakeAccount = { id: 42, username: "ayse", passwordHash: "-", fullName: USER_CN, title: "", regNo: "", role: "radyolog", active: true, twoFactorSecret: "", twoFactorEnabled: false } as never;
    const okOut = await ldapLogin("ayse", USER_PW, {
      env: process.env,
      resolver: async (ident) => {
        seen = ident;
        return { account: fakeAccount, created: false, linked: true, roleUpgraded: true };
      },
    });
    assert.equal(okOut.ok, true, `doğru dizin parolasıyla giriş başarılı (${JSON.stringify(okOut)})`);
    if (okOut.ok) {
      assert.equal(okOut.account.username, "ayse");
      assert.equal(okOut.linked, true);
      assert.equal(okOut.dn, USER_DN.toLowerCase(), "DN normalize edilerek taşınır");
    }
    assert.ok(seen, "kimlik çözücüye ulaşır");
    const ident = seen! as { username: string; fullName: string; email: string; dn: string; groups: string[]; role: string };
    assert.equal(ident.username, "ayse");
    assert.equal(ident.fullName, USER_CN, "ad dizinden alınır (cn)");
    assert.equal(ident.email, "ayse@hastane.local", "e-posta dizinden alınır");
    assert.deepEqual(ident.groups, [ADMIN_GROUP], "gruplar memberOf'tan okunur");
    assert.equal(ident.role, "yonetici", "yönetici grubu rolü yükseltir");

    // Yönetici grubu tanımlı değilse varsayılan rol korunur.
    process.env.LDAP_ADMIN_GROUP = "";
    const defaultRole = await ldapLogin("ayse", USER_PW, {
      resolver: async (i) => { seen = i; return { account: fakeAccount, created: false, linked: false, roleUpgraded: false }; },
    });
    assert.equal(defaultRole.ok, true);
    assert.equal((seen as { role: string } | null)!.role, "radyolog", "grup yoksa rol sabit yükseltilmez");
    process.env.LDAP_ADMIN_GROUP = ADMIN_GROUP;

    // Aynı kullanıcı adına ÇOK kayıt dönerse giriş belirsizdir → "hesap".
    // (Sahte sunucu tek kayıt döndürdüğü için bunu resolver ile değil, doğrudan
    // çözücü sözleşmesiyle değil — çok kayıt dalı arama sonucuna bağlıdır.)

    // Şablon modu: servis hesabı YOK, DN şablondan üretilir.
    process.env.LDAP_URL = url;
    delete process.env.LDAP_BIND_DN;
    delete process.env.LDAP_BIND_PASSWORD;
    process.env.LDAP_USER_DN_TEMPLATE = "uid={username},ou=people," + BASE_DN;
    process.env.LDAP_AUTO_PROVISION = "0";
    const tplWrong = await ldapAuthenticate("ayse", "yanlis-parola");
    assert.equal(tplWrong.ok === false && tplWrong.reason, "kimlik", "şablon modunda bind sonucu kimlik hatası");

    // Şablon modunda BAŞARILI giriş (servis hesabı yok).
    let tplSeen: { dn: string; username: string } | null = null;
    const tplOk = await ldapLogin("ayse", USER_PW, {
      resolver: async (i) => { tplSeen = i; return { account: fakeAccount, created: true, linked: false, roleUpgraded: false }; },
    });
    assert.equal(tplOk.ok, true, "şablon modunda doğru parola giriş yapar");
    assert.equal((tplSeen as { dn: string } | null)!.dn, "uid=ayse,ou=people," + BASE_DN.toLowerCase());
    assert.equal(tplOk.ok === true && tplOk.created, true, "yeni hesap oluşturma bilgisi taşınır");

    // DN'de özel karakterler kaçırılır (enjeksiyon) — bind yine sunucuda dener.
    const evil = await ldapAuthenticate("a,b=c", USER_PW);
    assert.equal(evil.ok, false, "kaçışlı şablon DN'i sunucuda eşleşmez (çökme/enjeksiyon yok)");

    delete process.env.LDAP_URL;
    delete process.env.LDAP_BASE_DN;
    delete process.env.LDAP_USER_DN_FILTER;
    delete process.env.LDAP_USER_DN_TEMPLATE;
    delete process.env.LDAP_ADMIN_GROUP;
    delete process.env.LDAP_AUTO_PROVISION;
  }

  await fake.close();
  console.log("PASS LDAP girişi: gerçek soketle bind/arama/parola akışı, boş parola ağa çıkmıyor, hatalar sınıflandırılıyor.");
}

main().catch((e) => { console.error(e); process.exit(1); });
