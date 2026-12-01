import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { probeProvider, providerSnapshot } from "@/lib/server/integrationProviders";
import { PROBE_AUDIT_ACTION, isProviderKind } from "@/lib/integrationAdapters";

export const dynamic = "force-dynamic";

/**
 * Yönetim → Sağlayıcılar: dış servis adaptörlerinin durumu ve sınaması.
 *
 * GET  — her sağlayıcı için mod (sahte/gerçek/yapılandırılmamış), eksik ortam
 *        değişkeni ADLARI ve sahte servisin sınırı. Hiçbir sır değeri dönmez.
 * POST — `{kind}` ile tek sağlayıcıyı sınar; sonuç `integration.probe`
 *        denetim kaydına yazılır (mod, süre, hedef host; sır yok).
 *
 * Yetki: yalnız yönetici. CSRF denetimi `src/proxy.ts` içinde tüm durum
 * değiştiren `/api/*` istekleri için global olarak uygulanır (çift gönderim +
 * köken doğrulaması); uçta ayrıca tekrarlanmaz.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const snap = providerSnapshot();
  return NextResponse.json({ ok: true, ...snap });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const body = (await req.json().catch(() => null)) as { kind?: unknown } | null;
  if (!body || !isProviderKind(body.kind)) {
    return NextResponse.json({ ok: false, error: "Geçersiz sağlayıcı türü. signature|identity|messaging|cstore bekleniyor." }, { status: 400 });
  }

  const outcome = await probeProvider(body.kind);
  await audit(a.user, PROBE_AUDIT_ACTION, "provider", body.kind, {
    mode: outcome.mode, ok: outcome.ok, ms: outcome.ms, target: outcome.target, reference: outcome.reference,
  });
  return NextResponse.json({ ok: outcome.ok, probe: outcome });
}
