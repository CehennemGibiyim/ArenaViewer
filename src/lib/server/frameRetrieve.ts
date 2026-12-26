/**
 * e-wado-frame — kare getirmede **güvenli geri dönüş** ve **kare sayısı denetimi**.
 *
 * İki gerçek boşluk kapatılıyor:
 *
 *  1. **Kare uç noktası olmayan PACS'ler.** WADO-RS `/frames/` her sunucuda yok
 *     (eski sürümler 404/405, bazıları `Accept` yüzünden 406, kimisi 501 döner).
 *     Önizleme yolu yalnız 1. kareyi istediği için, bu durumda **instance**
 *     indirilip sıkıştırılmamış tek kareli örnekten PixelData (7FE0,0010)
 *     çıkarılabilir — kullanıcı «PACS kare desteklemiyor» hatası yerine görüntüyü
 *     görür. Çok kareli/sıkıştırılmış örnekte geri dönüş **yapılmaz**: yanlış
 *     kareyi doğru sanmak, hata vermekten kötüdür (açık hata döner).
 *
 *  2. **Kare sayısı uyuşmazlığı.** Sunucu istenen N kareden az/çok parça
 *     dönerse istemci `parça[i] → istenen[i]` eşlemesini yapamaz; sıralama
 *     kayarsa kesit yanlış etiketlenir (klinik olarak tehlikeli). Bu modül
 *     sayı uyuşmazlığını **hata** yapar; tüm grup başarısız sayılır.
 *
 * Sınır: bu modül DICOM çözme yapmaz; yalnız sıkıştırılmamış LE tek kareli
 * örnekten ham piksel baytlarını dilimler. Sıkıştırılmış aktarım hâlâ tam
 * indirme + codec yolundan geçer.
 */
import * as dicomParser from "dicom-parser";
import type { PacsConfig } from "@/lib/pacsPresets";
import { PacsHttpError, wadoFrames, wadoInstance } from "./pacs";

/** Kare uç noktası yokken geri dönüşe izin verilen HTTP durumları. */
export const FRAME_FALLBACK_STATUSES = [404, 405, 406, 501] as const;

/** Geri dönüşte kabul edilen (paketsiz) aktarım sözdizimleri — little endian. */
export const RAW_LE_TRANSFER_SYNTAXES = ["1.2.840.10008.1.2", "1.2.840.10008.1.2.1"] as const;

/**
 * Geri dönüşte indirilecek instance için üst boyut (256 MiB).
 * Neden: kare uç noktası yoksa tüm instance iner; 1 GB'lık bir whole-slide
 * dosyasını önizleme için indirmek belleği/ağı boğar. Sınır aşılırsa açık hata
 * verilir (tam indirme yolu bilinçli tercih olmalı).
 */
export const MAX_FALLBACK_INSTANCE_BYTES = 256 * 1024 * 1024;

export type FrameRetrieveVia = "frames" | "instance-fallback";

export interface FrameRetrieveResult {
  parts: Uint8Array[];
  via: FrameRetrieveVia;
  /** Geri dönüş yapıldıysa nedeni (denetim kaydına ve HUD'a taşınır). */
  note?: string;
}

export interface FrameRetrieveDeps {
  wadoFrames: typeof wadoFrames;
  wadoInstance: typeof wadoInstance;
}

const defaultDeps: FrameRetrieveDeps = { wadoFrames, wadoInstance };

function describeStatus(e: unknown): number {
  return e instanceof PacsHttpError ? e.status : 0;
}

/**
 * Kare sayısı uyuşmazlığını **sessizce** geçirmemek için tek kapı.
 * `parts.length !== requested` ise açıklayıcı hata fırlatır.
 */
export function assertFramePartCount(requested: number, parts: readonly Uint8Array[]): void {
  if (parts.length !== requested) {
    throw new Error(
      `PACS kare sayısı uyuşmuyor (istenen ${requested}, dönen ${parts.length}) — ` +
        "kareler yanlış etiketlenmesin diye istek reddedildi; sunucunun /frames/ desteğini kontrol edin.",
    );
  }
}

/** İstenen kare listesini tek kare (1) olarak doğrular; değilse açık hata. */
function requireSingleFirstFrame(frames: readonly number[]): void {
  if (frames.length !== 1 || frames[0] !== 1) {
    throw new Error("Kare uç noktası yok: yalnız 1. kare için instance geri dönüşü yapılabilir; kısmi kare isteği desteklenmiyor.");
  }
}

/**
 * Sıkıştırılmamış (paketsiz) **tek kareli** instance baytlarından PixelData
 * baytlarını çıkarır.
 *
 * Reddetme nedenleri (hepsi açık hata, sessiz veri yok):
 *  - aktarım sözdizimi LE değil (sıkıştırılmış/BE/deflate),
 *  - `NumberOfFrames` > 1,
 *  - PixelData yok ya da boyutu Rows×Columns×Samples×BitsAllocated ile uyuşmuyor.
 */
export function extractSingleFramePixelData(instance: Uint8Array): Uint8Array {
  let ds: ReturnType<typeof dicomParser.parseDicom>;
  try {
    ds = dicomParser.parseDicom(instance);
  } catch (e) {
    // Big-endian/bozuk örneklerde dicom-parser nesne fırlatabilir; metin güvenli çıkarılır.
    const msg = e instanceof Error ? e.message : (e as { message?: string })?.message ?? String(e);
    throw new Error(`Instance DICOM ayrıştırılamadı (aktarım sözdizimi desteklenmiyor olabilir): ${msg}`);
  }

  const transferSyntax = (ds.string("x00020010") ?? "").trim();
  if (!transferSyntax) throw new Error("Instance dosya meta bilgisinde TransferSyntaxUID (0002,0010) yok; geri dönüş güvenli değil.");
  if (!(RAW_LE_TRANSFER_SYNTAXES as readonly string[]).includes(transferSyntax)) {
    throw new Error(
      `Sıkıştırılmış/desteklenmeyen aktarım (${transferSyntax}): kare geri dönüşü yapılmaz — ` +
        "tam indirme + codec yolu gerekir.",
    );
  }

  const framesText = (ds.string("x00280008") ?? "").trim();
  const frameCount = framesText ? Number(framesText) : 1;
  if (!Number.isFinite(frameCount) || frameCount !== 1) {
    throw new Error(
      `Çok kareli örnek (NumberOfFrames=${framesText || "?"}): PACS kare uç noktası yok, ` +
        "kısmi kare çıkarımı desteklenmiyor — tam indirme gerekir.",
    );
  }

  const px = ds.elements.x7fe00010 as { dataOffset?: number; length?: number; fragments?: unknown[] } | undefined;
  if (!px || typeof px.dataOffset !== "number" || !px.length || px.length <= 0) {
    throw new Error("Instance içinde piksel verisi (7FE0,0010) bulunamadı.");
  }
  if (Array.isArray(px.fragments) && px.fragments.length > 0) {
    throw new Error("Piksel verisi parçalı (encapsulated); kare geri dönüşü yapılmaz — tam indirme + codec gerekir.");
  }

  const rows = ds.uint16("x00280010");
  const columns = ds.uint16("x00280011");
  const bitsAllocated = ds.uint16("x00280100") || 16;
  const samples = ds.uint16("x00280002") || 1;
  if (rows && columns && bitsAllocated) {
    const expected = rows * columns * samples * (bitsAllocated / 8);
    // Tek baytlık DICOM dolgusu tolere edilir; fazlası bozuk veri sayılır.
    if (px.length < expected || px.length > expected + 1) {
      throw new Error(
        `Piksel verisi boyutu beklenenle uyuşmuyor (beklenen ${expected}, gelen ${px.length}) — bozuk örnek geri dönüşte kullanılmaz.`,
      );
    }
  }

  const start = px.dataOffset;
  const end = Math.min(instance.length, start + px.length);
  const out = new Uint8Array(end - start);
  out.set(instance.subarray(start, end));
  return out;
}

/**
 * Kareleri getirir; `/frames/` desteklenmiyorsa **yalnız tek kareli
 * sıkıştırılmamış** örnekte instance geri dönüşü yapar.
 *
 * Ağ/TLS/401/403/5xx gibi hatalar geri dönüşe **girmez** (yanlış tanı konmasın).
 */
export async function retrieveFramesWithFallback(
  cfg: PacsConfig,
  ref: { studyUid: string; seriesUid: string; sopUid: string },
  frames: number[],
  accept?: string,
  deps: FrameRetrieveDeps = defaultDeps,
  opts: { maxInstanceBytes?: number } = {},
): Promise<FrameRetrieveResult> {
  try {
    let parts: Uint8Array[];
    try {
      parts = await deps.wadoFrames(cfg, ref, frames, accept);
    } catch (e) {
      // İstenen sıkıştırılmış/özel transfer-syntax PACS tarafından desteklenmiyorsa (406),
      // instance geri dönüşüne düşmeden önce varsayılan (sunucu seçimi) Accept ile bir kez dene.
      if (accept && describeStatus(e) === 406) {
        parts = await deps.wadoFrames(cfg, ref, frames, undefined);
      } else {
        throw e;
      }
    }
    // Kare uç noktası çalışıyorsa sayı mutlaka tutmalı.
    const requested = [...new Set(frames.filter((f) => Number.isInteger(f) && f > 0))].length;
    assertFramePartCount(Math.max(1, requested), parts);
    return { parts, via: "frames" };
  } catch (e) {
    const status = describeStatus(e);
    if (!(FRAME_FALLBACK_STATUSES as readonly number[]).includes(status)) throw e;
    requireSingleFirstFrame(frames);
    const instance = await deps.wadoInstance(cfg, ref.studyUid, ref.seriesUid, ref.sopUid);
    const limit = opts.maxInstanceBytes ?? MAX_FALLBACK_INSTANCE_BYTES;
    if (instance.byteLength > limit) {
      throw new Error(
        `Instance geri dönüşü için çok büyük (${(instance.byteLength / 1024 / 1024).toFixed(0)} MB > ${(limit / 1024 / 1024).toFixed(0)} MB sınırı) — ` +
          "tam indirme/codec yolu kullanılmalı.",
      );
    }
    const bytes = extractSingleFramePixelData(instance);
    return {
      parts: [bytes],
      via: "instance-fallback",
      note: `PACS kare uç noktası yok (HTTP ${status}); 1. kare instance'tan çıkarıldı (${bytes.length} bayt).`,
    };
  }
}
