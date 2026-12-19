"""Çevrimdışı Python paket meta verisi gözlemi; doğrulama veya sürüm kilidi değil."""
from importlib import metadata
import json
import re
import sys

# Yalnız bu adlandırılmış dağıtımlar, import etmeden ve ağ erişimi olmadan.
DISTRIBUTIONS = ("nnunetv2", "torch", "numpy", "nibabel", "SimpleITK", "huggingface-hub")
_VERSION = re.compile(r"[A-Za-z0-9.+!_-]{1,128}\Z")


def runtime_observation():
    packages = {}
    for name in DISTRIBUTIONS:
        try:
            version = metadata.version(name)
        except metadata.PackageNotFoundError:
            packages[name] = None
            continue
        if not isinstance(version, str) or not _VERSION.fullmatch(version):
            raise ValueError("Paket meta verisinde geçersiz sürüm")
        packages[name] = version
    return {
        "kind": "local-metadata-observation-not-verification",
        "python": ".".join(str(v) for v in sys.version_info[:3]),
        "platform": sys.platform,
        "distributions": packages,
    }


def main():
    try:
        result = runtime_observation()
    except Exception:  # yerel meta veri sorunlarında kısmi veya yol içeren çıktı verme
        print("Paket meta verisi okunamadı veya geçersiz", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
