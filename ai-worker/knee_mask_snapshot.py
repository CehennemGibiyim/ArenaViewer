"""Deneysel NIfTI baytları arasında maske ön kontrolü; çıkarıma bağlı değildir.

Başlık eşleşmesi kaynak, hasta, anatomi veya model doğruluğu kanıtı değildir.
"""
from io import BytesIO
from math import prod
import nibabel as nib
import numpy as np
from knee_geometry import validate_knee_labels
from knee_nifti_preflight import require_compatible_nifti
from knee_nifti_snapshot import MAX_SLICES, MAX_VOXELS

# Yalnız sıkıştırılmamış tek-dosyalı NIfTI-1. Sınırlar süreç bellek tavanı değildir.
MAX_BYTES = 65 * 1024 * 1024


def _read_nifti(raw):
    if type(raw) is not bytes or len(raw) < 352 or len(raw) > MAX_BYTES:
        raise ValueError("Sınırlı, sıkıştırılmamış NIfTI-1 baytları gerekli")
    # Nibabel bazı bozuk başlıkları onarabilir; bu deneysel kapı sessiz onarım yapmaz.
    if (int.from_bytes(raw[:4], "little", signed=True) != 348
            and int.from_bytes(raw[:4], "big", signed=True) != 348) or raw[344:348] != b"n+1\x00":
        raise ValueError("Tek dosyalı NIfTI-1 başlığı gerekli")
    try:
        header = nib.Nifti1Header.from_fileobj(BytesIO(raw))
        shape = header.get_data_shape()
        dtype = header.get_data_dtype()
        offset = header.get_data_offset()
        if header["magic"].tobytes() != b"n+1\x00":
            raise ValueError("Tek dosyalı NIfTI-1 gerekli")
        if len(shape) != 3 or any(n < 1 for n in shape) or shape[0] < 2 or shape[0] > MAX_SLICES or prod(shape) > MAX_VOXELS:
            raise ValueError("NIfTI boyutları sınır dışında")
        if not np.issubdtype(dtype, np.number) or np.issubdtype(dtype, np.complexfloating) or dtype.itemsize > 8:
            raise ValueError("Desteklenmeyen NIfTI piksel türü")
        if not np.isfinite(offset) or offset < 352 or offset != int(offset) or int(offset) + prod(shape) * dtype.itemsize > len(raw):
            raise ValueError("NIfTI piksel verisi eksik veya offset geçersiz")
        return nib.Nifti1Image.from_bytes(raw)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("NIfTI çözümlenemedi") from exc


def check_experimental_mask_snapshot(reference_bytes, mask_bytes):
    """Girdi ve maske baytlarının teknik ızgara/etiket kontrolünü yap.

    Başarılıysa (z,y,x) C-sıralı uint8 maske baytları ve boyut döner. Hiçbir
    eşik/anatomi, bağımsız kaynak, eşzamanlı üretim veya klinik onay anlamına
    gelmez; yeniden örnekleme yapmaz. Klinik çıkarım veya metrik için kullanma.
    """
    reference = _read_nifti(reference_bytes)
    mask = _read_nifti(mask_bytes)
    require_compatible_nifti(reference, mask)
    labels = validate_knee_labels(np.asanyarray(mask.dataobj))
    return labels.tobytes(order="C"), tuple(labels.shape)
