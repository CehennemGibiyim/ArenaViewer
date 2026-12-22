import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { keyringInfo, keyringProblem } from "@/lib/server/crypto";
import { canWrap, initKeyringFromKms, kmsConfig, kmsSettings, kmsStatus, providerFromConfig, wrapNewDek } from "@/lib/server/kmsKeyring";
import { keyId } from "@/lib/server/crypto";
import { parseWrappedKeyring } from "@/lib/kmsWrap";

export const dynamic = "force-dynamic";

/**
 * Harici KMS / imzalı anahtar sarmalama (g-kms) — yalnız yönetici.
 *
 * GET                    → durum: yapılandırma, sağlayıcı, sarmalanmış anahtar
 *                          kimlikleri, halkanın kaynağı (sır yok).
 * POST { action: "probe" }    → KMS'e **gerçek** unwrap çağrısı; dönen anahtarın
 *                          kimliği kayıttaki kimlikle karşılaştırılır.
 * POST { action: "generate" } → yeni DEK üretilir, KMS ile sarmalanır ve
 *                          yapılandırmaya eklenecek satır döner (DEK **açık
 *                          verilmez**).
 * POST { action: "init" }     → sarmalanmış halkayı çözer ve belleğe kurar.
 *
 * Sınır: KEK'in HSM arkasında tutulması, KMS politikası ve KMS denetim kaydı
 * kurumdadır; bu uç yalnız istemci tarafını ve doğrulamayı yönetir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const status = kmsStatus();
  // KMS yapılandırılmış ama çözülememişse halka yoktur: panel nedeni gösterir ve
  // «Halkayı KMS üzerinden kur» ile yeniden denenir.
  const problem = keyringProblem();
  const ring = problem ? { current: "", keys: [], source: "kms" as const } : keyringInfo();
  return NextResponse.json({
    ...status,
    error: status.error ?? problem,
    ring: { current: ring.current, keys: ring.keys, source: ring.source },
    // Halka KMS'ten mi kuruldu? (env/file ise sarmalama henüz kullanılmıyor.)
    usingKms: !problem && ring.source === "kms",
    at: new Date().toISOString(),
  });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => ({}))) as { action?: string; existing?: string; keyId?: string };
  const action = body.action ?? "probe";

  // İlk anahtar üretilirken sarmalanmış kayıt henüz yoktur; bağlantı ayarları yeter.
  const cfg = kmsConfig();
  if (!cfg && !(action === "generate" && canWrap())) {
    return NextResponse.json({
      error: action === "generate"
        ? "KMS bağlantısı tanımlı değil: KMS_ENDPOINT, KMS_TOKEN, KMS_HMAC_KEY ve KMS_KEY_ID değişkenlerini verip servisi yeniden başlatın."
        : "KMS yapılandırılmadı. Önce KMS_* değişkenlerini tanımlayın, «Yeni DEK üret + sarmala» ile çıkan satırı `DATA_ENCRYPTION_KEYS_WRAPPED` içine yazın.",
    }, { status: 409 });
  }

  const conn = cfg ?? kmsSettings();
  let provider;
  try {
    provider = providerFromConfig(conn);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }

  if (action === "generate") {
    const kekId = (body.keyId ?? conn.keyId ?? "").trim();
    if (!kekId) return NextResponse.json({ error: "KMS_KEY_ID tanımlı değil (sarmalama için gerekli)" }, { status: 400 });
    try {
      const out = await wrapNewDek({ provider, keyId: kekId, existing: body.existing ?? cfg?.wrapped ?? "" });
      await audit(a.user, "security.kms_wrapped", "system", "", { kid: out.record.kid, kekId, provider: provider.name });
      return NextResponse.json({
        ok: true,
        kid: out.record.kid,
        keyId: out.record.keyId,
        packed: out.packed,
        fullConfig: out.fullConfig,
        note: "Yeni veri anahtarı KMS üzerinde sarmalandı. Satırı .env'e yazıp servisi yeniden başlatın, sonra rotasyonu çalıştırın. Rotasyon bitene kadar mevcut DATA_ENCRYPTION_KEY(S) satırını ve .data/enc.key dosyasını silmeyin; eski kayıtlar onlarla açılır.",
      });
    } catch (e) {
      return NextResponse.json({ error: `Sarmalama başarısız: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 });
    }
  }

  if (action === "init") {
    const r = await initKeyringFromKms({ provider });
    if (r.ok) await audit(a.user, "security.kms_init", "system", "", { provider: r.provider ?? "", keys: r.kids.length });
    else await audit(a.user, "security.kms_init_failed", "system", "", { provider: r.provider ?? "", error: (r.error ?? "").slice(0, 200) });
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  }

  // probe: her kaydı KMS'te çöz ve kimliği doğrula (yeniden sarmalama yok).
  try {
    const records = parseWrappedKeyring(cfg!.wrapped);
    const results: { kid: string; ok: boolean; error?: string }[] = [];
    for (const r of records) {
      try {
        const dek = await provider.unwrap(r.wrapped, r.keyId);
        const kid = keyId(dek);
        results.push(kid === r.kid ? { kid: r.kid, ok: true } : { kid: r.kid, ok: false, error: "anahtar kimliği uyuşmuyor" });
      } catch (e) {
        results.push({ kid: r.kid, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const ok = results.every((r) => r.ok);
    await audit(a.user, "security.kms_probe", "system", "", { provider: provider.name, keys: results.length, ok });
    return NextResponse.json({
      ok,
      provider: provider.name,
      source: cfg!.source,
      results,
      note: ok
        ? "KMS sarmalama doğrulandı: her anahtar çözüldü ve kimliği tuttu."
        : "En az bir anahtar çözülemedi/doğrulanamadı — bu durumda halka KMS'ten kurulmamalıdır.",
    }, { status: ok ? 200 : 502 });
  } catch (e) {
    return NextResponse.json({ error: `Sarmalanmış anahtar listesi okunamadı: ${e instanceof Error ? e.message : String(e)}` }, { status: 400 });
  }
}
