"""Deneysel NIfTI başlık ve ızgara ön kontrolü; ölçüm veya çıkarıma bağlı değildir.

Bu kontrol yalnız verilen başlıkların birbiriyle teknik tutarlılığını denetler.
Başlıkların kaynak veriyi doğru temsil ettiği, hasta/anatomi kimliği veya model
çıktısının doğruluğu bu fonksiyonla kanıtlanamaz.
"""
from knee_spatial_check import require_same_ras_grid


def _geometry(image, tolerance_mm):
    shape = tuple(image.shape)
    if len(shape) != 3:
        raise ValueError("NIfTI görüntüsü üç boyutlu olmalı")
    units, _ = image.header.get_xyzt_units()
    if units != "mm":
        raise ValueError("NIfTI uzamsal birimi açıkça mm olmalı")
    qform, qcode = image.get_qform(coded=True)
    sform, scode = image.get_sform(coded=True)
    if not qcode and not scode:
        raise ValueError("NIfTI qform veya sform kodu gerekli")
    if any(code not in (0, 1, 2, 3, 4, 5) for code in (qcode, scode)):
        raise ValueError("Bilinmeyen NIfTI koordinat kodu")
    if qcode and scode and qcode != scode:
        raise ValueError("NIfTI qform ve sform koordinat kodları uyuşmuyor")
    if qcode and scode:
        # Aynı başlıkta birbiriyle çelişen dönüşümleri sessizce seçme.
        require_same_ras_grid(shape, qform, shape, sform, tolerance_mm=tolerance_mm)
    selected = sform if scode else qform
    # Tek formlu başlıkta da matris ve şekil geçerliliğini denetle.
    require_same_ras_grid(shape, selected, shape, selected, tolerance_mm=tolerance_mm)
    return shape, selected, int(scode if scode else qcode)


def require_compatible_nifti(reference, output, *, tolerance_mm=0.01):
    """3B, mm cinsinden, kodlu ve kendi içinde tutarlı iki NIfTI ızgarası iste.

    Örnekleme veya anatomik/kaynak kimlik doğrulaması yapmaz. Varsayılan
    tolerans teknik bir ön denetimdir; klinik kabul toleransı değildir.
    """
    ref_shape, ref_affine, ref_code = _geometry(reference, tolerance_mm)
    out_shape, out_affine, out_code = _geometry(output, tolerance_mm)
    if ref_code != out_code:
        raise ValueError("NIfTI referans ve çıktı koordinat kodları uyuşmuyor")
    require_same_ras_grid(ref_shape, ref_affine, out_shape, out_affine, tolerance_mm=tolerance_mm)
