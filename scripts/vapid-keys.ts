/**
 * VAPID anahtar çifti üretir (a-notify).
 *
 * Kullanım: `npm run vapid:keys`
 *
 * Çıktı `.env` dosyasına **kopyalanacak** üç satırdır. Özel anahtar sırdır:
 * depoya, panele veya sohbet kanalına yazılmamalıdır. Anahtar rotasyonunda
 * eski anahtarla kaydedilmiş abonelikler geçersiz olur (tarayıcılar yeni
 * abonelik üretir; panel cihazı yeniden abone eder).
 */
import { generateVapidKeys, isP256Point, fromB64url } from "../src/lib/webPush";

const keys = generateVapidKeys();

if (!isP256Point(fromB64url(keys.publicKey)) || fromB64url(keys.privateKey).length !== 32) {
  console.error("Anahtar üretimi doğrulanamadı — node:crypto P-256 desteğini kontrol edin.");
  process.exit(1);
}

console.log("# .env dosyasına ekleyin (özel anahtarı paylaşmayın):");
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log(`VAPID_SUBJECT=mailto:${process.env.VAPID_CONTACT_EMAIL ?? "radyoloji@kurum.example"}`);
console.log("");
console.log("# VAPID_SUBJECT: push servisinin (FCM/Mozilla/Apple) sorunlu gönderimi");
console.log("# bildireceği iletişim adresi. https: adresi de kabul edilir. localhost kullanılmaz.");
