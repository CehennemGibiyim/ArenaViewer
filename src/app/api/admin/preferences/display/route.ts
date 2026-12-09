import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  DISPLAY_FIELDS, DISPLAY_POLICY_CHOICES, ORG_DISPLAY_POLICY_KEY, displayPolicyFromRow, displayPolicyOrgLabel,
  displayPolicyProblems, displayPolicySummary, parseDisplayPolicyValue, parseLockedDisplayFields,
  sanitizeDisplayDefaults, type DisplayField, type DisplayValues,
} from "@/lib/displayPolicy";
import { clearOrgPolicy, getOrgPolicy, setOrgPolicy } from "@/lib/server/orgPolicyRepo";

export const dynamic = "force-dynamic";

/**
 * Kurum düzeyinde **görünüm politikası** (f-prefs; yalnız yönetici).
 *
 *  GET    → etkin kurumun politikası (yoksa `policy: null`) + seçenek listeleri
 *  PATCH  → `{defaults?, locked?}` kısmi yama; kilitli alanın varsayılanı yoksa 400
 *  DELETE → politika silinir; kullanıcılar kendi kaydına/yerleşik varsayılana döner
 *
 * Politika **varsayılan** olarak uygulanır; `locked` ile tek tek alanlar kuruma
 * kilitlenir (kişisel kayıt o alanı ezemez). Kilitli alanın kurum değeri boş
 * olamaz — «kilitli ama değersiz» çelişkisi yazılmaz.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  let row;
  try {
    row = await getOrgPolicy(org, ORG_DISPLAY_POLICY_KEY);
  } catch {
    return NextResponse.json({ error: "Kurum politikası deposuna ulaşılamadı" }, { status: 503 });
  }
  return NextResponse.json({
    ok: true,
    org,
    orgLabel: displayPolicyOrgLabel(org),
    policy: displayPolicyFromRow(row),
    choices: DISPLAY_POLICY_CHOICES,
    fields: DISPLAY_FIELDS,
  });
}

export async function PATCH(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const defaultsSent = body.defaults !== undefined;
  const lockedSent = body.locked !== undefined;
  if (!defaultsSent && !lockedSent) {
    return NextResponse.json(
      { error: "Geçerli görünüm varsayılanı ya da kilit listesi gerekli", fields: DISPLAY_FIELDS },
      { status: 400 },
    );
  }

  // Bilinmeyen alan sessizce atılmaz: yama reddedilir ve hangi alan olduğu yazılır.
  const unknownDefaults = defaultsSent && body.defaults && typeof body.defaults === "object"
    ? Object.keys(body.defaults as Record<string, unknown>).filter((k) => !(DISPLAY_FIELDS as readonly string[]).includes(k))
    : [];
  const unknownLocks = lockedSent && Array.isArray(body.locked)
    ? body.locked.filter((v) => typeof v !== "string" || !(DISPLAY_FIELDS as readonly string[]).includes(v))
    : [];
  const unknown = [...unknownDefaults, ...unknownLocks.map((v) => String(v))];
  if (unknown.length > 0) {
    return NextResponse.json(
      { error: `Bilinmeyen görünüm alanı: ${unknown.join(", ")}`, fields: DISPLAY_FIELDS, unknown },
      { status: 400 },
    );
  }

  let currentRow;
  try {
    currentRow = await getOrgPolicy(org, ORG_DISPLAY_POLICY_KEY);
  } catch {
    return NextResponse.json({ error: "Kurum politikası okunamadı" }, { status: 503 });
  }
  const current = currentRow ? parseDisplayPolicyValue(currentRow.value) : { defaults: {}, locked: [] as DisplayField[] };
  const defaults: Partial<DisplayValues> = defaultsSent
    ? { ...current.defaults, ...sanitizeDisplayDefaults(body.defaults) }
    : { ...current.defaults };
  const locked = lockedSent
    ? parseLockedDisplayFields(body.locked)
    : current.locked.filter((f) => (DISPLAY_FIELDS as readonly string[]).includes(f));

  const problems = displayPolicyProblems(defaults, locked);
  if (problems.length > 0) {
    return NextResponse.json(
      { error: problems.map((p) => p.reason).join("; "), problems, fields: DISPLAY_FIELDS },
      { status: 400 },
    );
  }
  if (Object.keys(defaults).length === 0 && locked.length > 0) {
    return NextResponse.json({ error: "Kilit için en az bir kurum varsayılanı gerekli" }, { status: 400 });
  }

  let written;
  try {
    written = await setOrgPolicy(
      org, ORG_DISPLAY_POLICY_KEY, { defaults, locked },
      { id: a.user.id, name: a.user.fullName },
    );
  } catch {
    written = false;
  }
  if (!written) {
    return NextResponse.json({ error: "Kurum politikası yazılamadı (şema/DDL yetkisi)" }, { status: 503 });
  }
  const summary = displayPolicySummary({ org, defaults, locked, updatedByName: "", updatedAt: "" });
  await audit(a.user, "admin.display_policy", "org", org || "(atanmamış)", {
    fields: Object.keys(defaults), locked, fieldCount: summary.fields, lockedCount: summary.locked,
  });
  const row = await getOrgPolicy(org, ORG_DISPLAY_POLICY_KEY).catch(() => null);
  return NextResponse.json({
    ok: true, org, orgLabel: displayPolicyOrgLabel(org),
    policy: displayPolicyFromRow(row),
    // Kullanıcıya ne uygulanacağı açıkça döner (kilit listesi dahil).
    note: locked.length > 0 ? "Kilitli alanlar kullanıcıların kişisel kaydını ezer; panel bunu açıkça gösterir." : undefined,
  });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  let removed;
  try {
    removed = await clearOrgPolicy(org, ORG_DISPLAY_POLICY_KEY);
  } catch {
    removed = false;
  }
  if (!removed) {
    return NextResponse.json({ error: "Kurum politikası silinemedi (şema/DDL yetkisi)" }, { status: 503 });
  }
  await audit(a.user, "admin.display_policy.reset", "org", org || "(atanmamış)", {});
  return NextResponse.json({ ok: true, org, orgLabel: displayPolicyOrgLabel(org), policy: null });
}
