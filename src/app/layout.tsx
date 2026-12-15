import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import ClientRecovery from "@/components/ClientRecovery";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import UpdateNotice from "@/components/UpdateNotice";
import HighContrastInit from "@/components/HighContrastInit";
import DisplayScaleInit from "@/components/DisplayScaleInit";
import OfflineCacheCleanup from "@/components/OfflineCacheCleanup";
import "./globals.css";

// GitHub Pages'te site `/ArenaViewer/` altında yayımlanır. Kök mutlak yollar
// (`/icons/...`, `/manifest.webmanifest`) orada 404 verir; bu yüzden basePath
// ön eki burada da eklenir (Next.js `metadataBase`'i kendiliğinden uygulamaz).
const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const metadata: Metadata = {
  title: "ATIKVIEWER — Vision AI Radyoloji İstasyonu",
  description:
    "DICOM görüntüleme, kesit kesit AI analizi ve yapısal radyoloji raporu üretimi. Araştırma amaçlıdır.",
  manifest: `${BASE}/manifest.webmanifest`,
  applicationName: "AtikViewer",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "AtikViewer" },
  icons: [
    { url: `${BASE}/icons/icon-192.png`, sizes: "192x192", type: "image/png" },
    { url: `${BASE}/icons/icon-512.png`, sizes: "512x512", type: "image/png" },
  ],
};

export const viewport: Viewport = {
  themeColor: "var(--t05)",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr">
      <body className="bg-[var(--t02)] text-[var(--sl200)] antialiased"><ClientRecovery /><HighContrastInit /><DisplayScaleInit /><OfflineCacheCleanup />{children}<UpdateNotice /><ServiceWorkerRegister /></body>
    </html>
  );
}
