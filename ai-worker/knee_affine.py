"""Deneysel DICOM LPS → NIfTI RAS afini; henüz üretim çıkarımına bağlı değil.

Sözleşme: ndarray eksenleri (kesit, satır, sütun) = (z, y, x). Her kesit
kendi IOP ve IPP değerini sağlamalı; bu yordam tek bir düzgün paralel ızgara
varsayar ve doğrulayamadığı geometriyi reddeder. Bu fiziksel dönüşüm modelin
beklediği yönü, veri haklarını veya klinik uygunluğunu doğrulamaz.
"""

from math import hypot, isfinite


def _vector(value, size, label):
    try:
        result = tuple(float(x) for x in value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{label} eksik veya sayısal değil") from exc
    if len(result) != size or not all(isfinite(x) for x in result):
        raise ValueError(f"{label} {size} sonlu değer içermeli")
    return result


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _norm(a):
    return hypot(*a)


def dicom_zyx_to_ras_affine(positions, orientations, pixel_spacings):
    """Kesit başına IPP/IOP ve (satır, sütun) piksel aralığı → (z,y,x,1) RAS afini.

    İki veya daha fazla kesit; düzenli, paralel ve dik ızgara gereklidir.
    Sıralama değiştirilmez; azalan kesit düzeninde üçüncü uzaysal vektör ters
    yönlü olabilir. Toleranslar (IOP 1e-4, konum 0.01 mm + adımın %0.1'i)
    teknik ön elemedir; klinik kabul toleransı değildir.
    """
    try:
        pos, ori, spacings = list(positions), list(orientations), list(pixel_spacings)
    except TypeError as exc:
        raise ValueError("Kesit konumları ve yönelimleri gerekli") from exc
    if len(pos) < 2 or len(ori) != len(pos) or len(spacings) != len(pos):
        raise ValueError("Her kesit için IPP, IOP ve PixelSpacing ve en az iki kesit gerekli")
    pos = [_vector(p, 3, "IPP") for p in pos]
    ori = [_vector(o, 6, "IOP") for o in ori]
    spacings = [_vector(p, 2, "PixelSpacing") for p in spacings]
    row_mm, col_mm = spacings[0]
    if any(a <= 0 or b <= 0 for a, b in spacings):
        raise ValueError("PixelSpacing pozitif olmalı")
    if any(abs(a - row_mm) > 1e-4 or abs(b - col_mm) > 1e-4 for a, b in spacings[1:]):
        raise ValueError("Kesitler arası PixelSpacing değişiyor")
    first = ori[0]
    if any(max(abs(a - b) for a, b in zip(o, first)) > 1e-4 for o in ori[1:]):
        raise ValueError("Kesitler arası IOP değişiyor")
    # IOP ilk üç: artan sütun, ikinci üç: artan satır doğrultusu (DICOM LPS).
    col, row = first[:3], first[3:]
    if abs(_norm(col) - 1) > 1e-4 or abs(_norm(row) - 1) > 1e-4 or abs(_dot(col, row)) > 1e-4:
        raise ValueError("IOP birim ve dik yön vektörleri içermeli")
    normal = (col[1]*row[2] - col[2]*row[1], col[2]*row[0] - col[0]*row[2], col[0]*row[1] - col[1]*row[0])
    initial_delta = tuple(pos[1][i] - pos[0][i] for i in range(3))
    if not all(isfinite(v) for v in initial_delta):
        raise ValueError("Kesitler arası fark sonlu olmalı")
    signed_step = _dot(initial_delta, normal)
    if not isfinite(signed_step) or abs(signed_step) < 1e-3:
        raise ValueError("Kesit aralığı sıfır, sonlu değil veya belirsiz")
    step = tuple(signed_step * n for n in normal)
    tolerance = 0.01 + abs(signed_step) * 0.001
    if not all(isfinite(v) for v in step) or not isfinite(tolerance):
        raise ValueError("Kesit adımı sonlu olmalı")
    for index, point in enumerate(pos):
        expected = tuple(pos[0][i] + index * step[i] for i in range(3))
        delta = tuple(point[i] - expected[i] for i in range(3))
        distance = _norm(delta)
        if not all(isfinite(v) for v in expected + delta) or not isfinite(distance) or distance > tolerance:
            raise ValueError("IPP sırası düzensiz, eğik kaymalı veya yinelenmiş")
    # z adımı, y satır, x sütun. DICOM LPS → NIfTI RAS: X,Y işaret değişimi.
    affine = tuple(
        tuple(sign * v for v in (step[i], row[i] * row_mm, col[i] * col_mm, pos[0][i]))
        for i, sign in enumerate((-1, -1, 1))
    ) + ((0.0, 0.0, 0.0, 1.0),)
    if not all(isfinite(v) for row in affine for v in row):
        raise ValueError("Hesaplanan afin sonlu olmalı")
    return affine
