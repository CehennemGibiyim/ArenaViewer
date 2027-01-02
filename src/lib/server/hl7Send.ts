/**
 * HL7 v2 MLLP çıkış istemcisi — ORU^R01 gönderimi ve ACK bekleme.
 *
 * Mesaj kurulması `src/lib/hl7Oru.ts` içindedir; burada yalnız taşıma vardır:
 * TCP bağlantısı, MLLP çerçeveleme, zaman aşımı, ACK (MSA-1) okuma.
 * Hata metinleri yalnız ev sahibi/süre bilgisi taşır; mesaj içeriği
 * (hasta/rapor metni) hata ya da kayıt yoluna asla yazılmaz.
 */
import { connect, type Socket } from "node:net";
import { frameMllp, parseHl7 } from "@/lib/hl7";

export interface MllpAck {
  /** MSA-1: AA (kabul) / AR (red) / AE (hata). */
  ackCode: string;
  /** MSA-2: yankılanan mesaj denetim kimliği. */
  controlId?: string;
  /** MSA-3 kısa metni (varsa). */
  text?: string;
}

export interface SendHl7Options {
  timeoutMs?: number;
}

/** Çerçeveli mesajı gönderir, ACK'i ayrıştırıp döner. Süre aşımında hata fırlatır. */
export async function sendHl7Mllp(
  host: string,
  port: number,
  message: string,
  opts: SendHl7Options = {},
): Promise<MllpAck> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const framed = frameMllp(message);
  return new Promise<MllpAck>((resolve, reject) => {
    const socket: Socket = connect({ host, port });
    socket.setEncoding("utf8");
    let buf = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`HL7 ACK zaman aşımı (${timeoutMs} ms, ${host}:${port})`))),
      timeoutMs,
    );
    socket.on("error", (err) =>
      finish(() => reject(new Error(`HL7 bağlantı hatası (${host}:${port}): ${err.message}`))),
    );
    socket.on("connect", () => socket.write(framed));
    socket.on("data", (chunk: string) => {
      buf += chunk;
      if (!buf.includes("\x1c")) return;
      const parsed = parseHl7(buf);
      const msa = parsed?.segments.find((s) => s.name === "MSA");
      const ackCode = (msa?.fields[1] ?? "").trim().toUpperCase();
      finish(() => {
        if (!parsed || !ackCode) {
          reject(new Error(`HL7 ACK ayrıştırılamadı (${host}:${port})`));
        } else {
          resolve({
            ackCode,
            controlId: (msa?.fields[2] ?? "").trim() || undefined,
            text: (msa?.fields[3] ?? "").trim() || undefined,
          });
        }
      });
    });
  });
}
