import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { notifyDrlQueue } from "@/lib/server/doseDrlNotifyRepo";

export const dynamic = "force-dynamic";

/**
 * Onay kuyruğunu kurumun bildirim kanallarına iletir (elle tetiklenir).
 *
 * Yalnız radyolog/yönetici. Tekrar koruması sunucudadır: aynı sürüm kümesi
 * 24 saat içinde, her durumda 60 dakikadan sık bildirilmez. Gönderim sürümü
 * onaylamaz ve canlı DRL'i değiştirmez; denetim `dose.drl_queue_notify`.
 * Kanal yapılandırılmamışsa «gönderildi» denmez (`channels: 0`).
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const out = await notifyDrlQueue({
    org: a.user.org,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
  });
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
