/**
 * c-sr-tid1500 — DICOM SR **içerik ağacı** doğrulayıcısı.
 *
 * ## Neden bu modül var
 *
 * `tests/sr1500.test.ts` belgeyi `dicom-parser` ile açıyor ama içerik ağacını
 * **ayrıştırmıyor**: kodların/izleme kimliklerinin baytlarda geçip geçmediğine
 * düz metin olarak bakıyordu. Bu yüzden gerçek bir yapı kusuru yıllarca
 * görünmedi:
 *
 * > `measurementGroupItem` tüm içerik öğelerini `item(...)` ile **tek bir
 * > item'a düzleştiriyordu** — bir ölçüm grubunda 5 adet `(0040,A010)` ve 5
 * > adet `(0040,A040)` **yinelenen** attribute olarak yazılıyordu.
 *
 * DICOM PS3.3 C.17.3.2: `ContentSequence (0040,A730)` **item'lardan** oluşur;
 * her item bir içerik öğesidir, **ConceptName (0040,A043) ilk attribute**'tur ve
 * aynı item'da yinelenen attribute olamaz.
 *
 * Bu modül belgeyi yapısal olarak yürür: item'lar, her item'ın ilk attribute'u,
 * yinelenen etiket var mı. **Saf ve DICOM bağımsız** (kendi minimal okuyucu);
 * sorun varsa **konumuyla** raporlar.
 *
 * Dürüst sınır: bu bir **tam DICOM doğrulayıcı değildir** (IOP/Module
 * zorunlulukları, VR uzunluk kuralları, karakter setleri denetlenmez). Yalnız
 * SR içerik ağacının **yapısal** kurallarını sınar. IHE/Connectathon yerine
 * geçmez.
 */

export interface TreeElement {
  /** Etiket, `gggg,eeee` (küçük harf). */
  tag: string;
  vr: string;
  /** Değer uzunluğu; tanımsız uzunlukta `null`. */
  length: number | null;
  /** Item başlangıcı (`FFFE,E000`). */
  isItem: boolean;
  /** Item sınırı (`FFFE,E00D`) ya da sekanstan çıkış (`FFFE,E0DD`). */
  isDelimiter: boolean;
  /** İç içe derinlik (0 = kök). */
  depth: number;
  /** Dosya içi bayt ofseti (hata mesajı için). */
  offset: number;
  /** Bir item'ın ilk attribute'u mu (ConceptName kuralı için). */
  firstInItem: boolean;
}

export interface TreeIssue {
  offset: number;
  depth: number;
  kind: "concept-name-not-first" | "duplicate-attribute" | "item-empty" | "truncated";
  detail: string;
}

export interface TreeReport {
  elements: TreeElement[];
  issues: TreeIssue[];
  /** Kapsayıcı öğelerin sayısı (ValueType CONTAINER). */
  containers: number;
  /** İçerik öğesi sayısı (item'lar). */
  items: number;
}

const ITEM = 0xfffee000;
const ITEM_DELIM = 0xfffee00d;
const SEQ_DELIM = 0xfffee0dd;
/**
 * Uzun (12 bayt başlıklı) VR'ler. **`dicomWrite.ts` ile birebir aynı** olmalı:
 * yazıcı yalnız bu listeyi uzun yazıyor. Daha önce burada `UC/OD/OL/OV/SV/UV`
 * fazladan vardı; okuyucu `UT` gibi kısa-yazılan bir VR'yi uzun sanıp yanlış
 * ofsete atlıyor ve belgenin geri kalanını **hiç görmüyordu** (sessizce
 * «0 sorun» diyordu). Bu, doğrulayıcının kendi kusuruydu.
 */
const LONG_VR = new Set(["OB", "OW", "OF", "SQ", "UT", "UN"]);

const tagStr = (off: number, b: Uint8Array) => {
  const g = b[off] | (b[off + 1] << 8);
  const e = b[off + 2] | (b[off + 3] << 8);
  return `${g.toString(16).padStart(4, "0")},${e.toString(16).padStart(4, "0")}`;
};

/**
 * SR içerik ağacını yürür ve **yalnız içerik öğelerinde** (ConceptName taşıyan
 * item'larda) yapısal kuralları denetler.
 */
export function walkSrTree(bytes: Uint8Array, opts: { checkConceptName?: boolean } = {}): TreeReport {
  const checkCN = opts.checkConceptName !== false;
  const b = bytes;
  const elements: TreeElement[] = [];
  const issues: TreeIssue[] = [];

  // Part 10 başlığını atla: 128 önsöz + "DICM" + meta group length
  let start = 0;
  if (b.length > 144 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d) {
    // Gerçek yerleşim (ölçüldü): (0002,0000) etiket+VR+uzunluk = 132..139, değer
    // 140..143, yani **öğenin kendisi 144'e kadar**. Group Length değeri meta
    // grubunun *kalan* boyutudur (kendi 4 baytlık değeri dahil, ama öğe başlığı
    // değil): veri kümesi = 144 + grupUzunluğu.
    // DÜZELTİLEN KUSUR: önce 144..147'den okunuyordu (orası (0002,0001)
    // bayrağının içi) → yürüyücü meta grubunu ikinci kez yürüyordu.
    const groupLen = b[140] | (b[141] << 8) | (b[142] << 16) | (b[143] << 24);
    start = 144 + groupLen;
  }

  /** Bir kapsamı (dosya/disekans) yürür. `end` null ise tanımsız uzunluk. */
  /**
   * `enterItem` = true ise bu kapsam bir item'ın **içeriği**dir: kapanışta
   * «hiç attribute yok» denetimi yapılır. Dosya kökü için false.
   */
  const walk = (from: number, end: number | null, depth: number, enterItem = false): number => {
    let off = from;
    /** Bu kapsamdaki item'ın gördüğü etiketler — yalnız `enterItem` ise. */
    const seen = new Map<string, number>();
    let itemStart = enterItem ? from - 8 : -1;
    let anyAttr = false;

    const finishItem = () => {
      if (itemStart >= 0 && !anyAttr) {
        issues.push({ offset: itemStart, depth: depth - 1, kind: "item-empty", detail: "item içinde hiç attribute yok" });
      }
    };

    while (end === null || off + 8 <= end) {
      // Kapsam sonu (end) normal bitiştir; yalnız **dosya dışına** çıkıldığında
      // kesilmiş belge bildirilir.
      if (end === null && off + 8 > b.length) {
        issues.push({ offset: off, depth, kind: "truncated", detail: "dosya beklenenden erken bitti" });
        return off;
      }
      if (off + 8 > b.length) return off;

      if (b[off] === 0xfe && b[off + 1] === 0xff) {
        const g = b[off + 2] | (b[off + 3] << 8);
        if (g === 0xe000) {
          // Yavru item: kendi kapsamında yürünür; bu kapsamın defteri etkilenmez.
          const len = b[off + 4] | (b[off + 5] << 8) | (b[off + 6] << 16) | (b[off + 7] << 24);
          elements.push({ tag: "fffe,e000", vr: "NA", length: len === 0xffffffff ? null : len, isItem: true, isDelimiter: false, depth, offset: off, firstInItem: false });
          anyAttr = true; // bir item gördük → bu kapsam «boş» değildir
          off = len === 0xffffffff ? walk(off + 8, null, depth + 1, true) : walk(off + 8, off + 8 + len, depth + 1, true);
          continue;
        }
        if (g === 0xe00d || g === 0xe0dd) {
          elements.push({ tag: g === 0xe00d ? "fffe,e00d" : "fffe,e0dd", vr: "NA", length: 0, isItem: false, isDelimiter: true, depth, offset: off, firstInItem: false });
          finishItem();
          return off + 8;
        }
      }

      const tag = tagStr(off, b);
      const vr = String.fromCharCode(b[off + 4], b[off + 5]);
      let len: number, hdr: number;
      if (LONG_VR.has(vr)) {
        len = (b[off + 8] | (b[off + 9] << 8) | (b[off + 10] << 16) | (b[off + 11] << 24)) >>> 0;
        hdr = 12;
      } else {
        len = b[off + 6] | (b[off + 7] << 8);
        hdr = 8;
      }
      elements.push({ tag, vr, length: len === 0xffffffff ? null : len, isItem: false, isDelimiter: false, depth, offset: off, firstInItem: !anyAttr });
      anyAttr = true;

      if (seen.has(tag)) {
        issues.push({ offset: off, depth, kind: "duplicate-attribute", detail: `aynı item içinde (${tag}) yineleniyor (ilk: ofset ${seen.get(tag)})` });
      } else seen.set(tag, off);

      if (vr === "SQ") {
        // SQ bir attribute'tur; içeriği kendi kapsamında yürünür (item değil).
        off = len === 0xffffffff ? walk(off + hdr, null, depth + 1) : walk(off + hdr, off + hdr + len, depth + 1);
        continue;
      }
      if (len === 0xffffffff) {
        issues.push({ offset: off, depth, kind: "truncated", detail: `SQ olmayan öğede tanımsız uzunluk: ${tag}` });
        return off + hdr;
      }
      off += hdr + len;
    }

    finishItem();
    return off; // `end` dolduysa `off === end`; güvenli dönüş her iki durumda doğru.
  };

  // Kök kapsam **dosya sonuna** kadar: tanımsız uzunluk (`null`) yalnız dış
  // sekansta anlamlıdır; dosya düzeyinde kapsam `b.length`'tir.
  walk(start, b.length, 0);

  // ConceptName ilk mi: her içerik öğesinin (ConceptName taşıyan item'ın) ilk
  // attribute'u (0040,a043) olmalı.
  if (checkCN) {
    // Yalnız **içerik öğeleri** denetlenir: içinde (0040,A043) ConceptName
    // bulunan item'lar. Kod öğeleri (0008,0100/0102/0104) da bir item'dır ama
    // içerik öğesi değildir — onlarda ConceptName aranmaz.
    for (let i = 0; i < elements.length; i++) {
      const e = elements[i];
      if (e.tag !== "0040,a043") continue;
      // Bu ConceptName'in bulunduğu item'ı geriye doğru bul.
      let j = i - 1;
      while (j >= 0 && !elements[j].isItem) j--;
      if (j < 0) continue;
      const itemEl = elements[j];
      const first = elements[j + 1];
      if (first && first.tag !== "0040,a043" && first.depth === itemEl.depth + 1) {
        issues.push({
          offset: itemEl.offset, depth: itemEl.depth,
          kind: "concept-name-not-first",
          detail: `item'ın ilk attribute'u (${first.tag}) — DICOM SR'de ConceptName (0040,a043) ilk olmalı`,
        });
      }
    }
  }

  // ValueType CONTAINER sayısı: her item'da (0040,a040) değeri CONTAINER olanlar.
  let containers = 0;
  for (const e of elements) {
    if (e.tag !== "0040,a040" || e.length !== 10 || e.length === null) continue;
    const v = String.fromCharCode(...b.slice(e.offset + 8, e.offset + 18));
    if (v === "CONTAINER ") containers++;
  }
  const items = elements.filter((e) => e.isItem).length;

  return { elements, issues, containers, items };
}

/** Kısa, insan-okur rapor satırları (test ve panel için). */
export function treeIssueLines(report: TreeReport): string[] {
  if (report.issues.length === 0) return ["SR içerik ağacı: yapısal sorun yok."];
  return [
    `SR içerik ağacı: ${report.issues.length} yapısal sorun.`,
    ...report.issues.slice(0, 20).map((x) => `  ofset ${x.offset} (derinlik ${x.depth}) — ${x.kind}: ${x.detail}`),
  ];
}
