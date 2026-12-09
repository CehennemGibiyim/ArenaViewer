import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { patientDoseForStudy, saveDoseRecord } from "@/lib/server/doseRecordRepo";
import { CUM_LEVEL_LABEL, cumulativeSummary, parseDoseRecordInput } from "@/lib/doseCumulative";

export const dynamic = "force-dynamic";

/** Yanıtı hasta kimliğinden arındırır: yalnız çalışma UID'leri ve sayılar. */
function payload(p: Awaited<ReturnType<typeof patientDoseForStudy>>) {
  const summary = cumulativeSummary(p.studies, p.thresholds);
  return {
    patientKnown: p.patientKnown,
    thresholds: p.thresholds,
    summary: { ...summary, levelLabel: CUM_LEVEL_LABEL[summary.level] },
    studies: p.studies
      .slice()
      .sort((a, b) => b.totalDlp - a.totalDlp)
      .slice(0, 50)
      .map((s) => ({
        studyUid: s.studyUid,
        totalDlp: s.totalDlp,
        capturedAt: s.capturedAt,
        source: s.source,
        eventCount: s.eventCount,
      })),
    identity: p.identity,
    note: p.patientKnown
      ? p.identity?.cycle
        ? "Eşleştirme deposunda bozuk bir döngü var: toplam yalnız bu hastanın kendi numarasıyla hesaplandı. Lütfen eşleştirmeleri gözden geçirin."
        : p.identity?.merged
          ? `Bu hasta ${(p.identity.aliases.length + 1)} numara altında birleştirildi (kanonik: ${p.identity.canonical}); toplam eşleştirilmiş tüm çalışmaları içerir.`
          : "Hasta gruplaması çalışma kaydındaki hasta numarasına göredir; aynı hastanın farklı numaralı çalışmaları ayrı toplanır. Panelden kimlik eşleştirmesi yapılabilir."
      : "Çalışma uygulamada kayıtlı değil: toplam yalnız bu çalışmanın kaydını gösterir.",
  };
}

/**
 * Kümülatif hasta dozu.
 *
 * GET  — çalışmanın hastası için kaydedilmiş doz özetleri + toplam + eşik durumu.
 * POST — bir çalışmanın doz özetini kaydeder (upsert) ve güncel toplamı döner.
 *
 * Yazma rolleri: radyolog/yönetici/teknisyen (doz kaydı okuma akışında oluşur).
 * `arator` salt okunur. Hasta kimliği yanıtta **yoktur**; gruplama sunucudadır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const studyUid = (req.nextUrl.searchParams.get("studyUid") ?? "").trim();
  if (!/^[0-9]+(\.[0-9]+)*$/.test(studyUid) || studyUid.length > 64) {
    return NextResponse.json({ error: "Geçersiz StudyInstanceUID" }, { status: 400 });
  }
  const data = await patientDoseForStudy({ studyUid, org: a.user.org });
  return NextResponse.json(payload(data), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog", "teknisyen"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as unknown;
  if (!body) return NextResponse.json({ error: "Gövde okunamadı (JSON bekleniyor)" }, { status: 400 });
  const parsed = parseDoseRecordInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const saved = await saveDoseRecord({
    record: parsed.record,
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
  });
  if (!saved) {
    // Tablo yok ve DDL yetkisi yok: "kaydettim" demek yerine açık hata.
    return NextResponse.json(
      { error: "Doz kaydı deposu hazır değil (dose_records tablosu yok ve şema kurma yetkisi yok)." },
      { status: 503 }
    );
  }
  const data = await patientDoseForStudy({ studyUid: parsed.record.studyUid, org: a.user.org });
  return NextResponse.json(
    { saved: { studyUid: saved.studyUid, totalDlp: saved.totalDlp, patientLinked: Boolean(saved.patientId) }, ...payload(data) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
