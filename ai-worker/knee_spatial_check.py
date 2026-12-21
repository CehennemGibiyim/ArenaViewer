"""NIfTI RAS-mm ızgara karşılaştırması.

Deneysel geometri denetimleri ve worker'ın yapay girdi/çıktı ızgara kontrolü
bu yordamı kullanır; hasta geometrisi çıkarım hattına aktarılmış değildir.

Sadece köşe merkezleri ve afin matrisleri karşılaştırılır. Girdi ile maske aynı
anatomiye ait mi, başlıklar gerçek dünyayı doğru temsil ediyor mu veya modelin
beklediği yön kullanıldı mı sorularını bu test yanıtlamaz.
"""
from itertools import product
from math import isfinite
import numpy as np


def _shape(value):
    try:
        dims = tuple(value)
    except TypeError as exc:
        raise ValueError("Üç pozitif tamsayı boyut gerekli") from exc
    if len(dims) != 3 or any(isinstance(d, (bool, np.bool_)) or not isinstance(d, (int, np.integer)) or d <= 0 or d > 2_147_483_647 for d in dims):
        raise ValueError("Üç pozitif tamsayı boyut gerekli")
    return dims


def _affine(value):
    try:
        if np.iscomplexobj(value):
            raise ValueError("Karmaşık afin desteklenmez")
        a = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Afin 4x4 sonlu sayısal matris olmalı") from exc
    if a.shape != (4, 4) or not np.isfinite(a).all():
        raise ValueError("Afin 4x4 sonlu sayısal matris olmalı")
    if not np.allclose(a[3], (0, 0, 0, 1), atol=1e-8, rtol=0):
        raise ValueError("Afin homojen son satıra sahip olmalı")
    try:
        singular_values = np.linalg.svd(a[:3, :3], compute_uv=False)
    except np.linalg.LinAlgError as exc:
        raise ValueError("Afin sayısal olarak çözümlenemedi") from exc
    if not np.isfinite(singular_values).all() or singular_values[-1] < 1e-8 or singular_values[-1] / singular_values[0] < 1e-8:
        raise ValueError("Afin tersinir ve sayısal olarak kararlı olmalı")
    return a


def require_same_ras_grid(reference_shape, reference_affine, output_shape, output_affine, *, tolerance_mm=0.01):
    """Aynı indislerin RAS mm köşe merkezleri uyuşmuyorsa hata ver.

    Sıfır temelli 3B indis sırasındaki matrisler beklenir. Tolerans teknik bir
    kontrol parametresidir, klinik kabul eşiği değildir. Yeniden örnekleme yapmaz.
    """
    try:
        tolerance = float(tolerance_mm)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Tolerans sonlu ve negatif olmayan mm değeri olmalı") from exc
    if not isfinite(tolerance) or tolerance < 0:
        raise ValueError("Tolerans sonlu ve negatif olmayan mm değeri olmalı")
    expected, actual = _shape(reference_shape), _shape(output_shape)
    ref, out = _affine(reference_affine), _affine(output_affine)
    if expected != actual:
        raise ValueError("Maske ve referans ızgara boyutları uyuşmuyor")
    # Bir boyut 1 ise yalnız merkez köşesi vardır: ızgara-dışı vektörün
    # belirsizliği gizlenmemeli, afin sütunları da kontrol edilmelidir.
    if any(n == 1 and np.linalg.norm(ref[:3, i] - out[:3, i]) > tolerance for i, n in enumerate(expected)):
        raise ValueError("Tek boyutlu eksenin afin adımı uyuşmuyor")
    # Büyük ortak orijine eklenmiş iki köşeyi sonradan çıkarmak, float64
    # yuvarlamasında küçük ama anlamlı adım farklarını sıfırlayabilir. Önce
    # matris farkını alın; aynı indis için cebirsel olarak aynı karşılaştırmadır.
    with np.errstate(over="ignore", invalid="ignore"):
        difference = ref[:3, :] - out[:3, :]
    if not np.isfinite(difference).all():
        raise ValueError("Afin farkı sayısal olarak hesaplanamadı")
    for coords in product(*[(0, n - 1) for n in expected]):
        v = np.array((*coords, 1.0))
        with np.errstate(over="ignore", invalid="ignore"):
            delta = difference @ v
            distance = np.linalg.norm(delta)
        if not np.isfinite(distance) or distance > tolerance:
            raise ValueError("Maske ve referans fiziksel ızgarası uyuşmuyor")
