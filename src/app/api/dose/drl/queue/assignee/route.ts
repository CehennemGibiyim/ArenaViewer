import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  listDrlAssigneeCandidates, loadDrlAssignee, saveDrlAssignee,
} from "@/lib/server/doseDrlNotifyRepo";
import { DRL_ASSIGNEE_MAX, parseDrlAssignee } from "@/lib/doseDrlAssignee";

export const dynamic = "force-dynamic";

/**
 * DRL onay kuyruğunun **kişi bazlı ataması** (r-dose).
 *
 * GET — oturumlu herkes: mevcut atama + adaylar (`hasEmail` bayrağı; e-posta
 *       **adresi** dönmez).
 * PUT — yalnız radyolog/yönetici. Gövde `{ username }`; `null`/boş = atamayı
 *       kaldır (geçerli işlem).
 *
 * Kurallar:
 *  - Atama yalnız **etkin** ve **radyolog/yönetici** rolündeki kullanıcıya
 *    yapılabilir (onay yetkisi olmayan kişiye hatırlatma boşa gider) → 404/400.
 *  - Atama yetki **devri değildir**: onay yine iki kişi kuralına tabidir.
 *  - Kişiye doğrudan ulaşmak için kişinin kayıtlı e-postası + kurumun e-posta
 *    ağ geçidi gerekir; yoksa bildirim kurum kanallarına düşer ve gönderim
 *    yanıtı bunu açıkça söyler (`emailMissing`).
 *  - Değişiklik `dose.drl_queue_assignee` denetimine yazılır; adres yazılmaz.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const [assignee, candidates] = await Promise.all([
    loadDrlAssignee(a.user.org),
    listDrlAssigneeCandidates(),
  ]);
  return NextResponse.json(
    { assignee, candidates, note: assignee ? `Kuyruk bildirimi ${assignee} kişisine yönlendirilir.` : "Atama yok: bildirim kurum kanallarına gider." },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as { username?: unknown } | null;
  const parsed = parseDrlAssignee(body?.username ?? null);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const res = await saveDrlAssignee({
    username: parsed.username,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!res.ok) {
    const notFound = /bulunamadı|etkin değil/i.test(res.error);
    return NextResponse.json({ error: res.error }, { status: notFound ? 404 : 400 });
  }
  const note = parsed.username === null
    ? "Atama kaldırıldı: bildirim kurum kanallarına gider."
    : res.emailMissing
      ? `Atama kaydedildi (${parsed.username}). Kişinin kayıtlı e-postası yok; bildirim kurum kanallarına gider — kişiye doğrudan ulaşılamaz.`
      : `Atama kaydedildi (${parsed.username}). Bildirim kişiye kurumun e-posta ağ geçidi üzerinden gönderilir.`;
  return NextResponse.json(
    { assignee: parsed.username, emailMissing: res.emailMissing, note, maxLength: DRL_ASSIGNEE_MAX },
    { headers: { "Cache-Control": "no-store" } },
  );
}
