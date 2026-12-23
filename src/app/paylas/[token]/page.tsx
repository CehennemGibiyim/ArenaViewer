import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import HelpDock from "@/components/HelpDock";
import SharedImageView from "@/components/SharedImageView";
import SharedReportView from "@/components/SharedReportView";
import ShareUnlock from "@/components/ShareUnlock";
import { audit } from "@/lib/server/audit";
import { openImageShare, openShare, shareGate } from "@/lib/server/shareRepo";
import { shareAccessCookieName } from "@/lib/shareAccess";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ATIKVIEWER — Süreli Paylaşım" };

/** Herkese açık süreli paylaşım sayfası (filigranlı, salt okunur, denetimli). */
export default async function PaylasPage({ params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token;
  // Alıcı doğrulaması (f-share): kodlu bağlantıda çerez yoksa yük üretilmez.
  const jar = await cookies();
  const gate = await shareGate(token, jar.get(shareAccessCookieName(token))?.value);
  if (!gate.ok) {
    if (gate.needsCode) {
      // Kod sorulurken de yardım paneli açılır: alıcı "kodu nereden bulurum,
      // bağlantı neden açılmıyor" sorusunu sayfadan ayrılmadan arayabilir.
      return (
        <>
          <div data-help-id="paylas" className="absolute right-4 top-4 z-10 flex items-center gap-2"><HelpDock /></div>
          <ShareUnlock token={token} />
        </>
      );
    }
    notFound();
  }
  // Görüntü paylaşımı ayrı görünüm (JPEG kareler, indirme düğmesi yok; anonimlik doğrulanmaz).
  const image = await openImageShare(token);
  if (image.ok) {
    // Sayfa açılışı denetime yazılır (kare çekimleri ayrıca `share.image_access` üretir).
    await audit(null, "share.access", "share", token.slice(0, 8), { kind: "image", frames: image.payload.frames.length });
    return (
      <>
        <div data-help-id="paylas" className="absolute right-4 top-4 z-10 flex items-center gap-2"><HelpDock /></div>
        <SharedImageView payload={image.payload} token={token} />
      </>
    );
  }
  const r = await openShare(token);
  if (!r.ok) notFound();
  await audit(null, "share.access", "share", token.slice(0, 8), { kind: "report" });
  return (
    <>
      <div data-help-id="paylas" className="absolute right-4 top-4 z-10 flex items-center gap-2"><HelpDock /></div>
      <SharedReportView payload={r.payload} token={token} />
    </>
  );
}
