import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  ORG_SHORTCUT_POLICY_KEY, parseLockedActions, parsePolicyValue, policyFromRow, policyOrgLabel, policySummary,
} from "@/lib/orgShortcutPolicy";
import {
  conflictMessage, mergeShortcutPatch, sanitizeShortcutPatch, shortcutMapConflicts,
  type ShortcutMap,
} from "@/lib/prefsShortcuts";
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import {
  clearOrgPolicy, getOrgPolicy, setOrgPolicy,
} from "@/lib/server/orgPolicyRepo";

export const dynamic = "force-dynamic";

/**
 * Kurum düzeyinde **varsayılan kısayol politikası** (yalnız yönetici).
 *
 *  GET    → etkin kurumun politikası (yoksa `policy: null`) + yerleşik varsayılan
 *  PATCH  → `{shortcuts, locked?}` kısmi yama; çakışma 409 ve **yazılmaz**
 *  DELETE → politika silinir; kullanıcılar kendi kaydına/yerleşik varsayılana döner
 *
 * Politika varsayılan olarak **kullanıcınınki kazanır**; ancak `locked` ile tek
 * tek eylemler kuruma kilitlenir (kişisel kayıt o eylemi ezemez). Kilitli
 * eylemin kurum tuşu **boş olamaz** — «kilitli ama tuşsuz» çelişkisi 400 döner.
 * Kurum, oturumun etkin kurumudur (`user.org`); boşsa «kurum atanmamış» grubu.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  let row;
  try {
    row = await getOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY);
  } catch {
    return NextResponse.json({ error: "Kurum politikası deposuna ulaşılamadı" }, { status: 503 });
  }
  const policy = policyFromRow(row);
  return NextResponse.json({
    ok: true, org, orgLabel: policyOrgLabel(org),
    policy, defaults: DEFAULT_SHORTCUTS, allowed: SHORTCUT_ACTIONS,
  });
}

export async function PATCH(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const patch = sanitizeShortcutPatch(body.shortcuts);
  // Kilit yalnız açıkça gönderildiğinde değişir (undefined = dokunma).
  const lockedSent = body.locked !== undefined;
  const lockedPatch = lockedSent ? parseLockedActions(body.locked) : null;
  if (!patch && !lockedSent) {
    return NextResponse.json(
      { error: "Geçerli kısayol ataması ya da kilit listesi gerekli", allowed: SHORTCUT_ACTIONS },
      { status: 400 },
    );
  }
  let currentRow;
  try {
    currentRow = await getOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY);
  } catch {
    return NextResponse.json({ error: "Kurum politikası okunamadı" }, { status: 503 });
  }
  const current = currentRow ? parsePolicyValue(currentRow.value) : { shortcuts: { ...DEFAULT_SHORTCUTS }, locked: [] };
  const base: ShortcutMap = current.shortcuts;
  const next = patch ? mergeShortcutPatch(base, patch) : { ...base };
  const locked = lockedPatch ?? current.locked.filter((x) => (SHORTCUT_ACTIONS as readonly string[]).includes(x));
  if (lockedSent) {
    const rawList = Array.isArray(body.locked) ? body.locked : [];
    const unknown = rawList.filter((v) => typeof v !== "string" || !(SHORTCUT_ACTIONS as readonly string[]).includes(v));
    if (unknown.length > 0) {
      return NextResponse.json(
        { error: `Kilit listesinde bilinmeyen eylem var: ${unknown.map((v) => String(v)).join(", ")}`, allowed: SHORTCUT_ACTIONS },
        { status: 400 },
      );
    }
  }
  const keyless = locked.filter((x) => (next[x] ?? []).length === 0);
  if (keyless.length > 0) {
    return NextResponse.json(
      { error: `Kilitli eylem tuşsuz olamaz: ${keyless.join(", ")}`, keyless },
      { status: 400 },
    );
  }
  const conflicts = shortcutMapConflicts(next);
  if (conflicts.length > 0) {
    return NextResponse.json(
      { error: `Kurum kısayol politikasında çakışma: ${conflictMessage(conflicts)}`, conflicts },
      { status: 409 },
    );
  }
  let written;
  try {
    written = await setOrgPolicy(
      org, ORG_SHORTCUT_POLICY_KEY, { shortcuts: next, locked },
      { id: a.user.id, name: a.user.fullName },
    );
  } catch {
    written = false;
  }
  if (!written) {
    return NextResponse.json({ error: "Kurum politikası yazılamadı (şema/DDL yetkisi)" }, { status: 503 });
  }
  await audit(a.user, "admin.shortcut_policy", "org", org || "(atanmamış)", {
    patched: patch ? Object.keys(patch) : [], locked, ...policySummary(next),
  });
  const row = await getOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY).catch(() => null);
  return NextResponse.json({ ok: true, org, orgLabel: policyOrgLabel(org), policy: policyFromRow(row) });
}

export async function DELETE(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const org = a.user.org ?? "";
  let removed;
  try {
    removed = await clearOrgPolicy(org, ORG_SHORTCUT_POLICY_KEY);
  } catch {
    removed = false;
  }
  if (!removed) {
    return NextResponse.json({ error: "Kurum politikası silinemedi (şema/DDL yetkisi)" }, { status: 503 });
  }
  await audit(a.user, "admin.shortcut_policy.reset", "org", org || "(atanmamış)", {});
  return NextResponse.json({ ok: true, org, orgLabel: policyOrgLabel(org), policy: null });
}
