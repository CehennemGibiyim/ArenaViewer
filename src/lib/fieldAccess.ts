/**
 * Alan düzeyi rol matrisi ve hasta kimliği maskeleme (t-privacy / f-kimlik-rbac).
 *
 * Satır düzeyi görünürlük `privacyPolicy.ts` içinde; bu modül **alan** düzeyini
 * tanımlar: aynı satırı gören teknisyen ile radyolog farklı alanları görür.
 * Amaç, gereksiz hasta kimliği ifşasını azaltmak (veri minimizasyonu) —
 * tanı ve raporlama akışı bozulmadan.
 *
 * Kural: maskeleme **sunucuda** yapılır. İstemciye tam değer gönderip
 * "gizle" demek maskeleme sayılmaz.
 */

/**
 * `arator` (araştırmacı) **hiçbir kimlik alanını tam görmez**: klinik kullanıcı
 * değildir, veri minimizasyonu gereği baş harf/son 4 hane düzeyinde kalır.
 */
export type FieldRole = "yonetici" | "radyolog" | "teknisyen" | "arator" | "misafir";

export type PatientField =
  | "patientName"
  | "patientId"
  | "patientAge"
  | "accession"
  | "institution"
  | "studyDate";

export interface FieldRule {
  field: PatientField;
  label: string;
  /** Bu alanı **tam** gören roller. */
  fullRoles: FieldRole[];
  /** Diğer roller için maskeleme biçimi. */
  mask: "bas-harf" | "son-4" | "gizli" | "yil";
  rationale: string;
}

export const FIELD_RULES: readonly FieldRule[] = [
  {
    field: "patientName", label: "Hasta adı", fullRoles: ["yonetici", "radyolog"], mask: "bas-harf",
    rationale: "Teknisyen iş listesinde hastayı baş harflerle ayırt eder; tam ad tanı akışı için gerekli değildir.",
  },
  {
    field: "patientId", label: "Hasta numarası", fullRoles: ["yonetici", "radyolog"], mask: "son-4",
    rationale: "Eşleştirme için son dört hane yeter; tam kimlik yalnız hekim/yöneticide.",
  },
  {
    field: "patientAge", label: "Yaş", fullRoles: ["yonetici", "radyolog"], mask: "gizli",
    rationale: "Yaş tek başına kimliklendirici olabilir; teknisyen iş akışı için gerekli değildir.",
  },
  {
    field: "accession", label: "Accession numarası", fullRoles: ["yonetici", "radyolog"], mask: "son-4",
    rationale: "Çalışma eşleştirmesi son dört haneyle yapılabilir.",
  },
  {
    field: "institution", label: "Kurum", fullRoles: ["yonetici", "radyolog", "teknisyen", "arator", "misafir"], mask: "gizli",
    rationale: "Kurum bilgisi hasta kimliği değildir; iş akışı için görünür kalır.",
  },
  {
    field: "studyDate", label: "Tetkik tarihi", fullRoles: ["yonetici", "radyolog", "teknisyen"], mask: "yil",
    rationale: "İş akışı tarih gerektirir; misafir yalnız yılı görür.",
  },
];

export function normalizeRole(role: string | null | undefined): FieldRole {
  const r = String(role ?? "").trim().toLocaleLowerCase("tr-TR");
  if (r === "yonetici" || r === "radyolog" || r === "teknisyen" || r === "arator") return r;
  return "misafir";
}

export function fieldVisible(role: string | null | undefined, field: PatientField): boolean {
  const rule = FIELD_RULES.find((f) => f.field === field);
  if (!rule) return false;
  return rule.fullRoles.includes(normalizeRole(role));
}

/** Ad → baş harfler ("Ayşe Yılmaz" → "A. Y."); boşsa "—". */
export function initials(name: string): string {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  return parts.map((p) => `${p[0]?.toLocaleUpperCase("tr-TR") ?? ""}.`).join(" ");
}

/** Son N karakteri göster, gerisini gizle: "TR-00012345" → "••••••2345". */
export function keepLast(value: string, n = 4): string {
  const v = String(value ?? "").trim();
  if (!v) return "—";
  if (v.length <= n) return v.replace(/./g, "•");
  return "•".repeat(Math.min(8, v.length - n)) + v.slice(-n);
}

/** Yıl: "2026-05-05" → "2026"; geçersizse "—". */
export function yearOf(date: string): string {
  const m = String(date ?? "").match(/^(\d{4})/);
  return m ? m[1] : "—";
}

export function maskValue(role: string | null | undefined, field: PatientField, value: string): string {
  if (fieldVisible(role, field)) return String(value ?? "");
  const rule = FIELD_RULES.find((f) => f.field === field);
  switch (rule?.mask) {
    case "bas-harf": return initials(value);
    case "son-4": return keepLast(value, 4);
    case "yil": return yearOf(value);
    case "gizli":
    default: return "—";
  }
}

/** Kimlik taşıyan alanlar (mapStudyRow / SavedReport ile uyumlu). */
export interface Identifiable {
  patientName?: string;
  patientId?: string;
  patientAge?: string;
  accession?: string;
  institution?: string;
  studyDate?: string;
}

/**
 * Satırın kimlik alanlarını role göre maskeler. Girdi **değiştirilmez**;
 * alan yoksa eklenmez (sözleşme bozulmaz).
 */
export function maskIdentifiers<T extends Identifiable>(role: string | null | undefined, row: T): T {
  const out: Identifiable = { ...row };
  for (const rule of FIELD_RULES) {
    const key = rule.field;
    const v = out[key];
    if (typeof v !== "string") continue;
    out[key] = maskValue(role, key, v);
  }
  return out as T;
}

export interface MatrixRow {
  field: PatientField;
  label: string;
  roles: Record<FieldRole, string>;
  rationale: string;
}

const ROLES: FieldRole[] = ["yonetici", "radyolog", "teknisyen", "arator", "misafir"];

/** Yönetim → Güvenlik sekmesinde gösterilecek insan-okur matris. */
export function accessMatrixSummary(): MatrixRow[] {
  return FIELD_RULES.map((r) => ({
    field: r.field,
    label: r.label,
    rationale: r.rationale,
    roles: ROLES.reduce((acc, role) => {
      acc[role] = r.fullRoles.includes(role) ? "tam" : `maskeli (${r.mask})`;
      return acc;
    }, {} as Record<FieldRole, string>),
  }));
}

/** Teknisyenin raporda göreceği kimlik satırı (ör. yazdırma başlığı). */
export function displayIdentifiers(role: string | null | undefined, row: Identifiable): string {
  const name = maskValue(role, "patientName", row.patientName ?? "");
  const id = maskValue(role, "patientId", row.patientId ?? "");
  return [name, id].filter((x) => x && x !== "—").join(" · ");
}
