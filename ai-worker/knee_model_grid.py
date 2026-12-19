"""Worker'ın yapay model girdisi ile çıktı başlığının sayısal ızgara kontrolü.

Bu kontrol kaynak DICOM, hasta/seri kimliği, yönelim, anatomi, modelin eksen
sözleşmesi veya klinik uygunluğu doğrulamaz. Yeniden örnekleme yapmaz.
"""
from knee_spatial_check import require_same_ras_grid


def require_worker_model_grid(input_shape, input_affine, output):
    """Seçilen NIfTI formunu worker'ın ürettiği yapay afine karşı denetle.

    3B veya son ekseni tek öğeli 4B çıktı kabul edilir. Açık mm/unknown birimi
    desteklenir: unknown, başlığın gerçek fiziksel birimini kanıtlamaz. 0.01 mm
    sayısal tolerans klinik tolerans değildir. Veri gövdesini okumaz.
    """
    try:
        shape = tuple(output.shape)
        if len(shape) == 4 and shape[-1] == 1:
            shape = shape[:3]
        if len(shape) != 3:
            raise ValueError("Çıktı üç boyutlu veya tek kanallı olmalı")
        units, _ = output.header.get_xyzt_units()
        if units not in ("mm", "unknown"):
            raise ValueError("Çıktı uzamsal birimi desteklenmiyor")
        qform, qcode = output.get_qform(coded=True)
        sform, scode = output.get_sform(coded=True)
        if qcode not in (0, 1, 2, 3, 4, 5) or scode not in (0, 1, 2, 3, 4, 5) or not (qcode or scode):
            raise ValueError("Geçerli kodlu çıktı qform/sform gerekli")
        if qcode and scode:
            if qcode != scode:
                raise ValueError("Çıktı qform/sform koordinat kodları uyuşmuyor")
            require_same_ras_grid(shape, qform, shape, sform)
        selected = sform if scode else qform
        require_same_ras_grid(input_shape, input_affine, shape, selected)
    except Exception as exc:
        raise RuntimeError("Diz model çıktı ızgarası yapay girdiyle uyuşmuyor; yeniden örnekleme yapılmadı") from exc
