"""Deneysel, yerel diz hacmi → NIfTI bayt hazırlığı; çıkarıma bağlı değildir.

Hasta kimliği/kaynak doğrulaması ve model uyumu yapmaz. Dizinin kopyalanırken
başka bir işlem veya thread tarafından değiştirilmediği bu işlevce kanıtlanmaz.
"""
import nibabel as nib
import numpy as np
from knee_affine import dicom_zyx_to_ras_affine
from knee_nifti_preflight import require_compatible_nifti
from knee_spatial_check import require_same_ras_grid

# Geçici deneysel sınırlar; süreç belleği üst sınırı veya decoder koruması değil.
MAX_SLICES = 512
MAX_VOXELS = 16_000_000


def make_experimental_nifti_snapshot(volume, geometry):
    """(z,y,x) hacim ve kesit başı DICOM geometrisinden bağımsız NIfTI bytes.

    Yalnız ndarray kabul edilir; eksik/düzensiz geometri, sonlu olmayan piksel,
    float32 taşması ve deneysel sınır aşımı reddedilir. İndisler çevrilmez ve
    resampling uygulanmaz. Geçerli bir header anatomik doğruluk anlamına gelmez.
    """
    if not isinstance(volume, np.ndarray) or volume.ndim != 3:
        raise ValueError("Hacim üç boyutlu NumPy dizisi olmalı")
    if any(dim < 1 for dim in volume.shape) or volume.shape[0] < 2 or volume.shape[0] > MAX_SLICES or volume.size > MAX_VOXELS:
        raise ValueError("Hacim boyutları deneysel sınırları aşıyor")
    if not np.issubdtype(volume.dtype, np.number) or not np.isrealobj(volume):
        raise ValueError("Hacim gerçek sayısal pikseller içermeli")
    if not isinstance(geometry, dict) or set(geometry) != {"positions", "orientations", "pixelSpacings"}:
        raise ValueError("Kesit başı geometri alanları gerekli")
    try:
        positions = list(geometry["positions"])
        orientations = list(geometry["orientations"])
        spacing = list(geometry["pixelSpacings"])
    except TypeError as exc:
        raise ValueError("Kesit başı geometri listeleri gerekli") from exc
    if any(len(values) != volume.shape[0] for values in (positions, orientations, spacing)):
        raise ValueError("Kesit ve geometri sayısı uyuşmuyor")
    affine = np.asarray(dicom_zyx_to_ras_affine(positions, orientations, spacing), dtype=np.float64)
    with np.errstate(over="ignore", invalid="ignore"):
        pixels = np.array(volume, dtype=np.float32, order="C", copy=True)
    if not np.isfinite(pixels).all():
        raise ValueError("Pikseller sonlu ve float32 aralığında olmalı")
    image = nib.Nifti1Image(pixels, affine)
    image.header.set_xyzt_units("mm")
    image.set_sform(affine, code=1)
    image.set_qform(affine, code=1)
    # NIfTI formunun temsil edebildiği geometri, hesaplanan affine yakın olmalı.
    require_compatible_nifti(image, image)
    require_same_ras_grid(volume.shape, affine, image.shape, image.get_sform())
    result = image.to_bytes()
    # Yerel yalnızca bayt snapshot'ı: yeniden ayrıştırılan header da kontrol edilir.
    reread = nib.Nifti1Image.from_bytes(result)
    require_compatible_nifti(image, reread)
    require_same_ras_grid(volume.shape, affine, reread.shape, reread.get_sform())
    return result
