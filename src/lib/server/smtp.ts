/**
 * Minimal SMTP istemcisi (w-auth: kendi kendine parola sıfırlama).
 *
 * Neden kendi istemcisi: projede SMTP bağımlılığı yok ve bir e-posta kütüphanesi
 * eklemek tedarik zinciri yüzeyini büyütür. Burada **yalnız** parola sıfırlama
 * iletisi için gereken asgari akış var: EHLO → (STARTTLS) → AUTH LOGIN →
 * MAIL FROM → RCPT TO → DATA → QUIT. Protokol konuşması `SmtpTransport`
 * arayüzüne bağlıdır; testler sahte taşıma ile ağa çıkmadan sınar.
 *
 * Dürüst sınırlar:
 *  - EK/HTML/MIME yok; düz metin UTF-8 gövde gönderilir.
 *  - SMTP sunucusu kimlik doğrulama istemiyorsa `SMTP_USER`/`SMTP_PASS` boş
 *    bırakılabilir; istiyorsa AUTH LOGIN denenir ve hata **görünür** döner.
 *  - Yapılandırma yarım/çelişkiliyse gönderim yapılmaz (fail-closed):
 *    `secure` + `starttls` birlikte, eksik parola, geçersiz adres vb.
 *  - Başlık enjeksiyonu (CRLF) reddedilir; gövdede satır başı nokta kaçırılır.
 */
import net from "node:net";
import tls from "node:tls";
import { isValidEmail } from "@/lib/emailIdentity";

export interface SmtpConfig {
  host: string;
  port: number;
  /** Doğrudan TLS (genellikle 465). */
  secure: boolean;
  /** Düz bağlantıda STARTTLS yükseltmesi (genellikle 587). */
  starttls: boolean;
  user: string;
  pass: string;
  from: string;
  timeoutMs: number;
}

export type SmtpConfigResult =
  | { ok: true; config: SmtpConfig }
  | { ok: false; kind: "yapilandirilmadi"; missing: string[] }
  | { ok: false; kind: "gecersiz"; error: string };

const bool = (v: string | undefined, def: boolean): boolean => {
  if (v === undefined || v === "") return def;
  return /^(1|true|yes|evet|on)$/i.test(v.trim());
};

/** `SMTP_*` ortam değişkenlerini doğrular; yarım yapılandırma kabul edilmez. */
export function parseSmtpConfig(env: Record<string, string | undefined>): SmtpConfigResult {
  const host = (env.SMTP_HOST ?? "").trim();
  if (!host) return { ok: false, kind: "yapilandirilmadi", missing: ["SMTP_HOST"] };
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return { ok: false, kind: "gecersiz", error: `SMTP_HOST geçersiz: ${host}` };

  const portRaw = (env.SMTP_PORT ?? "").trim() || "587";
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, kind: "gecersiz", error: `SMTP_PORT geçersiz: ${portRaw}` };
  }

  const secure = bool(env.SMTP_SECURE, port === 465);
  const starttls = bool(env.SMTP_STARTTLS, !secure);
  if (secure && starttls) {
    return { ok: false, kind: "gecersiz", error: "SMTP_SECURE ve SMTP_STARTTLS birlikte açılamaz (çelişkili yapılandırma)." };
  }

  const user = (env.SMTP_USER ?? "").trim();
  const pass = env.SMTP_PASS ?? "";
  if (user && !pass) return { ok: false, kind: "gecersiz", error: "SMTP_USER verilmiş ama SMTP_PASS boş." };
  if (!user && pass) return { ok: false, kind: "gecersiz", error: "SMTP_PASS verilmiş ama SMTP_USER boş." };
  if (user && /[\r\n]/.test(user + pass)) return { ok: false, kind: "gecersiz", error: "SMTP kimlik bilgileri satır sonu içeriyor." };

  const from = (env.SMTP_FROM ?? "").trim();
  if (!from) return { ok: false, kind: "gecersiz", error: "SMTP_FROM (gönderen adres) gerekli." };
  if (!isValidEmail(from)) return { ok: false, kind: "gecersiz", error: `SMTP_FROM geçersiz e-posta: ${from}` };

  const tRaw = (env.SMTP_TIMEOUT_MS ?? "").trim() || "15000";
  const timeoutMs = Number(tRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
    return { ok: false, kind: "gecersiz", error: `SMTP_TIMEOUT_MS 1000–120000 olmalı: ${tRaw}` };
  }

  return { ok: true, config: { host, port, secure, starttls, user, pass, from, timeoutMs } };
}

/** Ortamdan yapılandırma; yoksa `null` (gönderim kapalı). */
export function smtpConfigFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const r = parseSmtpConfig(env);
  return r.ok ? r.config : null;
}

export function smtpReady(env: Record<string, string | undefined> = process.env): boolean {
  return parseSmtpConfig(env).ok;
}

// ───────────── protokol ─────────────

/** Test edilebilir taşıma: satır oku/yaz + (isteğe bağlı) TLS yükseltmesi. */
export interface SmtpTransport {
  readLine(): Promise<string>;
  writeLine(line: string): Promise<void>;
  upgradeTls?: () => Promise<void>;
  close(): void;
}

export type SmtpStage = "baglanti" | "selamlasma" | "ehlo" | "starttls" | "auth" | "mail" | "rcpt" | "data" | "bitis";

export type SmtpResult =
  | { ok: true; accepted: string[] }
  | { ok: false; stage: SmtpStage; code: number | null; error: string };

const codeOf = (line: string): number | null => {
  const m = /^(\d{3})/.exec(line.trim());
  return m ? Number(m[1]) : null;
};

interface Reply { code: number | null; text: string; lines: string[] }

async function readReply(t: SmtpTransport): Promise<Reply> {
  const lines: string[] = [];
  for (let i = 0; i < 100; i++) {
    const line = await t.readLine();
    lines.push(line);
    // Çok satırlı yanıt: "250-" devam, "250 " son satır.
    if (/^\d{3} /.test(line) || !/^\d{3}-/.test(line)) {
      return { code: codeOf(line), text: lines.join("\n"), lines };
    }
  }
  return { code: null, text: lines.join("\n"), lines };
}

const expectCode = (r: Reply, accepted: number[], stage: SmtpStage): SmtpResult | null =>
  r.code !== null && accepted.includes(r.code)
    ? null
    : { ok: false, stage, code: r.code, error: `Beklenmeyen SMTP yanıtı (${r.code ?? "?"}): ${r.text.slice(0, 200)}` };

export interface SmtpMail {
  to: string;
  subject: string;
  text: string;
}

/** Adres/başlık denetimi: enjeksiyon ve bozuk adres reddedilir. */
export function validateMail(mail: SmtpMail): string | null {
  if (!isValidEmail(mail.to)) return `Alıcı adresi geçersiz: ${String(mail.to ?? "").slice(0, 120)}`;
  if (!mail.subject || /[\r\n]/.test(mail.subject)) return "Konu boş olamaz ve satır sonu içeremez.";
  if (mail.subject.length > 200) return "Konu çok uzun (en çok 200).";
  if (typeof mail.text !== "string" || !mail.text.trim()) return "Gövde boş olamaz.";
  if (mail.text.length > 100_000) return "Gövde çok büyük (en çok 100 KB).";
  return null;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** DATA gövdesi: CRLF'e normalize et, satır başı noktayı kaçır, sonlandırıcıyı ekle. */
export function smtpData(body: string): string {
  const normalized = body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const stuffed = normalized.split("\n").map((l) => (l.startsWith(".") ? `.${l}` : l)).join("\r\n");
  return `${stuffed}\r\n.`;
}

/** Tek SMTP oturumu: tüm adımlar sıralı, hata aşaması görünür. */
export async function runSmtpSession(config: SmtpConfig, mail: SmtpMail, transport: SmtpTransport): Promise<SmtpResult> {
  const invalid = validateMail(mail);
  if (invalid) return { ok: false, stage: "mail", code: null, error: invalid };
  if (config.secure && config.starttls) {
    return { ok: false, stage: "starttls", code: null, error: "secure ve starttls birlikte olamaz." };
  }
  try {
    let r = await readReply(transport);
    const greet = expectCode(r, [220], "selamlasma");
    if (greet) return greet;

    const ehlo = async (): Promise<SmtpResult | null> => {
      await transport.writeLine("EHLO atikviewer.local");
      const reply = await readReply(transport);
      return expectCode(reply, [250], "ehlo");
    };
    let err = await ehlo();
    if (err) return err;

    if (config.starttls && !config.secure) {
      await transport.writeLine("STARTTLS");
      r = await readReply(transport);
      err = expectCode(r, [220], "starttls");
      if (err) return err;
      if (!transport.upgradeTls) {
        return { ok: false, stage: "starttls", code: r.code, error: "Taşıma TLS yükseltmesini desteklemiyor." };
      }
      await transport.upgradeTls();
      err = await ehlo();
      if (err) return err;
    }

    if (config.user) {
      await transport.writeLine("AUTH LOGIN");
      r = await readReply(transport);
      err = expectCode(r, [334], "auth");
      if (err) return err;
      await transport.writeLine(b64(config.user));
      r = await readReply(transport);
      err = expectCode(r, [334], "auth");
      if (err) return err;
      await transport.writeLine(b64(config.pass));
      r = await readReply(transport);
      err = expectCode(r, [235], "auth");
      if (err) return err;
    }

    await transport.writeLine(`MAIL FROM:<${config.from}>`);
    r = await readReply(transport);
    err = expectCode(r, [250], "mail");
    if (err) return err;

    await transport.writeLine(`RCPT TO:<${mail.to}>`);
    r = await readReply(transport);
    err = expectCode(r, [250, 251], "rcpt");
    if (err) return err;

    await transport.writeLine("DATA");
    r = await readReply(transport);
    err = expectCode(r, [354], "data");
    if (err) return err;

    const header = [
      `From: ${config.from}`,
      `To: ${mail.to}`,
      `Subject: ${mail.subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "Auto-Submitted: auto-generated",
    ].join("\r\n");
    await transport.writeLine(`${header}\r\n\r\n${smtpData(mail.text)}`);
    r = await readReply(transport);
    err = expectCode(r, [250], "data");
    if (err) return err;

    try {
      await transport.writeLine("QUIT");
      await readReply(transport);
    } catch {
      // QUIT yanıtı alınmasa da ileti kabul edilmiştir.
    }
    return { ok: true, accepted: [mail.to] };
  } catch (e) {
    return { ok: false, stage: "baglanti", code: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    try { transport.close(); } catch { /* yoksay */ }
  }
}

// ───────────── gerçek taşıma (net/tls) ─────────────

/** Gerçek soket taşıması. Yalnız çalışma anında kullanılır; testler sahte taşıma verir. */
export async function connectSmtpTransport(config: SmtpConfig): Promise<SmtpTransport> {
  let socket: net.Socket = config.secure
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });
  socket.setTimeout(config.timeoutMs);
  let buffer = "";
  const waiters: Array<{ resolve: (l: string) => void; reject: (e: Error) => void }> = [];

  const onData = (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let idx = buffer.indexOf("\r\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const w = waiters.shift();
      if (w) w.resolve(line);
      idx = buffer.indexOf("\r\n");
    }
  };
  const onError = (e: Error) => {
    while (waiters.length) waiters.shift()!.reject(e);
  };
  const onTimeout = () => onError(new Error(`SMTP zaman aşımı (${config.timeoutMs} ms)`));

  const attach = (s: net.Socket) => {
    s.on("data", onData);
    s.on("error", onError);
    s.on("timeout", onTimeout);
  };
  attach(socket);

  const connected = new Promise<void>((resolve, reject) => {
    socket.once(config.secure ? "secureConnect" : "connect", () => resolve());
    socket.once("error", (e) => reject(e));
  });
  try {
    await connected;
  } catch (e) {
    socket.destroy();
    throw e instanceof Error ? e : new Error(String(e));
  }

  return {
    readLine: () =>
      new Promise<string>((resolve, reject) => {
        const idx = buffer.indexOf("\r\n");
        if (idx >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          resolve(line);
          return;
        }
        waiters.push({ resolve, reject });
      }),
    writeLine: (line: string) =>
      new Promise<void>((resolve, reject) => {
        if (!socket.write(`${line}\r\n`, "utf8")) {
          socket.once("drain", () => resolve());
          socket.once("error", (e) => reject(e));
          return;
        }
        resolve();
      }),
    upgradeTls: async () => {
      const plain = socket;
      plain.removeAllListeners("data");
      plain.removeAllListeners("error");
      plain.removeAllListeners("timeout");
      const secureSocket = tls.connect({ socket: plain, servername: config.host });
      await new Promise<void>((resolve, reject) => {
        secureSocket.once("secureConnect", () => resolve());
        secureSocket.once("error", (e) => reject(e));
      });
      socket = secureSocket;
      socket.setTimeout(config.timeoutMs);
      attach(socket);
    },
    close: () => {
      try { socket.end(); } catch { /* yoksay */ }
      socket.destroy();
    },
  };
}

/** Yapılandırılmış SMTP ile ileti gönderir (gönderim kapalıysa hata döner). */
export async function sendMail(config: SmtpConfig, mail: SmtpMail): Promise<SmtpResult> {
  let transport: SmtpTransport;
  try {
    transport = await connectSmtpTransport(config);
  } catch (e) {
    return { ok: false, stage: "baglanti", code: null, error: e instanceof Error ? e.message : String(e) };
  }
  return runSmtpSession(config, mail, transport);
}
