"""Diz işçisi için boyutu sınırlı istek gövdesi; klinik/geometri kontrolü değildir."""
import gzip
import io
import math
import struct
import time
import zlib

MAX_KNEE_VOXELS = 120_000_000
# Worker, NIfTI-1 başlığı oluşturur; her uzamsal dim int16 ile saklanır.
MAX_NIFTI1_DIM = 32_767


def knee_expected_bytes(dims):
    if len(dims) != 3 or any(isinstance(n, bool) or not isinstance(n, int) or n <= 0 for n in dims):
        raise ValueError("Diz boyutları üç pozitif tamsayı olmalı")
    z, y, x = dims
    if any(n > MAX_NIFTI1_DIM for n in dims):
        raise ValueError("Diz boyutu NIfTI-1 başlık sınırını aşıyor")
    if z < 4:
        raise ValueError("Diz segmentasyonu için en az 4 kesit gerekir")
    voxels = z * y * x
    if voxels > MAX_KNEE_VOXELS:
        raise ValueError("Diz hacmi 120 milyon voksel sınırını aşıyor")
    return voxels * 2


def validate_knee_spacing(spacing):
    """Sayısal geçerlilik; DICOM kaynağı veya fiziksel hizalama kanıtı değildir.

    NIfTI-1, pixdim/sform adımlarını float32 saklar. Sıfıra veya sonsuza
    yuvarlanan değerler kabul edilmez; bu fiziksel makullük eşiği değildir.
    """
    if len(spacing) != 3 or any(not math.isfinite(value) or value <= 0 for value in spacing):
        raise ValueError("Diz aralıkları sonlu ve pozitif olmalı")
    try:
        float32_spacing = [struct.unpack("<f", struct.pack("<f", value))[0] for value in spacing]
    except (OverflowError, struct.error) as exc:
        raise ValueError("Diz aralıkları NIfTI-1 float32 biçiminde temsil edilebilmeli") from exc
    if any(not math.isfinite(value) or value <= 0 for value in float32_spacing):
        raise ValueError("Diz aralıkları NIfTI-1 float32 biçiminde temsil edilebilmeli")


def knee_max_encoded_bytes(expected):
    # Ham int16 veya gzip için geniş pay; kesin süreç bellek sınırı değildir.
    return expected * 2 + 65_536


def read_knee_body(stream, connection, length, timeout_seconds):
    """Worker'da gövdeyi toplam süreyle oku; başlıkları veya diğer uçları kapsamaz.

    `read1` her seferinde en fazla bir soket okuması yapar; süre her parçada
    yeniden hesaplanır. Zaman aşımı sonrası çağıran bağlantıyı kapatmalıdır.
    """
    deadline = time.monotonic() + timeout_seconds
    original_timeout = connection.gettimeout()
    data = bytearray()
    try:
        while len(data) < length:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Diz istek gövdesi okuma süresi doldu")
            connection.settimeout(remaining)
            chunk = stream.read1(min(length - len(data), 65_536))
            if not chunk:
                break
            data.extend(chunk)
        return bytes(data)
    finally:
        connection.settimeout(original_timeout)


def decode_knee_body(raw, expected):
    """Gzip'i en fazla beklenen bayt + 1 okuyarak sınırla; eski ham formatı koru.

    Gzip sihirli baytlarıyla başlayan bozuk gövde ham veriye dönüştürülmez.
    Bu yüzden aynı iki baytla başlayan eski ham girdiler artık reddedilebilir.
    """
    if not isinstance(raw, bytes) or len(raw) > knee_max_encoded_bytes(expected):
        raise ValueError("Diz istek gövdesi çok büyük veya geçersiz")
    if raw.startswith(b"\x1f\x8b"):
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as stream:
                decoded = stream.read(expected + 1)
        except (OSError, EOFError, zlib.error) as exc:
            raise ValueError("Diz gzip gövdesi bozuk veya eksik") from exc
    else:
        decoded = raw
    if len(decoded) != expected:
        raise ValueError("Diz hacim bayt boyutu uyuşmuyor")
    return decoded
