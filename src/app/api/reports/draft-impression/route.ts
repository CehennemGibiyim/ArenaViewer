import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { buildStyleInstruction } from "@/lib/styleProfile";
import { evaluateStyleMatch, styleMatchAudit } from "@/lib/styleMatch";
import { validateStyleScore, validationAudit, validationNote } from "@/lib/styleMatchValidation";
import { appendCitations } from "@/lib/draftCitations";
import { CLINICAL_QUESTION_INSTRUCTION, clinicalQuestionLine, screenClinicalQuestion } from "@/lib/clinicalQuestion";

export const dynamic = "force-dynamic";

interface DraftBody {
  modality: string;
  bodyPart: string;
  /** Hekimin geçmiş (kimliksiz) rapor metninden alınmış üslup örneği. */
  styleSample?: string;
  findings: { label: string; detail: string; slice: number; category: string; severity: string; status: string; id?: string; roi?: boolean }[];
  /**
   * İsteğe bağlı klinik soru (a-vlm). Yalnız `includeClinicalQuestion === true`
   * ise ve ekranlamadan geçerse LLM istemine eklenir; metin denetime YAZILMAZ.
   */
  clinicalQuestion?: string;
  includeClinicalQuestion?: boolean;
}

/**
 * İzlenim taslağı. LLM_API_URL + LLM_API_KEY (OpenAI uyumlu) tanımlıysa LLM kullanılır; değilse kural tabanlı üretilir.
 * Yalnızca hekimin doğruladığı/düzenlediği bulgular gönderilir; hasta adı/kimliği ASLA gönderilmez.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as DraftBody | null;
  const verified = (b?.findings ?? []).filter((f) => (f.status === "onaylandi" || f.status === "duzenlendi") && f.category !== "Sistem" && f.category !== "ROI");
  if (!b || verified.length === 0) return NextResponse.json({ error: "Önce en az bir bulguyu 'Onayla/Düzenlendi' olarak işaretleyin" }, { status: 400 });

  // Klinik soru opt-in: ekranlanmazsa istek reddedilir (sessizce gönderilmez).
  let question = "";
  if (b.includeClinicalQuestion === true) {
    const q = screenClinicalQuestion(b.clinicalQuestion);
    if (!q.ok) return NextResponse.json({ error: q.error, code: q.code }, { status: 400 });
    question = q.text;
  }

  const rule = `${verified.map((f, i) => `${i + 1}) ${f.label} (Kesit ${f.slice})`).join("; ")}. Klinik korelasyon önerilir.`;
  const url = process.env.LLM_API_URL;
  const key = process.env.LLM_API_KEY;
  let text = rule;
  let source: "llm" | "kural" = "kural";

  const styleSample = (b.styleSample ?? "").trim().slice(0, 1200);
  const styleInstruction = styleSample ? buildStyleInstruction(styleSample) : null;
  if (url && key) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          model: process.env.LLM_MODEL || "gpt-4o-mini",
          temperature: 0.2,
          messages: [
            { role: "system", content: "Sen bir radyoloji raporlama yardımcısısın. Yalnızca verilen, hekimce doğrulanmış bulgulara dayanarak Türkçe, kısa (en fazla 90 kelime) bir 'SONUÇ/İZLENİM' taslağı yaz. Bulgularda olmayan hiçbir bilgi, tanı veya ölçü ekleme. Emin olunmayan konuda 'klinik korelasyon önerilir' de. Kullandığın her bulgu için cümle sonunda kesit numarasını '(Kesit N)' biçiminde yaz; listede olmayan kesit numarası uydurma." },
            { role: "user", content: `Modalite: ${b.modality}\nBölge: ${b.bodyPart}\nDoğrulanmış bulgular:\n${verified.map((f) => `- [Kesit ${f.slice}] ${f.label}: ${f.detail}`).join("\n")}${question ? `\n${clinicalQuestionLine(question)}` : ""}` },
            ...(question ? [{ role: "system" as const, content: CLINICAL_QUESTION_INSTRUCTION }] : []),
            ...(styleInstruction ? [{ role: "system" as const, content: styleInstruction }] : []),
          ],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const t = data.choices?.[0]?.message?.content?.trim();
        if (t) { text = t; source = "llm"; }
      }
    } catch {
      /* kural tabanlı yedeğe düş */
    }
  }
  // Soru yalnız gerçekten LLM'e gittiyse "dâhil" sayılır; kural tabanlı yedekte
  // soru hiçbir yere gönderilmez.
  const clinicalQuestionIncluded = question.length > 0 && source === "llm";
  // Üslup uyumu (r-genai): yalnız örnek varsa ölçülür; yüzeysel benzerliktir,
  // kalite/doğruluk göstergesi DEĞİLDİR. Denetime metin değil skor yazılır.
  const styleMatch = styleSample ? evaluateStyleMatch(text, styleSample) : null;
  // Kesit alıntıları (r-style-cite): yalnız doğrulanmış bulguların etiketi/kesidi
  // taslakta gerçekten geçiyorsa alıntılanır; uydurma kesit yazılmaz.
  const cite = appendCitations(text, verified.map((f) => ({ label: f.label, slice: f.slice, id: f.id, roi: f.roi })));
  // r-genai — skorun kaliteyle ilişkisinin ölçülmesi: skorun **kendisi** değişmez;
  // bilinen bozulmalara (olumsuzlama, uydurma, eksik, biçim) duyarlılığı sınanır.
  // Duyarsızsa arayüz bunu söyler ki yüksek skor "iyi rapor" sanılmasın.
  const styleValidation = styleMatch ? validateStyleScore({ sample: styleSample, baseDraft: text }) : null;
  await audit(a.user, "report.draft_impression", "report", "", {
    source, findings: verified.length, clinicalQuestion: clinicalQuestionIncluded,
    ...(styleMatch ? { style: styleMatchAudit(styleMatch) } : {}),
    ...(styleValidation ? { styleValidation: validationAudit(styleValidation) } : {}),
    cite: { cited: cite.cited, total: cite.total, withRoi: cite.withRoi, uncitedSentences: cite.uncitedSentences },
  });
  return NextResponse.json({
    text: cite.text,
    source,
    clinicalQuestionIncluded,
    styleMatch: styleMatch
      ? { score: styleMatch.score, verdict: styleMatch.verdict, confidence: styleMatch.confidence, note: styleMatch.note, sampleTokens: styleMatch.sampleTokens }
      : null,
    // Skorun doğrulanması: duyarsız olduğu bozulmalar + neden "kalite" sayılmaması.
    styleValidation: styleValidation
      ? {
          summary: styleValidation.summary,
          note: validationNote(styleValidation),
          passed: styleValidation.passed,
          measured: styleValidation.measured,
          probes: styleValidation.probes.map((p) => ({ kind: p.kind, delta: p.delta, passed: p.passed })),
        }
      : null,
    // `text` alıntı satırıyla dönebilir; `citations` arayüzde çip olarak gösterilir.
    citations: cite.citations,
    cited: cite.cited,
    citeTotal: cite.total,
    // r-genai: alıntısız cümle sayısı (yüzeysel denetim; tıbbi doğrulama değil).
    uncitedSentences: cite.uncitedSentences,
    groundedSentences: cite.groundedSentences,
    totalSentences: cite.totalSentences,
  });
}
