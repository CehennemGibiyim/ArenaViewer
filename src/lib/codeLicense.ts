/**
 * c-sr-tid1500 — lisans kapısı: kurum kod eşleme tablosunun **kullanım hakkı** beyanı.
 *
 * Neden gerekli: SNOMED CT ve RadLex **ücretsiz kopyalanabilir sözlükler değildir**.
 * SNOMED CT kullanımı ülke üye/ulusal sürüm lisansına (Türkiye'de kurum adına
 * sözleşme) bağlıdır; RadLex kullanımı RSNA atıf/kullanım koşullarına. Ölçüm kodu
 * eşlemesi bu sözlüklerin **kurumun kendi kopyasından** gelir. Yazılım sözlük
 * dağıtmaz; buna rağmen eşleme dosyasının lisanssız bir kopyadan üretilip
 * üretilmediğini ayırt edemez — bu yüzden **beyan** istenir ve beyni kaydedilir.
 *
 * Tasarım kararları:
 *  1. **Beyan yoksa yükleme yapılmaz** (fail-closed): dosya, kodu `SCT`/`RID` olan
 *     satır içeriyorsa beyan şarttır. Yalnız `99ATIKVIEWER`/`DCM`/`LN`/`UCUM`
 *     satırları taşıyan dosyalar için beyan gerekmez.
 *  2. **Beyan metni sabittir**: serbest metin kutusu değil, seçilmiş lisans türü +
 *     atıf kabulü. Kullanıcı lisans uydurmaz, tür seçer.
 *  3. **İz:** beyan tablo ile birlikte saklanır (kim/ne zaman/hangi tür) ve rapor
 *     çıktısında (SR/TID 1500 dipnotu, kapsam raporu) atıf satırı üretilir.
 *  4. **Süre/geçerlilik iddiası yok**: beyan "lisansım var" demektir, lisans
 *     sözleşmesinin kendisi kurumdadır; yazılım sözleşmeyi doğrulamaz.
 */

export type LicenseKind =
  /** SNOMED CT ülke üye lisansı (kurum adına sözleşme). */
  | "snomed-uyelik"
  /** RadLex/RSNA kullanım koşulları kabul edildi. */
  | "radlex-rsna"
  /** Her ikisi de kapsanıyor (tek beyan). */
  | "her-ikisi"
  /** Yalnız kurum içi özel kodu (SCT/RID satırı yok). */
  | "lisans-gerekmez";

export const LICENSE_KINDS: { id: LicenseKind; label: string; text: string }[] = [
  {
    id: "snomed-uyelik",
    label: "SNOMED CT ülke üye lisansı",
    text: "Kurum adına SNOMED CT ülke üye/ulusal sürüm lisansı kapsamındayım; SCT kodlarını yalnız kendi kurumumun klinik sisteminde kullanacağım.",
  },
  {
    id: "radlex-rsna",
    label: "RadLex / RSNA kullanım koşulları",
    text: "RadLex kodlarını RSNA kullanım koşulları kapsamında kullanacağım; kaynak (RadLex) rapor dipnotunda belirtilecek.",
  },
  {
    id: "her-ikisi",
    label: "Her ikisi de kapsanıyor",
    text: "Kurum adına hem SNOMED CT ülke üye lisansı hem RadLex/RSNA kullanım koşulları kapsamındayım.",
  },
  {
    id: "lisans-gerekmez",
    label: "Yalnız özel kod (SCT/RID yok)",
    text: "Dosyada SCT/RID satırı yok; yalnız kurum içi özel kodlar ve serbest şemalar kullanılıyor.",
  },
];

export interface LicenseClaim {
  kind: LicenseKind;
  /** Beyan eden kullanıcı (oturumdaki görünen ad). */
  by: string;
  /** Beyan zamanı (ISO). */
  at: string;
  /** Beyan metninin sürümü — metin değişirse eski beyan otomatik geçerli sayılmaz. */
  version: number;
}

export const LICENSE_CLAIM_VERSION = 1;

/** Dosyada SCT/RID satırı var mı (beyan şartı). */
export function requiresLicense(schemes: string[]): boolean {
  return schemes.some((s) => s === "SCT" || s === "RID");
}

export type LicenseGate =
  | { ok: true; kind: LicenseKind; claim: LicenseClaim | null; note: string }
  | { ok: false; reason: string; needs: LicenseKind[] };

/**
 * Yükleme kapısı. `claim` yoksa ve dosya SCT/RID içeriyorsa **reddedilir**;
 * `lisans-gerekmez` beyanı SCT/RID içeren dosyada **kabul edilmez** (beyan
 * dosyayla çelişemez). Beyan metni sürümü eskiyse yeniden istenir.
 */
export function licenseGate(schemes: string[], claim: LicenseClaim | null | undefined): LicenseGate {
  const needs = requiresLicense(schemes);
  const needsKinds: LicenseKind[] = needs ? ["snomed-uyelik", "radlex-rsna", "her-ikisi"] : ["lisans-gerekmez"];
  if (!claim) {
    if (!needs) {
      return {
        ok: true, kind: "lisans-gerekmez", claim: null,
        note: "Dosyada SCT/RID satırı yok — lisans beyanı gerekmedi. Kaynak dipnotu yine de yazılır.",
      };
    }
    return {
      ok: false, needs: needsKinds,
      reason:
        "Dosya SNOMED CT (SCT) veya RadLex (RID) kodu içeriyor. Bu sözlüklerin kullanımı kurum lisansına bağlıdır; " +
        "beyan olmadan yüklenmez. Lisans türünü seçip beyanı onaylayın.",
    };
  }
  if (claim.version !== LICENSE_CLAIM_VERSION) {
    return {
      ok: false, needs: needsKinds,
      reason: "Lisans beyanı eski bir metin sürümüne ait — beyan metni değişti, yeniden onaylanmalı.",
    };
  }
  if (needs && claim.kind === "lisans-gerekmez") {
    return {
      ok: false, needs: needsKinds,
      reason:
        "Beyan «lisans gerekmez» diyor ama dosyada SCT/RID satırı var. Beyan dosyayla çelişemez — doğru lisans türünü seçin.",
    };
  }
  if (!needs && claim.kind !== "lisans-gerekmez") {
    return {
      ok: true, kind: claim.kind, claim,
      note: "Dosyada SCT/RID satırı yok; seçilen lisans türü yalnız kayıt amaçlı saklandı.",
    };
  }
  return { ok: true, kind: claim.kind, claim, note: claimNote(claim.kind) };
}

/** Beyan türüne göre rapor dipnotu (SR belgesi + kapsam raporu aynı metni kullanır). */
export function claimNote(kind: LicenseKind): string {
  switch (kind) {
    case "snomed-uyelik":
      return "SNOMED CT kodları kurumun ülke üye lisansı kapsamında kullanılmıştır (© SNOMED International / ülke üye kuruluşu).";
    case "radlex-rsna":
      return "RadLex kodları RSNA RadLex kullanım koşulları kapsamında kullanılmıştır (© Radiological Society of North America).";
    case "her-ikisi":
      return "SNOMED CT ve RadLex kodları kurum lisansı/RSNA kullanım koşulları kapsamında kullanılmıştır (© SNOMED International, © RSNA).";
    case "lisans-gerekmez":
      return "Belgede lisanslı sözlük kodu kullanılmadı; kodlar kurum içi özel şema (99ATIKVIEWER) veya serbest şemalardır.";
  }
}

/** Beyanın özeti (panel + denetim izi): kişi adı **kısaltılmaz**, metin kopyalanmaz. */
export function claimSummary(claim: LicenseClaim): string {
  const kind = LICENSE_KINDS.find((k) => k.id === claim.kind)?.label ?? claim.kind;
  return `${kind} · beyan eden: ${claim.by} · ${claim.at.slice(0, 10)}`;
}
