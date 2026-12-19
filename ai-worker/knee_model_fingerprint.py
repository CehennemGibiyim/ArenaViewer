"""Yerel diz checkpoint parmak izleri; kaynak/bütünlük doğrulaması değildir.

Ağırlıkları indirmez, çalıştırmaz veya ağa göndermez. Çıktı gözlemlenen
baytların SHA-256 değerleridir; güvenilir bağımsız referansla karşılaştırılmaz.
"""
import hashlib
import json
import os
import stat
import sys

from setup_knee_model import EXPECTED_CKPTS, REPO_ID, REPO_REVISION

CHUNK_BYTES = 1024 * 1024


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def fingerprint_file(path):
    """Dolu normal dosyayı akışla özetle; gözlenen bazı değişimleri reddet.

    Symlink hedefi takip edilir. Stat kontrolleri eşzamanlı veya kötü niyetli
    değişikliğin tüm biçimlerini/TOCTOU sorununu engellemez.
    """
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        descriptor = os.open(path, flags)
        with os.fdopen(descriptor, "rb") as stream:
            before = os.fstat(stream.fileno())
            if not stat.S_ISREG(before.st_mode) or before.st_size <= 0:
                raise ValueError("Checkpoint boş veya normal dosya değil")
            digest = hashlib.sha256()
            count = 0
            # Büyüyen dosyada sınırsız okuma yerine başlangıç boyutuyla sınırla.
            while count < before.st_size:
                chunk = stream.read(min(CHUNK_BYTES, before.st_size - count))
                if not chunk:
                    break
                count += len(chunk)
                digest.update(chunk)
            extra = stream.read(1)
            after = os.fstat(stream.fileno())
            current = os.stat(path)
            if extra or count != before.st_size or _identity(before) != _identity(after) or _identity(after) != _identity(current):
                raise ValueError("Checkpoint okuma sırasında değişti")
    except OSError as exc:
        raise ValueError("Checkpoint açılamadı veya okunamadı") from exc
    return {"bytes": count, "sha256": digest.hexdigest()}


def local_fingerprints(paths):
    if len(paths) != 2:
        raise ValueError("İki checkpoint gerekli")
    # İki dosya da okunana kadar kısmi sonuç yayımlama.
    low, cascade = (fingerprint_file(path) for path in paths)
    return {
        "kind": "local-observation-not-verification",
        "requested_repo": REPO_ID,
        "requested_revision_not_verified": REPO_REVISION,
        "checkpoints": {"lowres": low, "cascade_fullres": cascade},
    }


def main():
    try:
        result = local_fingerprints(EXPECTED_CKPTS)
    except ValueError as exc:
        print(f"Yerel checkpoint özeti çıkarılamadı: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
