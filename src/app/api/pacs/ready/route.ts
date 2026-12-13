import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";

export const dynamic = "force-dynamic";

/**
 * w-pacs — «PACS yapılandırılmış mı?» ucu (oturumlu, sır döndürmez).
 *
 * Yalnız **evet/hayır** döner: QIDO/WADO kökü dolu mu? URL, kullanıcı adı, token
 * veya sertifika **çıkmaz** — amaç rapor ekranının TID 1500 gönderim kutusunu
 * makul bir varsayılanla açması.
 *
 * Neden gerekli: yapılandırılmamış bir kurulumda gönderim kutusu varsayılan açık
 * olursa her onayda başarısız bir STOW denemesi olur; kutu varsayılan kapalı
 * olursa TID 1500 pratikte hiç gönderilmez. Kural:
 *
 *   PACS yapılandırılmış  → varsayılan **açık**  (gönderim beklenen davranış)
 *   PACS yok              → varsayılan **kapalı** (onay akışı kilitlenmez)
 *
 * Varsayılan yalnız başlangıç değeridir; kullanıcı onay ekranında değiştirebilir
 * ve gönderim hatası raporu **onaysız bırakmaz**.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  // Tip yalnız yerel değişken için; yanıta taşınmaz (adı geçmesin diye satır içi).
  const { loadPacsConfig } = await import("@/lib/server/pacsConfig");
  const cfg = await loadPacsConfig().catch(() => null);
  const configured = !!(cfg && (cfg.qidoRoot.trim() || cfg.wadoRoot.trim()));

  return NextResponse.json(
    {
      configured,
      // Kullanıcıya gösterilecek tek cümle; yapılandırma ayrıntısı yok.
      reason: configured
        ? "PACS yapılandırılmış — TID 1500 gönderimi varsayılan açık; istemezseniz kutuyu kaldırın."
        : "PACS yapılandırılmamış — gönderim varsayılan kapalı (onay akışı PACS'e bağlı değil).",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
