/**
 * Kurumsal dış servis adaptörleri (NES / OIDC-SAML / SMTP-SMS / C-STORE).
 *
 * Kapsam: mod seçimi (sahte/gerçek/yarım → fail-closed), sır sızdırmama,
 * sahte servislerin deterministik ve **ne yapmadığını yazan** makbuzları,
 * açık yönlendirme koruması, alıcı maskeleme, sunucu sınamaları (ağ yok) ve
 * API/arayüz bağlantı değişmezleri.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PROVIDER_SPECS, containsSecretValues, maskDestination, mockCstore, mockIdentity, mockMessage, mockSignature,
  probeMock, probeSample, providerStatus, providerStatuses, safeReturnPath, summarizeModes, validateMessage,
  type CstoreRequest, type EnvLike, type OutboundMessage,
} from "../src/lib/integrationAdapters";
import {
  beginIdentity, dispatchMessage, probeProvider, providerSnapshot, requestCstore, requestSignature, safeHost,
} from "../src/lib/server/integrationProviders";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const empty: EnvLike = {};
const full: EnvLike = {
  NES_GATEWAY_URL: "https://nes.kurum.invalid", NES_API_KEY: "gizli-nes-anahtari",
  OIDC_ISSUER: "https://sso.kurum.invalid", OIDC_CLIENT_ID: "atikviewer", OIDC_CLIENT_SECRET: "gizli-oidc-sirri",
  MESSAGING_GATEWAY_URL: "https://sms.kurum.invalid", CSTORE_BRIDGE_URL: "http://127.0.0.1:8090",
};
const partial: EnvLike = { NES_GATEWAY_URL: "https://nes.kurum.invalid", OIDC_ISSUER: "https://sso.kurum.invalid" };

// ── mod seçimi ──
eq(providerStatuses(empty).map((s) => s.mode), ["mock", "mock", "mock", "mock"], "değişken yoksa hepsi sahte servis");
eq(providerStatuses(full).map((s) => s.mode), ["live", "live", "live", "live"], "tüm değişkenler tanımlıysa gerçek servis");
eq(providerStatus("signature", partial).mode, "disabled", "yarım yapılandırma yapılandırılmamış sayılır (fail-closed)");
eq(providerStatus("signature", partial).missing, ["NES_API_KEY"], "eksik değişken adı raporlanır");
eq(providerStatus("identity", partial).missing, ["OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"], "başka sağlayıcının değişkeni karışmaz");
ok(providerStatus("identity", partial).reason.includes("sahte servise düşülmez"), "gerekçe fail-closed davranışını yazar");
eq(providerStatus("messaging", partial).mode, "mock", "kendi değişkeni hiç tanımlı olmayan sağlayıcı sahte serviste kalır");
eq(summarizeModes(providerStatuses(empty)), { mock: 4, live: 0, disabled: 0 }, "mod sayımı");
ok(PROVIDER_SPECS.every((s) => s.mockLimit.length > 20), "her sağlayıcı sahte servisin sınırını yazar");

// ── sır sızdırmama ──
const snap = providerSnapshot(full);
eq(containsSecretValues(snap, full), [], "durum yanıtı hiçbir sır değeri içermez");
ok(!JSON.stringify(snap).includes("gizli-nes-anahtari"), "API yanıtı jetonu taşımaz");

// ── NES ──
const hash = "a".repeat(64);
const sig = mockSignature({ contentHash: hash, signerName: "Dr. Test", method: "nes-nitelikli" });
ok(sig.ok && sig.mode === "mock" && sig.reference.startsWith("MOCK-NES-"), "sahte imza makbuz üretir");
eq(sig, mockSignature({ contentHash: hash, signerName: "Dr. Test" }), "sahte imza deterministik");
ok(sig.detail.includes("ÜRETİLMEDİ"), "makbuz nitelikli imza üretilmediğini yazar");
ok(!mockSignature({ contentHash: "kısa", signerName: "Dr. Test" }).ok, "geçersiz özet reddedilir");
ok(!mockSignature({ contentHash: hash, signerName: "  " }).ok, "boş imza sahibi reddedilir");

// ── kimlik ──
eq(safeReturnPath("//evil.example"), null, "protokol-göreli açık yönlendirme reddedilir");
eq(safeReturnPath("http://evil.example"), null, "mutlak URL reddedilir");
eq(safeReturnPath("/rapor/5?x=1"), "/rapor/5?x=1", "göreli yol kabul edilir");
const id1 = mockIdentity({ returnTo: "/rapor/5", seed: "s" });
const id2 = mockIdentity({ returnTo: "/rapor/5", seed: "s" });
ok(id1.ok && id1.state === id2.state && id1.authorizeUrl.includes(id1.state), "sahte kimlik akışı deterministik state üretir");
ok(id1.detail.includes("VERİLMEZ"), "sahte OIDC gerçek bilet vermediğini yazar");
ok(!mockIdentity({ returnTo: "//evil" }).ok, "açık yönlendirme kimlik akışında reddedilir");

// ── mesaj ──
const mail: OutboundMessage = { channel: "email", to: "ayse@ornek.com", subject: "Kritik", text: "Bulgu onay bekliyor." };
eq(validateMessage(mail), null, "geçerli e-posta kabul edilir");
ok(validateMessage({ ...mail, to: "ayse@" }) !== null, "geçersiz e-posta reddedilir");
ok(validateMessage({ ...mail, channel: "sms", to: "+90 532 111 22 33" }) === null, "boşluklu telefon normalize edilir");
ok(validateMessage({ ...mail, channel: "sms", to: "123" }) !== null, "kısa telefon reddedilir");
ok(validateMessage({ ...mail, text: " ".repeat(3) }) !== null, "boş mesaj reddedilir");
ok(validateMessage({ ...mail, text: "x".repeat(1001) }) !== null, "aşırı uzun mesaj reddedilir");
eq(maskDestination({ channel: "email", to: "ayse@ornek.com" }), "a***@ornek.com", "e-posta maskelenir");
eq(maskDestination({ channel: "sms", to: "+905321112233" }), "+90***233", "telefon maskelenir");
const msg = mockMessage(mail);
ok(msg.ok && msg.maskedTo === "a***@ornek.com", "sahte ağ geçidi maskeli alıcı döner");
ok(!JSON.stringify(msg).includes("ayse@ornek.com"), "makbuz tam adresi sızdırmaz");
ok(msg.detail.includes("GÖNDERİLMEDİ"), "makbuz mesajın gönderilmediğini yazar");

// ── C-STORE ──
const cs: CstoreRequest = { sopClassUid: "1.2.840.10008.5.1.4.1.1.88.33", sopInstanceUid: "1.2.3.4.5", sha256: "b".repeat(64) };
ok(mockCstore(cs).ok && mockCstore(cs).detail.includes("GÖNDERİLMEDİ"), "sahte köprü nesne göndermediğini yazar");
ok(!mockCstore({ ...cs, sopInstanceUid: "abc" }).ok, "geçersiz UID reddedilir");
ok(!mockCstore({ ...cs, sha256: "zz" }).ok, "geçersiz özet reddedilir");

// ── sınama yükleri ──
for (const spec of PROVIDER_SPECS) {
  const r = probeMock(spec.kind);
  ok(r.ok && r.mode === "mock", `${spec.kind} sahte sınaması geçer`);
  ok(Object.keys(probeSample(spec.kind)).length > 0, `${spec.kind} sınama yükü boş değil`);
}

// ── sunucu tarafı (ağ yok) ──
async function serverChecks(): Promise<void> {
const boom = (() => { throw new Error("ağa çıkılmamalı"); }) as unknown as typeof fetch;
const snapEmpty = providerSnapshot(empty);
eq(snapEmpty.summary, { mock: 4, live: 0, disabled: 0 }, "boş ortamda dört sahte servis");
const pMock = await probeProvider("signature", empty, boom);
ok(pMock.ok && pMock.mode === "mock" && pMock.target === "sahte servis", "sahte sınama ağa çıkmaz");
const pDisabled = await probeProvider("signature", { NES_GATEWAY_URL: "https://nes.invalid" }, boom);
ok(!pDisabled.ok && pDisabled.mode === "disabled" && pDisabled.ms === 0, "yarım yapılandırmada sınama ağa çıkmaz");
eq(pDisabled.detail, providerStatus("signature", { NES_GATEWAY_URL: "https://nes.invalid" }).reason, "sınama gerekçeyi aynen taşır");

const jsonRes = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body),
}) as unknown as Response;

let calls = 0;
const fetchLive = (async (url: string) => {
  calls++;
  if (String(url).endsWith("/.well-known/openid-configuration")) {
    return jsonRes({ issuer: "https://sso.kurum.invalid", authorization_endpoint: "https://sso.kurum.invalid/authorize" });
  }
  if (String(url).endsWith("/probe")) return jsonRes({ ok: true });
  return jsonRes({ ok: true });
}) as unknown as typeof fetch;

const liveId = await probeProvider("identity", full, fetchLive);
ok(liveId.ok && liveId.mode === "live" && liveId.target === "https://sso.kurum.invalid", "gerçek OIDC keşfi doğrulanır (host raporlanır)");
ok(!JSON.stringify(liveId).includes("gizli-oidc-sirri"), "gerçek sınama yanıtı sır içermez");
const liveSig = await requestSignature({ contentHash: hash, signerName: "Dr. X" }, full, fetchLive);
ok(liveSig.ok && liveSig.mode === "live", "gerçek NES isteği gönderilir (stub)");
const liveMsg = await dispatchMessage(mail, full, fetchLive);
ok(liveMsg.ok && liveMsg.mode === "live", "gerçek ağ geçidi mesajı gönderilir (stub)");
const liveCs = await requestCstore(cs, full, fetchLive);
ok(liveCs.ok && liveCs.mode === "live", "gerçek C-STORE köprüsü çağrılır (stub)");
const liveIdentity = await beginIdentity({ returnTo: "/" }, full, fetchLive);
ok(liveIdentity.ok && liveIdentity.authorizeUrl.includes("client_id=atikviewer"), "gerçek kimlik akışı istemci kimliğiyle kurulur");

const before = calls;
void before;
const failFetch = (async () => jsonRes({}, 503)) as unknown as typeof fetch;
const failSig = await requestSignature({ contentHash: hash, signerName: "Dr. X" }, full, failFetch);
ok(!failSig.ok && failSig.detail.includes("503"), "sağlayıcı hatası sessizce yutulmaz");
ok(calls >= 4, "gerçek modda ağ çağrısı yapılır");
eq(safeHost("https://nes.kurum.invalid/x?token=abc"), "https://nes.kurum.invalid", "hedef host sorguyu taşımaz");
eq(safeHost("bozuk adres"), "geçersiz adres", "bozuk adres güvenli biçimde raporlanır");
const mockDispatch = await dispatchMessage(mail, empty, boom);
ok(mockDispatch.ok && mockDispatch.mode === "mock", "sahte modda mesaj ağa çıkmaz");
}

void serverChecks().then(() => {

// ── kaynak değişmezleri ──
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const route = src("src/app/api/integrations/route.ts");
ok(route.includes("authorize(req, [\"yonetici\"])"), "uç yalnız yöneticiye açık");
ok(route.includes("PROBE_AUDIT_ACTION") && route.includes("await audit("), "sınama sonucu denetim kaydına yazılır");
const sigRoute = src("src/app/api/reports/[id]/signature/route.ts");
ok(sigRoute.includes("requestSignature") && sigRoute.includes('nes.mode !== "live"'), "NES imza yöntemi adaptörden geçer; sahte servis nitelikli imza olarak kabul edilmez");
const proxy = src("src/proxy.ts");
ok(proxy.includes("checkCsrf(") && proxy.includes('path.startsWith("/api/")'), "tüm durum değiştiren API istekleri proxy'de CSRF denetiminden geçer");
ok(!route.includes("process.env"), "uç ortam değişkenlerini doğrudan okumaz (adaptör katmanı kullanır)");
const admin = src("src/components/AdminPanel.tsx");
ok(admin.includes("IntegrationProviders") && admin.includes("\"providers\""), "Yönetim'de Sağlayıcılar sekmesi bağlı");
const comp = src("src/components/IntegrationProviders.tsx");
ok(comp.includes("/api/integrations") && comp.includes("apiFetch"), "arayüz adaptör ucunu CSRF istemcisiyle çağırır");
ok(comp.includes("Yapılandırılmamış"), "arayüz yarım yapılandırmayı ayrı gösterir");
const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
ok(!!pkg.scripts["integrations:check"] && !!pkg.scripts["test:integrations"], "sınama ve test komutları kayıtlı");
ok(pkg.scripts.test.includes("test:integrations"), "entegrasyon testi tam pakete bağlı");

if (failed) {
  console.error(`\n${failed} entegrasyon adaptörü testi başarısız.`);
  process.exit(1);
}
console.log("\nTüm entegrasyon adaptörü testleri geçti.");
}).catch((e) => { console.error(e); process.exit(1); });
