/**
 * Yardım panelini **görüntüleyici dışındaki** sayfalara taşıyan ortak katman.
 *
 * Neden: panel `Workstation` içine monteydi; `/yonetim`, `/tercihler`, `/yardim`
 * gibi sayfalarda "?" düğmesi yoktu ve oralara konan `data-help-id` çapaları
 * hiçbir panel tarafından görülemiyordu (a4'te bilinçli sınır olarak yazıldı).
 * Bu modül iki şeyi tek kaynakta toplar:
 *
 *  1. **Sekme/alan adları**: yönetim paneli sekmeleri (`ADMIN_TABS`) hem
 *     `AdminPanel` hem yardım kayıtları hem testler tarafından okunur; iki yerde
 *     yazılsa birinin değişip diğerinin eskimesi sessiz bir yanlışlık olurdu.
 *  2. **Sayfa bağlamı → panel seçimi**: hangi sayfada hangi kayıt "şu an
 *     seçili" sayılır. Sayfa içi öğe seçimi (sekme, bölüm) varsa o; yoksa
 *     sayfanın kendi kaydı. Uydurma bağ yoktur: bilinmeyen yol `null` döner.
 *
 * Kısıt: bu modül **saf** kalır (DOM, fetch, React yok) — statik demoda da
 * çalışır ve `tests/help-dock.test.ts` doğrudan çağırır.
 */
import type { HelpSelection } from "./helpCenter";

/** Yönetim paneli sekmeleri — arayüzdeki sırayla tek kaynak. */
export interface AdminTabRow {
  /** Sekme kimliği (`AdminPanel` içindeki `Tab` birleşimiyle aynı). */
  id: string;
  /** Arayüzde görünen etiket (düğme metni). */
  label: string;
  /** Bu sekmenin yardım kaydı (aşağıdaki `adminTabEntryId`). */
  entry: string;
  /** Sekmenin ne yaptığı (yardım kaydının özeti). */
  what: string;
  /** Ne zaman bakılır (yardım kaydının "ne zaman" satırı). */
  when: string;
}

/**
 * Yönetim sekmeleri. Sıra ekrandaki sıradır; `AdminPanel` bu listeyi
 * `tabs` değişkeni yerine buradan okur.
 */
export const ADMIN_TABS: readonly AdminTabRow[] = [
  {
    id: "profile",
    label: "Profil & MFA",
    entry: "yonetim-profil",
    what:
      "Ad, ünvan, sicil imzası ve iki adımlı doğrulama burada yönetilir. TOTP sırrı bir kez gösterilir; yedek kodlar kaydedilmezse hesap kilitlenebilir.",
    when: "Rapor imzası ya da MFA gerektiğinde.",
  },
  {
    id: "sessions",
    label: "Oturumlar",
    entry: "yonetim-oturumlar",
    what:
      "Açık oturumları cihaz/IP ile listeler; şüpheli oturum iptal edilir. İptal anında etkilidir, geçmiş kaydı denetimde kalır.",
    when: "Tanımadığınız bir oturum gördüğünüzde.",
  },
  {
    id: "users",
    label: "Kullanıcılar",
    entry: "yonetim-kullanicilar",
    what:
      "Kullanıcı oluşturma, rol atama, pasifleştirme ve LDAP bağlı hesapları gösterir. Rol yükseltmesi denetime yazılır; son yönetici düşürülemez.",
    when: "Yeni personel ya da rol değişikliği gerektiğinde.",
  },
  {
    id: "audit",
    label: "Denetim kaydı",
    entry: "yonetim-denetim",
    what:
      "Hash zincirli denetim kaydını süzer; SIEM iletimi ve arşiv durumu aynı sekmede görünür. Kayıt silinemez — yalnız dışa aktarılır.",
    when: "Bir işlemin kim tarafından yapıldığını kanıtlamak gerektiğinde.",
  },
  {
    id: "ai",
    label: "AI performans",
    entry: "yonetim-ai",
    what:
      "Model sürümlerini, eşik ayarını ve geri alma (rollback) durumunu gösterir. Ölçümler doğruluk garantisi değildir; eşik değişimi TASLAK etiketini kaldırmaz.",
    when: "Model sürümü ya da eşiği değiştirirken.",
  },
  {
    id: "stats",
    label: "İş akışı",
    entry: "yonetim-is-akisi",
    what:
      "RADPEER örnekleme oranı, kalite toplantısı ve ekip etiketleri burada ayarlanır. Oran hesabı örneklem üzerinden yapılır; bireysel performans skoru üretmez.",
    when: "Kalite toplantısı hazırlarken.",
  },
  {
    id: "security",
    label: "Güvenlik & saklama",
    entry: "yonetim-guvenlik",
    what:
      "Anahtar kaynağı (KMS/yerel), saklama süreleri ve anomali listesi görünür. Sır değerleri hiçbir zaman gösterilmez; yalnız «tanımlı / tanımsız».",
    when: "Saklama süresi ya da anahtar kaynağı değişirken.",
  },
  {
    id: "backup",
    label: "Yedekleme & DR",
    entry: "yonetim-yedek",
    what:
      "Yedek manifestini doğrular, geri yükleme tatbikatı çalıştırır ve hazırlık durumunu gösterir. Prova bellek içidir: gerçek depoya yazmaz, dosya silmez.",
    when: "Yedek aldıktan sonra gerçekten geri yüklenebildiğini kanıtlamak için.",
  },
  {
    id: "sharing",
    label: "Paylaşım",
    entry: "yonetim-paylasim",
    what:
      "Dış paylaşım bağlantılarını (süreli, tek kullanımlık) listeler ve iptal eder. Bağlantı hasta verisi içerir; süresi dolunca açılmaz.",
    when: "Bir çalışmayı dışarıya geçici olarak açarken.",
  },
  {
    id: "health",
    label: "Sistem sağlığı",
    entry: "yonetim-saglik",
    what:
      "12 kuralı ortam yapılandırmasına bakar ve /api/metrics metnini tabloya çevirir. PACS/HBYS gerçek bağlantısı, model doğruluğu ve disk doluluğu denetlenmez.",
    when: "Kurulum sonrası ya da bir kesinti şüphesinde.",
  },
  {
    id: "integration",
    label: "Entegrasyon",
    entry: "yonetim-entegrasyon",
    what:
      "PACS/HBYS uçlarını, sonuç çekimi zamanlamasını ve giden kuyruğu (outbox) gösterir. «Bağlantıyı test et» gerçek bir çağrı yapar; başarısızlık sessizce yutulmaz.",
    when: "PACS'e gönderim ya da çalışma listesi eşitlemesi sorununda.",
  },
  {
    id: "providers",
    label: "Sağlayıcılar",
    entry: "yonetim-saglayicilar",
    what:
      "İstem sağlayıcılarını (ortam değişkeni tabanlı) ve durumlarını gösterir. Anahtar değerleri arayüzde görünmez.",
    when: "Yeni bir PACS/HBYS sağlayıcısı eklerken.",
  },
  {
    id: "compliance",
    label: "Uyum",
    entry: "yonetim-uyum",
    what:
      "Uyum dosyası durumunu, etiketleri ve eksik kanıtları listeler. Bu bir sertifika değildir; kurumun kendi denetimine girdi sağlar.",
    when: "Denetim öncesi hazırlıkta.",
  },
  {
    id: "policy",
    label: "Kurum politikası",
    entry: "yonetim-politika",
    what:
      "Kurum varsayılanlarını (kısayol, görünüm, endikasyon, ICD) tanımlar. Kilitlenen alan kullanıcıda gerekçesiyle devre dışı görünür.",
    when: "Tüm kullanıcılar için ortak varsayılan gerektiğinde.",
  },
  {
    id: "indications",
    label: "Şablon endikasyonları",
    entry: "yonetim-endikasyon",
    what:
      "Rapor şablonlarında önerilen endikasyon metinlerini düzenler. Öneri metindir; hekimin yerine karar vermez.",
    when: "Rapor şablonlarını kuruma uyarlarken.",
  },
  {
    id: "packages",
    label: "Şablon paketleri",
    entry: "yonetim-paketler",
    what:
      "Lisanslı RSNA RadReport / ACR şablon paketlerini ya da kurumun kendi şablon setini JSON olarak içe aktarır. Paket içeriği yazılımla gelmez; lisanslı kaynakta beyan seçilmeden yükleme yapılmaz. Beyan kaydedilir, sözleşme doğrulanmaz.",
    when: "Kurum lisanslı şablon paketini kütüphaneye eklerken.",
  },
  {
    id: "icd",
    label: "Kodlama (ICD-10)",
    entry: "yonetim-icd",
    what:
      "Rapor bulgularına önerilen ICD-10 kodlarını eşler. Eşleme öneridir; kodun doğruluğu hekimin sorumluluğundadır.",
    when: "Kodlama tutarlılığı gerektiğinde.",
  },
  {
    id: "dictate",
    label: "Dikte sözlüğü",
    entry: "yonetim-dikte",
    what:
      "Kurumun dikte düzeltme çiftlerini (\"yanlış → doğru\") satır satır yönetir, CSV/TSV/JSON dosyasından içe aktarır ve CSV olarak dışa aktarır. Sözlük konuşmayı tanımaz; tanınmış metindeki yazımı düzeltir.",
    when: "Hekimler aynı kısaltmayı elle düzeltmeyi bırakmalı dendiğinde; sözlük yedeklenirken/taşınırken.",
  },
];

/** Sekme kimliği → yardım kaydı kimliği; bilinmeyen sekme `null` (uydurma yok). */
export function adminTabEntryId(tabId: string | null | undefined): string | null {
  const id = (tabId ?? "").trim();
  if (!id) return null;
  return ADMIN_TABS.find((t) => t.id === id)?.entry ?? null;
}

/** Sekme kimliği → panelde görünen etiket. */
export function adminTabLabel(tabId: string | null | undefined): string {
  const id = (tabId ?? "").trim();
  return ADMIN_TABS.find((t) => t.id === id)?.label ?? id;
}

/**
 * Sayfa yolu (`/yonetim` gibi, alt yol öneki **olmadan**) → o sayfanın kendi
 * yardım kaydı. Panel bu kaydı "şu an seçili" bloğunda gösterir.
 *
 * `null` dönen yollar için panel seçim göstermez; kayıt uydurulmaz.
 */
export const PAGE_HELP_ENTRY: Readonly<Record<string, string>> = {
  "/yonetim": "yonetim-panosu",
  "/tercihler": "tercihler-sayfasi",
  "/yardim": "yardim-sayfasi",
  "/resimlianlatim": "resimli-anlatim",
  /* Panelsiz sayfalar (a5 kalanı): giriş, süreli paylaşım, ikinci ekran. */
  "/giris": "giris-sayfasi",
  "/paylas": "paylas-sayfasi",
  "/ayna": "ayna-sayfasi",
};

/**
 * Paylaşım ve benzeri **değişken yollu** sayfaları kayda indirger
 * (`/paylas/<token>` → `/paylas`). Yalnız birinci bölüm eşlenir; bilinmeyen
 * yol olduğu gibi kalır (uydurma eşleşme yok).
 */
export function routeFamily(page: string): string {
  if (page.startsWith("/paylas/") || page === "/paylas") return "/paylas";
  return page;
}

/** Sondaki eğik çizgileri atar (`/yonetim/` → `/yonetim`). */
export function normalizePath(pathname: string | null | undefined): string {
  const raw = (pathname ?? "").trim();
  if (!raw) return "/";
  const withoutQuery = raw.split(/[?#]/)[0];
  const trimmed = withoutQuery.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Alt yol (GitHub Pages `/ArenaViewer/...`) öneki ayıklanır: sayfa haritası
 * **kök göreli** yollar kullanır, böylece hem `/` hem `/ArenaViewer/` altında
 * aynı kayıt eşleşir.
 */
export function pagePath(pathname: string | null | undefined, basePath = ""): string {
  const p = normalizePath(pathname);
  const base = normalizePath(basePath);
  if (base !== "/" && p.startsWith(`${base}/`)) return normalizePath(p.slice(base.length));
  return p;
}

/** Sayfa yolu → yardım kaydı kimliği (`basePath` verilirse alt yol korunur). */
export function pageHelpEntry(
  pathname: string | null | undefined,
  basePath = "",
): string | null {
  const p = routeFamily(pagePath(pathname, basePath));
  return PAGE_HELP_ENTRY[p] ?? null;
}

/**
 * Görüntüleyici dışındaki bir sayfada panellerin "şu an seçili" bloğuna ne
 * yazılacağını üretir.
 *
 * Sıra: sayfa içi **öğe** seçimi (ör. yönetim sekmesi) → sayfanın kendi kaydı.
 * Hiçbiri yoksa `kind: "yok"` (panel "seçim yok" der) — boş bir bağ kurulmaz.
 */
export function dockSelection(
  pathname: string | null | undefined,
  opts: { basePath?: string; tabId?: string | null } = {},
): HelpSelection {
  const { basePath = "", tabId = null } = opts;
  const p = pagePath(pathname, basePath);
  if (p === "/yonetim" && tabId) {
    const entryId = adminTabEntryId(tabId);
    if (entryId) return { kind: "panel-sekmesi", label: adminTabLabel(tabId), entryId };
  }
  const pageEntry = pageHelpEntry(pathname, basePath);
  if (pageEntry) {
    // Değişken yollu ailelerde (`/paylas/<token>`) etiket aile adından gelir.
    return { kind: "panel-sekmesi", label: pageTitle(routeFamily(p)), entryId: pageEntry };
  }
  return { kind: "yok", label: "", entryId: null };
}

/** Sayfa başlığı (panelde seçim etiketi olarak görünür). */
export function pageTitle(pathname: string): string {
  switch (pathname) {
    case "/yonetim": return "Yönetim panosu";
    case "/tercihler": return "Kullanıcı tercihleri";
    case "/yardim": return "Yardım / S.S.S.";
    case "/resimlianlatim": return "Resimli anlatım";
    case "/giris": return "Giriş / kurulum";
    case "/paylas": return "Süreli paylaşım";
    case "/ayna": return "İkinci ekran";
    default: return "";
  }
}

/**
 * Panelin bu sayfada **kendi ipucu** var mı: görüntüleyicideki gibi araç ipucu
 * (`hint`) yoktur; dock'ta boş bırakılır. Yine de tek yerde yazılı tutulur ki
 * panel davranışı sayfaya göre değişmesin.
 */
export const DOCK_HINT = "";

/**
 * Dock panelinin açılma düğmesinin kimliği; görüntüleyicideki `?` düğmesinden
 * (**help-toggle**) ayrıdır: `tests/guide-story` görüntüleyici düğmesini arar,
 * sayfa düğmesi burada sabittir.
 */
export const DOCK_TOGGLE_TESTID = "help-dock-toggle";
