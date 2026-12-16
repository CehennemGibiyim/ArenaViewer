"""Diz çıktısı için asgari şekil kapısı; fiziksel geometri doğrulaması değildir."""


def require_matching_shape(output_shape, input_shape):
    """Bilinmeyen uzamsal dönüşümü tahmin etme; uyuşmazlıkta çıkarımı durdur."""
    actual, expected = tuple(output_shape), tuple(input_shape)
    if actual != expected:
        raise RuntimeError(
            f"Diz maske boyutu girdiyle uyuşmuyor (çıktı {actual}, girdi {expected}); "
            "fiziksel geometri doğrulanmadığından otomatik yeniden örnekleme yapılmadı."
        )
