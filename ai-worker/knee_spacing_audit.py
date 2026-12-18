"""Deneysel kesit aralığı karşılaştırması; çıkarıma bağlı değildir.

Geometrik ön eleme ve aralık tutarlılığı klinik doğrulama, kaynak özgünlüğü
veya modelin yönelim beklentilerinin karşılandığı anlamına gelmez.
"""
from math import hypot, isfinite

from knee_affine import dicom_zyx_to_ras_affine

# Dört ondalıklı başlık yuvarlaması için yarım son basamak ve kayan nokta payı.
# Bu teknik eşiktir; klinik kabul toleransı değildir.
WIRE_ROUNDING_TOLERANCE_MM = 0.000050001


def compare_slice_spacing(positions, orientations, pixel_spacings, wire_spacing):
    """Denetlenmiş deneysel afinin z-ekseni normunu gönderilen z ile karşılaştır.

    Üç pozitif sonlu gönderilen aralık gereklidir. Eşleşme yalnız sayısal
    karşılaştırmadır: kimlik, piksel, yön, düzlem içi aralık veya model denetimi
    değildir. Düzensiz/eksik geometri ValueError ile reddedilir.
    """
    try:
        values = tuple(wire_spacing)
        if any(isinstance(v, (bool, str, bytes)) for v in values):
            raise ValueError("Aralıklar sayısal olmalı")
        wire = tuple(float(v) for v in values)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Gönderilen aralık üç pozitif sonlu sayı olmalı") from exc
    if len(wire) != 3 or any(not isfinite(v) or v <= 0 for v in wire):
        raise ValueError("Gönderilen aralık üç pozitif sonlu sayı olmalı")
    affine = dicom_zyx_to_ras_affine(positions, orientations, pixel_spacings)
    source_z = hypot(*(affine[i][0] for i in range(3)))
    if not isfinite(source_z) or source_z <= 0:
        raise ValueError("Afin kesit aralığı geçersiz")
    delta = abs(source_z - wire[0])
    return {
        "source_z_mm": source_z,
        "wire_z_mm": wire[0],
        "difference_mm": delta,
        "within_wire_rounding": delta <= WIRE_ROUNDING_TOLERANCE_MM,
    }
