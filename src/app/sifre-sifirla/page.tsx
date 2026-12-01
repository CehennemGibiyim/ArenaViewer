import PasswordResetForm from "@/components/PasswordResetForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "ATIKVIEWER — Parola sıfırlama" };

/**
 * Parola sıfırlama sayfası. Jeton `?token=` ile gelir (yönetici üretir).
 * Jeton yoksa sayfa kendiliğinden e-posta göndermez; yöneticiden bağlantı
 * istemesi gerektiğini açıkça yazar (uydurma "e-posta gönderildi" yok).
 */
export default async function SifreSifirlaPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--t02)] px-4 py-8 text-[var(--sl200)]">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--t25)] bg-[var(--t05)] p-6 shadow-2xl">
        <h1 className="text-lg font-black tracking-tight text-[var(--sl50)]">Parola sıfırlama</h1>
        <PasswordResetForm token={sp.token ?? ""} />
      </div>
    </main>
  );
}
