/**
 * Cine videosu kapsayıcı seçimi (w-export: MP4 çıktısı).
 *
 * Neden ayrı saf modül: `MediaRecorder` desteği tarayıcıya göre değişir ve
 * **her tarayıcı MP4 kodlayamaz**. Yanlış MIME seçilirse kayıt ya hiç başlamaz
 * ya da ".mp4" adıyla WebM baytları indirilir (paylaşılan raporda açılmaz).
 * Burada yalnız "hangi MIME gerçekten destekleniyor" kararı verilir; seçim
 * kullanıcıya indirme uzantısı ve etiketiyle **aynı** biçimde yansıtılır.
 */

export type VideoContainer = "mp4" | "webm";

export interface VideoMimeCandidate {
  mime: string;
  container: VideoContainer;
  /** Kullanıcıya gösterilecek kısa etiket */
  label: string;
}

export interface VideoCodecChoice extends VideoMimeCandidate {
  /** İndirme uzantısı (nokta dahil) */
  ext: ".mp4" | ".webm";
}

/**
 * Tercih sırası: MP4 (H.264) → WebM (VP9 → VP8). H.264, PACS/rapor ve sunum
 * araçlarında en geniş uyumluluğa sahiptir; WebM yalnız tarayıcı içi oynatma
 * için yedektir. `video/mp4` (codecs'siz) son çare: bazı tarayıcılar codec
 * parametresini reddedip kapsayıcıyı kabul eder.
 */
export const VIDEO_MIME_CANDIDATES: readonly VideoMimeCandidate[] = [
  { mime: "video/mp4;codecs=avc1.42E01E", container: "mp4", label: "MP4 (H.264 Baseline)" },
  { mime: "video/mp4;codecs=avc1.4D401E", container: "mp4", label: "MP4 (H.264 Main)" },
  { mime: "video/mp4", container: "mp4", label: "MP4" },
  { mime: "video/webm;codecs=vp9", container: "webm", label: "WebM (VP9)" },
  { mime: "video/webm;codecs=vp8", container: "webm", label: "WebM (VP8)" },
  { mime: "video/webm", container: "webm", label: "WebM" },
];

/**
 * Desteklenen ilk adayı döndürür; hiçbiri yoksa `null`.
 * `prefer` yalnız sıralamayı değiştirir, desteklenmeyen biçim **seçilmez**.
 */
export function pickVideoMime(
  isSupported: (mime: string) => boolean,
  opts: { prefer?: VideoContainer | "auto" } = {},
): VideoCodecChoice | null {
  const prefer = opts.prefer ?? "auto";
  const sirali = prefer === "auto"
    ? [...VIDEO_MIME_CANDIDATES]
    : [
        ...VIDEO_MIME_CANDIDATES.filter((c) => c.container === prefer),
        ...VIDEO_MIME_CANDIDATES.filter((c) => c.container !== prefer),
      ];
  for (const c of sirali) {
    let ok = false;
    try { ok = isSupported(c.mime); } catch { ok = false; }
    if (ok) return { ...c, ext: c.container === "mp4" ? ".mp4" : ".webm" };
  }
  return null;
}

/** İndirme dosya adı: uzantı gerçek kapsayıcıdan gelir (yanlış etiket yok). */
export function cineVideoFileName(modality: string, from: number, to: number, choice: VideoCodecChoice): string {
  return `cine-${modality}-${from + 1}-${to + 1}${choice.ext}`;
}
