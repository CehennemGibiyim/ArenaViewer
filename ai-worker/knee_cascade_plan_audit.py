"""Yerel nnU-Net planında önceki aşama beyanı incelemesi; çıkarım değildir.

Yalnız bilinen yapılandırma kalıtımındaki previous_stage alanını inceler.
Gerçek model uyumluluğunu, planın kaynağını veya klinik doğruluğu doğrulamaz.
"""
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


def previous_stage_from_plans(plan):
    """Basit nnU-Net konfigürasyon kalıtımında previous_stage alanını çöz.

    Tam nnU-Net PlansManager uygulaması değildir; sonuç model uyumluluğu kanıtı
    sayılmaz. Bilinmeyen/bozuk yapı hata ile reddedilir.
    """
    if not isinstance(plan, dict) or not isinstance(plan.get("configurations"), dict):
        raise ValueError("Plan yapılandırmaları eksik veya geçersiz")
    configs = plan["configurations"]
    visited = set()
    current = CONFIG_NAME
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


def inspect_plan_file(path):
    try:
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NONBLOCK", 0)
        descriptor = os.open(path, flags)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_PLAN_BYTES:
                raise ValueError("Plan normal dosya değil, boş veya boyut sınırını aşıyor")
            raw = stream.read(MAX_PLAN_BYTES + 1)
        if not raw or len(raw) > MAX_PLAN_BYTES:
            raise ValueError("Plan boş veya boyut sınırını aşıyor")
        plan = json.loads(raw, object_pairs_hook=_object_without_duplicates, parse_constant=_reject_constant)
        previous = previous_stage_from_plans(plan)
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("Plan okunamadı veya ayrıştırılamadı") from exc
    return {
        "kind": "local-plan-observation-not-verification",
        "configuration": CONFIG_NAME,
        "declared_previous_stage": previous,
        "current_worker_passes_previous_stage": False,
        "assessment": "declared-stage-not-supplied" if previous is not None else "compatibility-undetermined",
    }


def require_current_cascade_plan(checkpoint_path):
    """Mevcut tek aşamalı komutun karşılamadığı planları erken reddet.

    Okuma ile modelin planı kullanması arasındaki dosya değişimini önlemez.
    Önceki aşama bulunmaması model uyumluluğu veya doğruluk kanıtı değildir.
    """
    path = os.path.join(os.path.dirname(os.path.dirname(checkpoint_path)), "plans.json")
    try:
        result = inspect_plan_file(path)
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
