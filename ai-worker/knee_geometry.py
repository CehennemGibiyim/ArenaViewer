"""Diz çıktısı için asgari şekil kapısı; fiziksel geometri doğrulaması değildir."""


def require_matching_shape(output_shape, input_shape):
    """Bilinmeyen uzamsal dönüşümü tahmin etme; uyuşmazlıkta çıkarımı durdur."""
    actual, expected = tuple(output_shape), tuple(input_shape)
    if actual != expected:
        raise RuntimeError(
            f"Diz maske boyutu girdiyle uyuşmuyor (çıktı {actual}, girdi {expected}); "
            "fiziksel geometri doğrulanmadığından otomatik yeniden örnekleme yapılmadı."
        )


def validate_knee_labels(values):
    """0–9 tamsayı segment etiketleri dışında değerleri sessizce düzeltme.

    Etiket değeri kontrolü, anatomik doğruluk veya fiziksel hizalama kanıtı değildir.
    """
    import numpy as np

    labels = np.asanyarray(values)
    if not np.issubdtype(labels.dtype, np.number) or not np.isrealobj(labels):
        raise RuntimeError("Diz maskesi gerçek sayısal etiketler içermeli.")
    if not np.isfinite(labels).all():
        raise RuntimeError("Diz maskesi sonlu olmayan etiket içeriyor.")
    if (labels < 0).any() or (labels > 9).any() or (labels != np.floor(labels)).any():
        raise RuntimeError("Diz maskesi yalnızca 0–9 arasındaki tamsayı etiketleri içermeli.")
    return labels.astype(np.uint8)
