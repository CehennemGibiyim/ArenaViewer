export type Severity = "kritik" | "yuksek" | "orta" | "dusuk" | "normal";

/**
 * Roller (f-kimlik-rbac). `arator` (araştırmacı/okuyucu) **salt okunur**:
 * yalnız kendisine atanmış çalışmaları ve raporlarını görür; hiçbir yazma
 * izni yoktur (bkz. `rbac.ts` ve `server/auth.ts` salt-okunur kapısı).
 */
export type Role = "yonetici" | "radyolog" | "teknisyen" | "arator";

export interface UserInfo {
  id: number;
  username: string;
  fullName: string;
  title: string;
  regNo: string;
  role: Role;
  /**
   * Etkin kurum kodu (çoklu üyelik). Boş/undefined = hesabın taban rolü geçerli.
   * Yetki bu alandan **türetilmez**; sunucu rolü zaten etkin üyeliğe göre verir.
   */
  org?: string;
}

/** Kesit piksel verisi. Mümkünse Int16/Uint16 saklanır (Float32'ye göre %50 bellek). */
export type Pixels = Float32Array | Int16Array | Uint16Array;

export type ToolName =
  | "wl"
  | "pan"
  | "zoom"
  | "length"
  | "angle"
  | "cobb"
  | "rect"
  | "ellipse"
  | "polygon"
  /** Serbest çizim: basılı tutarak çok noktalı yol; başlangıca dönülürse kapalı ROI. */
  | "freehand"
  | "arrow"
  | "calib"
  | "ellipsoid"
  | "deviation"
  /** Adlandırılmış MSK protokol noktaları (ölçüm yardımcısı; kalıcı ek açkaydı yapılmaz). */
  | "msk"
  /** 3B imleç: tıklanan noktada aynı çerçevedeki diğer panellerin kesidini senkronlar. */
  | "xref"
  /** Düzenleme: çizilmiş ölçümün tutamağını veya gövdesini sürükle. */
  | "edit";

export type Layout = "1x1" | "1x2" | "2x1" | "2x2" | "1x3" | "3x1" | "2x3" | "3x2";

export type AiMode = "kapsamli" | "triyaj" | "ayirici" | "hasta";
/** review: her karede nicel görüntü incelemesi; BT dedektörleri patoloji adaylarını ayrıca üretir. */
export type AiProtocol = "auto" | "review" | "ct-head" | "ct-chest" | "none";

export type FindingApprovalStatus = "onaylandi" | "reddedildi" | "duzenlendi" | "bekliyor";

/** Hekim gerekçesinin kaba sınıfı (r-review); kural tabanlı öneri hekimce onaylanır/değiştirilir. */
export type ReasonClass = "artefakt" | "kalibrasyon" | "yanlis-pozitif" | "anatomi-varyant" | "teknik" | "diger";

export interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Yalnızca DEMO (MR/CR örnek vakaları) için önceden tanımlı bulgu. */
export interface Lesion {
  sliceStart: number;
  sliceEnd: number;
  bbox: BBox;
  label: string;
  detail: string;
  category: string;
  severity: Severity;
  confidence: number;
  anatomicalLocation?: string;
  densityOrSignal?: string;
  sizeMmStr?: string;
}

/** ai-model: yerel derin öğrenme modeli (MONAI) çıktısı; sunucudan gelmez, istemcide hacim çıkarımıyla üretilir. */
export type FindingSource = "cv-heuristic" | "image-review" | "simulated-sample" | "manual" | "ai-model";

export interface FindingMetrics {
  volumeMl?: number;
  maxDiameterMm?: number;
  zExtentMm?: number;
  meanHu?: number;
  maxHu?: number;
  lungRads?: string;
}

export interface Finding {
  id: string;
  sliceIndex: number;
  sliceStart: number;
  sliceEnd: number;
  keySliceNumber: number;
  sliceRangeStr: string;
  zLocationMm?: number;
  anatomicalLocation: string;
  densityOrSignal: string;
  sizeMmStr: string;
  bbox: BBox | null;
  /** Kesit bazlı sınırlayıcı kutu (CV motoru). Yoksa `bbox` kullanılır. */
  sliceBoxes?: Record<number, BBox>;
  label: string;
  detail: string;
  category: string;
  severity: Severity;
  confidence: number;
  /** "heuristic": kalibre edilmemiş aday skoru, "simulated": demo, "none": skor yok */
  confidenceKind: "heuristic" | "simulated" | "none";
  /** Sınıflandırma eşiği (yalnızca AI sınıf modellerinde dolar); belirsizlik bandı için. */
  threshold?: number;
  source: FindingSource;
  metrics?: FindingMetrics;
}

export interface Differential {
  dx: string;
  rationale: string;
  probability: number;
}

/**
 * cv-heuristic: kural tabanlı BT motoru; cxr-model: yerel derin CXR sınıflandırma;
 * image-review: tanısal olmayan kare ölçümü; simulated-sample: önceden tanımlı demo;
 * no-model: inceleme kapalı.
 */
export type EngineKind = "cv-heuristic" | "cxr-model" | "image-review" | "simulated-sample" | "no-model";

/** Piksel verisinden gerçekten hesaplanır; hastalık tanısı veya akış hızı değildir. */
export interface ReviewFrameMetric {
  sliceIndex: number; // 0 tabanlı; ekranda +1 olarak sunulur
  mean: number;
  std: number;
  min: number;
  max: number;
  contrast: number; // %2 ve %98 persentil farkı (görüntü/sinyal birimi)
  changeFromPrevious: number; // önceki kareye kıyasla sinyal dağılımı farkı, yüzde
  colorCoverage?: number; // görüntüdeki renkli piksellerin oranı (görsel ölçüm)
  redCoverage?: number;
  blueCoverage?: number;
  colorBox?: BBox; // yalnızca renkli piksel konumu; lezyon kutusu DEĞİL
}

export interface ImageReview {
  modality: string;
  frameCount: number;
  mode: "color" | "grayscale";
  frames: ReviewFrameMetric[];
  /** 0 tabanlı; yalnızca nicel değişimin en yüksek olduğu temsili kareler. */
  keyFrames: number[];
  notes: string[];
}

export interface ModelCard {
  name: string;
  version: string;
  intendedUse: string;
  method: string;
  limitations: string[];
  validation: string;
}

export interface AnalysisResult {
  findings: Finding[];
  /** Klinik bulgu değil; her kare için gerçek piksel istatistikleri. */
  review?: ImageReview;
  triage: { level: string; score: number; note: string };
  differentials: Differential[];
  patientSummary: string;
  technique: string;
  qualityNote: string;
  findingsText: string;
  impression: string;
  recommendation: string;
  model: string;
  engine: EngineKind;
  modelCard: ModelCard;
  /**
   * a-modelops: sunucunun kayıt defterinden **bu isteğe** atadığı sürüm.
   * Kayıt defteri boşsa/okunamazsa `null` döner (sahte atama yok); neden
   * `servingNote` alanındadır. Tarayıcı içi (statik) demo da `serving: null`
   * taşır çünkü sunucu kayıt defteri yoktur.
   */
  serving?: { name: string; version: string; task: string; bucket: number; fingerprint: string; trafficPercent: number; reason: string } | null;
  servingNote?: string;
}

export interface DicomTag {
  tag: string;
  name: string;
  value: string;
}

// ───────────── DICOM Specialized Objects (SR, PDF, ECG, GSPS, Overlays) ─────────────

export interface DicomOverlayPlane {
  group: number; // e.g. 0x6000, 0x6002
  rows: number;
  cols: number;
  originX: number; // 1-based origin
  originY: number;
  data: Uint8Array; // 1 = foreground overlay, 0 = transparent
  type: "G" | "R"; // Graphics or ROI
  label: string;
  visible?: boolean;
}

export interface GSPSGraphicObject {
  type: "POINT" | "POLYLINE" | "INTERPOLATED" | "CIRCLE" | "ELLIPSE";
  data: number[]; // normalized [0,1] or pixel coordinates
  filled?: boolean;
}

export interface GSPSTextObject {
  text: string;
  anchorPoint?: { x: number; y: number };
  boundingBox?: BBox;
  /** Bu metnin bağlı olduğu görüntü (GSPS 0008,1140 → 0008,1155). */
  referenceSopUid?: string;
}

export interface DicomGSPS {
  id: string;
  /** PR'ın SOP Instance UID'si (0008,0018); güncelleme akışı için önceki instance referansı. */
  sopInstanceUid?: string;
  label: string;
  description: string;
  graphics: GSPSGraphicObject[];
  texts: GSPSTextObject[];
  displayedArea?: { tl: { x: number; y: number }; br: { x: number; y: number } };
  /** PR belgesinin sunduğu seri (0008,1115 → 0020,000E); içe aktarmada eşleştirme için. */
  presentedSeriesUid?: string;
  /**
   * Grafik nesnelerinin sırayla bağlı olduğu görüntü UID'leri (0008,1140 → 0008,1155).
   * Eksik/bilinmeyen konumlarda boş dize bulunur — tahmin edilmez.
   */
  referenceSopUids?: (string | undefined)[];
  /** Grafik nesneleriyle aynı sıradaki Graphic Layer kimlikleri (0070,0002). */
  layers?: string[];
  presentationLutShape?: "IDENTITY" | "INVERSE";
}

export interface SRNode {
  id: string;
  relationship?: string;
  valueType: "CONTAINER" | "TEXT" | "CODE" | "NUM" | "DATETIME" | "UIDREF" | "PNAME" | "IMAGE" | "COMPOSITE";
  conceptName?: { code: string; scheme: string; meaning: string };
  textValue?: string;
  codeValue?: { code: string; scheme: string; meaning: string };
  numValue?: { value: number; unit: string };
  referencedSlice?: number;
  children?: SRNode[];
}

export interface DicomSRDocument {
  id: string;
  title: string;
  sopInstanceUid: string;
  templateId?: string;
  completionFlag?: string;
  verificationFlag?: string;
  root: SRNode;
}

export interface EncapsulatedPDFDocument {
  id: string;
  title: string;
  sopInstanceUid: string;
  dataUrl: string;
  sizeBytes: number;
}

export interface ECGChannel {
  leadName: string;
  samples: Float32Array; // in mV
  samplingFrequency: number;
  sensitivity: number; // mm/mV
}

export interface DicomECGWaveform {
  id: string;
  title: string;
  samplingFrequency: number;
  durationSec: number;
  channels: ECGChannel[];
}

export interface DicomVideoSequence {
  id: string;
  title: string;
  /** İsteğe bağlı önceden oluşturulmuş object URL (bileşenler kendi URL'ini yönetir). */
  videoUrl?: string;
  frameRate: number;
  totalFrames: number;
  /** Kapsüllenmiş video dosyasının tamamı (fragment'ların birleşimi). */
  payload: Uint8Array;
  /** MIME türü (video/mpeg | video/mp4); oynatma tarayıcıya bağlıdır. */
  mimeType: string;
  /** İnsan okunur codec etiketi (ör. "MPEG-4 AVC/H.264 (High Profile @L4.1)"). */
  codecLabel: string;
}

export type SpecialSeriesType = "image" | "sr" | "pdf" | "ecg" | "video";

export interface PaletteColorLUT {
  /** İlk–son segment arasını kapsayan genişletilmiş (bitişik) boyut. */
  numEntries: number;
  firstMapped: number;
  bits: number;
  r: Uint8Array | Uint16Array;
  g: Uint8Array | Uint16Array;
  b: Uint8Array | Uint16Array;
  /** Tanımlayıcıda arka arkaya kaç üçlü (segment) bulundu (tek = 1). Bilgi amaçlıdır. */
  segments?: number;
  /** Veri **segmentli** palet sözdizimiyle (0028,1221–1223, opcode'lu) geldi mi. */
  segmented?: boolean;
  /** Segmentli veride çözülen segment adedi (bilgi amaçlı). */
  decodedSegments?: number;
  /** Çözümleme sırasında oluşan sorun (eksik/kesik veri); yoksa boş. */
  problem?: string;
  /**
   * Alfa kanalı (0028,1204 / segmentli 0028,1224): giriş başına harmanlama/opaklık
   * değeri (0–255). Kendi ızgarasında saklanır; indeks `alphaFirstMapped` ile eşlenir.
   * Standarta göre alfa tanımlayıcı daima 8 bittir. Yoksa alfa kanalı yoktur.
   */
  a?: Uint8Array;
  /** Alfa ızgarasının ilk eşlenen değeri (0028,1104 ikinci değer). */
  alphaFirstMapped?: number;
}

/**
 * Gömülü ICC profili başlık bilgisi (0028,2000) — yalnız tanımlama amaçlıdır;
 * renk dönüşümü ayrı bir CMM gerektirir ve burada **uygulanmaz**.
 */
export interface IccProfileInfo {
  /** Başlıkta beyan edilen profil boyutu (bayt). */
  declaredSize: number;
  /** Elementin gerçek veri uzunluğu (bayt). */
  byteLength: number;
  /** 36. bayttaki 'acsp' imzası doğrulandı mı. */
  signatureOk: boolean;
  /** Girdi renk uzayı imzası (örn. "RGB"); yazdırılabilir değilse "". */
  inputSpace: string;
  /** Bağlantı uzayı (PCS) imzası (örn. "XYZ", "Lab"). */
  pcs: string;
  /** İşleme amacı (0=perceptual, 1=relative colorimetric, 2=saturation, 3=absolute). */
  intent: number;
}

/** Mamografi (MG) serisine ait DICOM etiketleri. Etiket yoksa ilgili alan boş kalır (tahmin üretilmez). */
export interface MammographyInfo {
  /** Image Laterality (0020,0062): "R" | "L" | "" */
  laterality: "R" | "L" | "";
  /** View Position (0018,5101) ham değeri: CC, MLO, ML, XCCL vb. */
  viewPosition: string;
  /** Breast Implant Present (0028,1300) = YES */
  implant: boolean;
  /** Tomosentez (DBT): ImageType/SeriesDescription içinde TOMOSYNTHESIS, 3D veya DBT geçiyor. */
  tomosynthesis: boolean;
}

/** SUVlbm / SUVbsa varyantı (boy ve cinsiyet gerektirir). */
export interface SuvVariantInfo {
  /** Piksel (Bq/mL) × factor = SUV varyantı. Hesaplanamadıysa null. */
  factor: number | null;
  /** Yağsız kütle (kg) — yalnız SUVlbm için. */
  lbmKg?: number | null;
  /** Vücut yüzey alanı (m²) — yalnız SUVbsa için. */
  bsaM2?: number | null;
  /** Kısa Türkçe açıklama (hesaplanamadıysa nedeni). */
  note: string;
}

export interface SuvInfo {
  /** SUVbw = piksel (Bq/mL) × factor. null ise hesaplanamadı; neden `note` içinde. */
  factor: number | null;
  units: string;
  kind: "SUVbw";
  note: string;
  weightKg?: number;
  doseBq?: number;
  halfLifeS?: number;
  deltaS?: number;
  /** Hasta boyu (cm) — (0010,1020) Patient Size yorumundan. */
  heightCm?: number | null;
  /** (0010,1020) yorumu: metre mi cm mi olduğu varsayımı. */
  heightAssumed?: "m" | "cm" | null;
  /** Hasta cinsiyeti (0010,0040). */
  sex?: "M" | "F" | "unknown";
  /** SUVlbm / SUVbsa varyantları (boy/cinsiyet varsa dolu). */
  variants?: { lbm: SuvVariantInfo; bsa: SuvVariantInfo };
}

/** Ham kesit geometrisi: eksik/geçersiz alan null; doğrulanmış afin değildir. */
export interface SliceGeometryMetadata {
  ipp: number[] | null;
  iop: number[] | null;
  pixelSpacing: number[] | null;
  frameOfReferenceUid: string | null;
  studyInstanceUid: string | null;
  seriesInstanceUid: string | null;
  sopClassUid: string | null;
  sopInstanceUid: string | null;
}

export interface SeriesData {
  id: string;
  seriesUid?: string;
  modality: string;
  description: string;
  bodyPart: string;
  patientName: string;
  patientId: string;
  patientAge: string;
  patientSex: string;
  studyDate: string;
  institution: string;
  studyUid: string;
  width: number;
  height: number;
  pixelSpacing: number;
  sliceThickness: number;
  sliceSpacing?: number;
  /** Sunucudaki depolanmış çalışma kimliği (yalnız storedStudies üzerinden açılırsa; canlı XA/US akışı için). */
  storedStudyId?: number;
  /** Seri/Acquisition Time (gün başlangıcından saniye) — TIC zaman ekseni için. */
  seriesTime?: number | null;
  slicePositions?: number[];
  /** Kesit başına ImagePositionPatient [x,y,z] (mm), kesit sırasıyla. */
  ipp?: number[][];
  /** Her görüntüyle sıralı ham DICOM meta verisi; çok karede null. Güvenilirlik ayrıca denetlenmeli. */
  sliceGeometry?: (SliceGeometryMetadata | null)[];
  /** Kesit başına SOP Instance UID ve ortak SOP Class UID (KO/SR başvuruları için). */
  sopUids?: string[];
  /**
   * Kesitlerle AYNI sırada AcquisitionTime/SeriesTime (gün başlangıcından saniye);
   * etikette zaman yoksa null. Dinamik seri zaman ekseni (CTP/TIC) için tutulur;
   * dizi yoksa zaman bilgisi bilinmiyor demektir (uydurma yapılmaz).
   */
  acquisitionTimesSec?: (number | null)[];
  sopClassUid?: string;
  /** Sütun (x) yönündeki piksel aralığı; `pixelSpacing` satır (y) aralığıdır. */
  pixelSpacingX?: number;
  suv?: SuvInfo;
  /** Yalnızca MG serilerinde doldurulur. */
  mammo?: MammographyInfo;
  orientation?: number[];
  frameOfRef?: string;
  defaultWL: number;
  defaultWW: number;
  unit: string;
  photometric?: string;
  isColor?: boolean;
  rgbaSlices?: Uint32Array[];
  paletteLut?: PaletteColorLUT;
  /** Gömülü ICC profili başlığı (0028,2000); varsa. Dönüşüm uygulanmaz, yalnız raporlanır. */
  icc?: IccProfileInfo;
  overlays?: DicomOverlayPlane[];
  gsps?: DicomGSPS[];
  specialType?: SpecialSeriesType;
  srData?: DicomSRDocument;
  pdfData?: EncapsulatedPDFDocument;
  ecgData?: DicomECGWaveform;
  videoData?: DicomVideoSequence;
  slices: Pixels[];
  lesions: Lesion[];
  tags: DicomTag[];
  isSample: boolean;
  files?: File[];
  /** Tam lazy-pixel: henüz indirilmemiş kesit sayısı (0/tanımsızsa tam yüklü). */
  lazyPending?: number;
}

// ───────────── Hanging Protocols Engine ─────────────

export interface HangingProtocolCellConfig {
  cellIndex: number;
  seriesMatcher?: {
    modality?: string;
    descriptionRegex?: string;
    protocolNameRegex?: string;
    sequenceIndex?: number;
    /** Mamografi: Image Laterality eşleşmesi ("R" | "L"). */
    laterality?: string;
    /** Mamografi: View Position eşleşmesi ("CC" | "MLO" ...). */
    view?: string;
  };
  windowPreset?: string;
  customWL?: { wl: number; ww: number };
  syncSlice?: boolean;
  invert?: boolean;
  rotation?: 0 | 90 | 180 | 270;
  zoom?: number;
}

export interface HangingProtocolRule {
  id: string;
  name: string;
  description: string;
  isSystem?: boolean;
  match: {
    modalities?: string[];
    bodyParts?: string[];
    seriesDescriptionRegex?: string;
    protocolNameRegex?: string;
    minSeriesCount?: number;
  };
  layout: Layout;
  cells: HangingProtocolCellConfig[];
}

/** Kurumla paylaşılan özel asma protokolü kaydı (sahibiyle birlikte saklanır). */
export interface HangingProtocolShare {
  protocol: HangingProtocolRule;
  ownerId: number;
  ownerName: string;
  sharedAt: string;
}

// ───────────── Annotations, Key Images, Reports & State ─────────────

export type AnnotationKind = "length" | "angle" | "cobb" | "arrow" | "rect" | "ellipse" | "polygon" | "freehand" | "calib" | "ellipsoid" | "deviation" | "msk";

export interface AnnotationStats {
  mean: number;
  std: number;
  min: number;
  max: number;
  pixelCount: number;
}

export interface Annotation {
  id: string;
  kind: AnnotationKind;
  slice: number;
  points: { x: number; y: number }[];
  text?: string;
  stats?: AnnotationStats;
  /**
   * Kapalı serbest çizim (kind: "freehand") — yol başlangıç noktasına döndüyse
   * true; noktalar ilk nokta tekrar edilmeden saklanır (çokgen gibi kapanış
   * çizgiyle kurulur). Diğer türlerde kullanılmaz.
   */
  closed?: boolean;
}

export interface KeyImage {
  id: string;
  slice: number;
  note: string;
  dataUrl: string;
}

export interface WindowPreset {
  name: string;
  wl: number;
  ww: number;
}

export interface ReportVersion {
  id: number;
  versionNo: number;
  action: string;
  createdByName: string;
  createdAt: string;
  /** report_versions.snapshot — JSON metni; eski sürümlerde findingsJson olmayabilir. */
  snapshot?: string | null;
}

export interface ReportAddendum {
  id: number;
  text: string;
  createdByName: string;
  createdAt: string;
}

export interface SavedReport {
  id: number;
  studyId: number;
  status: "taslak" | "onaylandi";
  version: number;
  mode: string;
  clinicalInfo: string;
  technique: string;
  findingsText: string;
  impression: string;
  recommendation: string;
  findingsJson: Finding[];
  findingsApproval: Record<string, FindingApprovalStatus>;
  /** Reddedilen/düzenlenen bulgu için hekimin yazdığı gerekçe (bulgu id → metin). Eski kayıtlarda yoktur. */
  findingsReason?: Record<string, string>;
  /** Gerekçe sınıfları (bulgu id → sınıf); hekimin onayladığı/değiştirdiği seçim. Eski kayıtlarda yoktur. */
  findingsReasonClass?: Record<string, ReasonClass>;
  /** Cümle → bulgu bağları anlık görüntüsü (r-link). Eski kayıtlarda yoktur. */
  findingLinks?: import("./reportLinks").StoredReportLink[];
  triageLevel: string;
  triageScore: number;
  aiModel: string;
  engine: string;
  modelCard: string;
  approvedBy: string;
  doctorTitle: string;
  doctorRegNo: string;
  institution: string;
  approvedAt: string | null;
  contentHash: string;
  signatureMeta: string;
  keyImageDataUrl: string;
  createdAt: string;
  updatedAt: string;
  patientName: string;
  patientId: string;
  patientAge: string;
  patientSex: string;
  studyDate: string;
  studyUid: string;
  modality: string;
  bodyPart: string;
  seriesDescription: string;
}

export interface StudyRow {
  id: number;
  studyUid: string;
  patientName: string;
  patientId: string;
  patientAge: string;
  patientSex: string;
  modality: string;
  bodyPart: string;
  studyDate: string;
  seriesDescription: string;
  institution: string;
  sliceCount: number;
  workStatus: string;
  assignedTo: number | null;
  assignedToName: string;
  triageLevel: string;
  triageScore: number;
  aiEngine: string;
  /** İstem formundan gelen endikasyon (d-icd); boş olabilir. */
  indication?: string;
  source: string;
  hasFiles: boolean;
  reportStatus: "taslak" | "onaylandi" | null;
  /** Etkin ekip etiketi kimlikleri (h-label); iş listesi rozetleri bundan çizilir. */
  labels?: string[];
  updatedAt: string;
}

/** `adt`: HBYS hasta kimliği düzeltmesi/birleştirme uyarısı (e-hl7-mwl). */
export type NotificationKind = "finding" | "followup" | "adt";
export type FollowupStatus = "acik" | "tamamlandi" | "iptal";

export interface NotificationRow {
  id: number;
  createdAt: string;
  kind: NotificationKind | null;
  severity: string;
  studyUid: string;
  message: string;
  ackBy: number | null;
  ackByName: string;
  ackAt: string | null;
  /** Çağıran kullanıcının okuma zamanı (okundu kaydı; ack'ten ayrı sınıf). */
  readAt?: string | null;
  /** Kapanış döngüsü kanıtı (D1). */
  relayedTo: string;
  relayedAt: string | null;
  escalated: boolean;
  escalatedAt: string | null;
  /** Takip önerisi (D2). */
  modality: string;
  bodyRegion: string;
  recommendedIntervalDays: number | null;
  dueDate: string;
  status: FollowupStatus;
  completedAt: string | null;
  reportId: number | null;
  /** Otomatik hatırlatma (d-close-loop): son hatırlatma anı ve sayısı. */
  lastReminderAt?: string | null;
  reminderCount?: number;
  /** Ayrıştırılmış eskalasyon hedefi. */
  escalationRole?: string;
  escalationContact?: string;
  /** Takip kapanış kanıtı (d-followup): sonuç metni ve doğrulayan kişi. */
  outcomeText?: string;
  confirmedByName?: string;
  confirmedAt?: string | null;
  /** Kapanış döngüsü süre durumu (sunucu hesaplar; d-close-loop). */
  loopState?: "yeni" | "gecikmis" | "eskalasyon-gerekli" | "eskale-edildi" | "iletildi" | "alinmis";
  loopLabel?: string;
  ageMinutes?: number;
  dueInMinutes?: number;
}

export interface TemplateRow {
  id: number;
  name: string;
  modality: string;
  bodyPart: string;
  indication: string;
  protocol: string;
  technique: string;
  findings: string;
  impression: string;
  recommendation: string;
}
