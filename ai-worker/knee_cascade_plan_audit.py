"""Yerel nnU-Net planında önceki aşama beyanı incelemesi; çıkarım değildir.

Yalnız bilinen yapılandırma kalıtımındaki previous_stage alanını inceler.
Gerçek model uyumluluğunu, planın kaynağını veya klinik doğruluğu doğrulamaz.
"""
import hashlib
import json
import os
import re
import stat
import sys

MAX_PLAN_BYTES = 2 * 1024 * 1024
MAX_CONFIG_CHAIN = 128
CONFIG_NAME = "3d_cascade_fullres"


def _object_without_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Planda yinelenen JSON alanı var")
        result[key] = value
    return result


def _reject_constant(_value):
    raise ValueError("Planda sonlu olmayan JSON sayısı var")


def previous_stage_from_plans(plan, configuration=CONFIG_NAME):
    """Basit nnU-Net konfigürasyon kalıtımında previous_stage alanını çöz.

    Tam nnU-Net PlansManager uygulaması değildir; sonuç model uyumluluğu kanıtı
    sayılmaz. Bilinmeyen/bozuk yapı hata ile reddedilir.
    """
    if not isinstance(plan, dict) or not isinstance(plan.get("configurations"), dict):
        raise ValueError("Plan yapılandırmaları eksik veya geçersiz")
    configs = plan["configurations"]
    visited = set()
    current = configuration
    found = False
    previous = None
    while current is not None:
        if not isinstance(current, str) or not current or current in visited or len(visited) >= MAX_CONFIG_CHAIN:
            raise ValueError("Plan kalıtımı geçersiz, döngüsel veya çok uzun")
        visited.add(current)
        config = configs.get(current)
        if not isinstance(config, dict):
            raise ValueError("Plan yapılandırması veya ebeveyni eksik")
        if not found and "previous_stage" in config:
            previous = config["previous_stage"]
            found = True
        if "inherits_from" in config:
            current = config["inherits_from"]
            if not isinstance(current, str) or not current:
                raise ValueError("Plan kalıtım adı geçersiz")
        else:
            current = None
    if previous is not None and (not isinstance(previous, str) or not re.fullmatch(r"[A-Za-z0-9_]{1,128}", previous)):
        raise ValueError("Önceki aşama adı geçersiz")
    return previous


def _file_identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def inspect_plan_file(path, configuration=CONFIG_NAME):
    """Aynı okunan baytları ayrıştır ve özetle; gözlenen bazı değişiklikleri reddet.

    Bu kontrol dosyanın kaynağını doğrulamaz ve okuma sonrası değişim dahil
    tüm dosya yarışı biçimlerini engellemez.
    """
    try:
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
        descriptor = os.open(path, flags)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_PLAN_BYTES:
                raise ValueError("Plan normal dosya değil, boş veya boyut sınırını aşıyor")
            raw = stream.read(MAX_PLAN_BYTES + 1)
            after = os.fstat(stream.fileno())
            current = os.stat(path)
        if (len(raw) != info.st_size or len(raw) > MAX_PLAN_BYTES
                or _file_identity(info) != _file_identity(after)
                or _file_identity(after) != _file_identity(current)):
            raise ValueError("Plan okuma sırasında değişti")
        plan = json.loads(raw, object_pairs_hook=_object_without_duplicates, parse_constant=_reject_constant)
        previous = previous_stage_from_plans(plan, configuration)
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("Plan okunamadı veya ayrıştırılamadı") from exc
    return {
        "kind": "local-plan-observation-not-verification",
        "configuration": configuration,
        # Bu özet analiz edilen baytlara aittir; referansla karşılaştırılmaz.
        "observed_plan_bytes": len(raw),
        "observed_plan_sha256": hashlib.sha256(raw).hexdigest(),
        "declared_previous_stage": previous,
        "current_worker_passes_previous_stage": False,
        "assessment": "declared-stage-not-supplied" if previous is not None else "compatibility-undetermined",
    }


def require_current_cascade_plan(checkpoint_path, *, model_root, dataset, trainer, plans, configuration, fold):
    """Komutla aynı model yolundaki ve konfigürasyondaki planı incele.

    Yalnızca ad/yol sözleşmesidir; dosya yarışı, modül yolu veya nnU-Net'in
    gerçekte ne yüklediğini doğrulamaz. Önceki aşama bulunmaması model
    uyumluluğu veya doğruluk kanıtı değildir.
    """
    identifiers = (dataset, trainer, plans, configuration, fold)
    if any(not isinstance(item, str) or not re.fullmatch(r"[A-Za-z0-9_]{1,128}", item) for item in identifiers):
        raise RuntimeError("Diz model komutu kimlikleri geçersiz")
    expected = os.path.join(model_root, dataset, f"{trainer}__{plans}__{configuration}", f"fold_{fold}", "checkpoint_final.pth")
    if os.path.normcase(os.path.abspath(checkpoint_path)) != os.path.normcase(os.path.abspath(expected)):
        raise RuntimeError("Diz model checkpoint yolu ile komut kimlikleri uyuşmuyor")
    path = os.path.join(os.path.dirname(os.path.dirname(checkpoint_path)), "plans.json")
    try:
        result = inspect_plan_file(path, configuration)
    except ValueError as exc:
        raise RuntimeError("Diz model cascade planı okunamadı veya denetlenemedi") from exc
    if result["declared_previous_stage"] is not None:
        raise RuntimeError("Diz model planı önceki aşama maskesi gerektiriyor; mevcut worker bunu üretmiyor")


def main():
    # Komut satırı dışında import, kurulum betiğinin konsol yan etkilerini doğurmasın.
    from setup_knee_model import EXPECTED_CKPTS
    # nnU-Net eğitim çıktısında plans.json, fold_1/checkpoint üst dizinindedir.
    path = os.path.join(os.path.dirname(os.path.dirname(EXPECTED_CKPTS[1])), "plans.json")
    try:
        result = inspect_plan_file(path)
    except ValueError as exc:
        print(f"Yerel cascade planı incelenemedi: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
