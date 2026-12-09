import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadApprovalMode, loadDrlHistory, loadRevokeMode } from "@/lib/server/doseDrlRepo";
import {
  DRL_REVOKE_LABEL, canApproveDrl, canRevokeDrl, drlChangeCounts, drlReviewSummary, drlVersionAt,
} from "@/lib/doseDrl";

export const dynamic = "force-dynamic";

/**
 * DRL sürüm geçmişi.
 *
 * GET /api/dose/drl/history?limit=20[&at=ISO]
 *  - `rows`: en yeniden eskiye sürümler (bölge değerleri + değişiklik özeti),
 *  - `at` verilirse `effective`: **o tarihte geçerli** sürüm (geçmişi bugünkü
 *    eşikle yorumlamamak için) ve `urlish` uyarısı yok — tarih yoksa null.
 *
 * Neden yalnız radyolog/yönetici: geçmiş, eşiği **kim değiştirdi** bilgisini
 * taşır; kalite yönetimi verisidir, hasta verisi yoktur. Bozuk satırlar
 * `skipped` olarak sayılır (sessiz yutma yok).
 *
 * `canRevoke` kurumun **geri alma politikasına** göre hesaplanır
 * (`revoke.mode`: `izin` | `ayri_kisi`) ve engellenen satırda `revokeError`
 * gerekçeyi taşır — panel «düğme yok» ile «kural engelledi» farkını gösterir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const sp = req.nextUrl.searchParams;
  const rawLimit = (sp.get("limit") ?? "").trim();
  const limit = rawLimit === "" ? 20 : /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
    return NextResponse.json({ error: "Geçersiz limit (1–50 arası tam sayı)" }, { status: 400 });
  }
  const at = (sp.get("at") ?? "").trim();
  if (at && !Number.isFinite(Date.parse(at))) {
    return NextResponse.json({ error: "Geçersiz tarih (ISO 8601 bekleniyor)" }, { status: 400 });
  }

  const hist = await loadDrlHistory({ org: a.user.org, limit, ...(at ? { at } : {}) });
  if (!hist.ready) {
    return NextResponse.json(
      { error: "DRL geçmişi deposu hazır değil (şema kurulmamış ya da veritabanı erişilemiyor)" },
      { status: 503 }
    );
  }

  // `at` verildiyse o tarihte geçerli sürüm: pencere **tüm** geçmişten seçilir.
  let effective: ReturnType<typeof drlVersionAt> = null;
  if (at) {
    const all = await loadDrlHistory({ org: a.user.org, limit: 50, at });
    effective = all.ready ? drlVersionAt(all.rows, at) : null;
  }

  const revokeMode = await loadRevokeMode(a.user.org);

  return NextResponse.json(
    {
      rows: hist.rows.map((r) => {
        // Sunucu hesaplar: kaydeden kendi sürümünü onaylayamaz; geri alma
        // yalnız onaylanmış sürümde ve kurum politikasına uygun kişide mümkün.
        const revoke = canRevokeDrl(a.user.id, r, revokeMode);
        return {
          ...r,
          canApprove: canApproveDrl(a.user.id, r).ok,
          canRevoke: revoke.ok,
          ...(revoke.ok || r.status !== "onaylandi" ? {} : { revokeError: revoke.error }),
        };
      }),
      review: { ...drlReviewSummary(hist.rows), mode: await loadApprovalMode(a.user.org) },
      revoke: { mode: revokeMode, label: DRL_REVOKE_LABEL[revokeMode] },
      skipped: hist.skipped,
      ...(at ? { at, effective } : {}),
      note:
        hist.rows.length === 0
          ? "Kayıtlı DRL sürümü yok: geçmiş, ilk kaydetmeden sonra başlar."
          : "Sürümler kurum DRL'sinin kayıt anındaki hâlidir; kalite oranı o gün bu değerlerle hesaplandı.",
      counts: hist.rows.reduce(
        (acc, r) => {
          const k = drlChangeCounts(r.changes);
          acc.eklendi += k.eklendi; acc.degisti += k.degisti; acc.kaldirildi += k.kaldirildi;
          return acc;
        },
        { eklendi: 0, degisti: 0, kaldirildi: 0 }
      ),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
