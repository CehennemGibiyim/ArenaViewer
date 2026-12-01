/**
 * ISO 14971 risk kaydının **tipli** hâli (t-mdr).
 *
 * Kaynak: `docs/RISK_YONETIMI.md`. Belge insan için ayrıntılıdır; bu kayıt
 * makine denetimi (aritmetik, kalan risk, sınıf önerisi, belge kayması) içindir.
 * `tests/mdr-risk.test.ts` belge ile bu kaydı karşılaştırır: biri değişip diğeri
 * güncellenmezse test kırılır (uydurma/eskimiş kayıt yok).
 *
 * Sınır: bu kayıt risk **kabulü** değildir; kabul ve sınıflandırma üreticidedir.
 */
import type { RiskRegisterRow } from "./mdrRisk";

export const RISK_REGISTER: readonly RiskRegisterRow[] = [
  { id: "G1", section: "Genel", hazard: "AI yanlış negatif → erken tedavi ertelenmesi", harm: "Morbidite artışı", probability: 2, severity: 3, residual: 4 },
  { id: "G2", section: "Genel", hazard: "AI yalancı pozitif → gereksiz ek tetkik", harm: "Maliyet, radyasyon", probability: 3, severity: 1, residual: 2 },
  { id: "G3", section: "Genel", hazard: "Otomasyon yanlılığı (AI'yı körü körüne benimseme)", harm: "Tanı hatası", probability: 2, severity: 3, residual: 4 },
  { id: "G4", section: "Genel", hazard: "Görüntü kalitesi/protokol uyuşmazlığı", harm: "Yanlış skor", probability: 2, severity: 2, residual: 3 },
  { id: "G5", section: "Genel", hazard: "Hasta verisinin yetkisiz erişime açılması", harm: "KVKK ihlali", probability: 1, severity: 3, residual: 2 },
  { id: "G6", section: "Genel", hazard: "Veri bozulması/yitimi", harm: "Rapor kaybı", probability: 1, severity: 2, residual: 2 },
  { id: "C1", section: "CXR", hazard: "Zayıf etiketli eğitim → sistemik hata (bias)", harm: "Tanı atlama", probability: 2, severity: 3, residual: 4 },
  { id: "C2", section: "CXR", hazard: "Seyrek sınıflarda yüksek yanlış pozitif", harm: "Aşırı tetkik", probability: 3, severity: 1, residual: 2 },
  { id: "C3", section: "CXR", hazard: "Tek kare/yanlış seri seçimi", harm: "Yanlış skor", probability: 2, severity: 2, residual: 3 },
  { id: "C4", section: "CXR", hazard: "AP/portatif grafide CTR ve kalite farkı", harm: "Ölçüm sapması", probability: 2, severity: 2, residual: 3 },
  { id: "C5", section: "CXR", hazard: "Isı haritası yanlış alanı vurgular", harm: "Yanlış yerleştirme", probability: 2, severity: 3, residual: 4 },
  { id: "T1", section: "BT toraks", hazard: "Küçük (<4 mm) nodülde düşük duyarlılık", harm: "Takip atlaması", probability: 3, severity: 3, residual: 6 },
  { id: "T2", section: "BT toraks", hazard: "HRCT olmayan seride yüksek yanlış pozitif", harm: "Gereksiz tarama", probability: 3, severity: 1, residual: 2 },
  { id: "I1", section: "BT beyin", hazard: "Vaka duyarlılığı %43 (kendi doğrulamamız)", harm: "SAH/ICH atlama", probability: 2, severity: 3, residual: 4 },
  { id: "I2", section: "BT beyin", hazard: "Kesit bazında çok düşük duyarlılık", harm: "Bazı kanamalar görünmez", probability: 2, severity: 3, residual: 4 },
];
