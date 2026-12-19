"""Diz MR — menisküs/kıkırdak/kemik segmentasyonu (nnU-Net v2 cascade, araştırma amaçlı).

Model: `aagatti/nnunet_knee` (MIT lisans, OAI-ZIB eğitimi) — Goyal, Ananya vd.,
"Automating Imaging Biomarker Analysis for Knee Osteoarthritis Using an
Open-Source MRI-Based Deep Learning Pipeline", medRxiv 2025.02.21.25322094.

Ağırlıklar depoda GÖMÜLÜ DEĞİLDİR; `python ai-worker/setup_knee_model.py`
ile indirilir (≈1,6 GB; yalnız gereken checkpoint'ler). Çıkarım nnunetv2'nin
kendi CLI'sı (`nnUNetv2_predict`) ile **ayrı bir süreçte** koşar: model belleği
işlem bitince serbest kalır, worker belleği şişmez.

ÖNEMLİ: Mevcut worker yalnız 3d_cascade_fullres komutunu çağırır; 3d_lowres
çıkarımı yapmaz ve -prev_stage_predictions sağlamaz. Gerçek plan önceki aşama
gerektiriyorsa bu çağrı uyumsuzdur. Gerçek model/plan burada test edilmedi.

ÇIKTI 9 YAPININ MASKESİDİR: patella/femur/medial+lateral tibia kıkırdağı,
medial/lateral menisküs, femur/tibia/patella kemiği (etiket 1..9, 0 arka plan).
**Yırtık veya dejenerasyon derecesi sınıflaması YAPILMAZ.** Çıktı araştırma
amaçlıdır; radyoloji uzmanı onayı olmadan klinik olarak kullanılamaz.

UYARI: Model T2 ağırlıklı **sagittal** diz MR ile eğitilmiştir (OAI-ZIB);
farklı sekans/düzlemlerde beklenen kalite düşebilir. Kendini bildirilen Dice:
≈0,84 menisküs / ≈0,86 kıkırdak / ≈0,95 kemik / 0,906 ortalama (prospektif
doğrulama YOKTUR).
"""

import gzip
import os
import subprocess
import sys
import tempfile
import threading
import time

import numpy as np

from knee_geometry import require_matching_shape, validate_knee_labels
from knee_cascade_plan_audit import require_current_cascade_plan
from knee_model_grid import require_worker_model_grid
from knee_model_files import nonempty_regular_file
from knee_process import run_bounded

# Docker/konteyner için ATIK_KNEE_DIR ile değiştirilebilir.
CACHE_DIR = os.environ.get(
    "ATIK_KNEE_DIR",
    os.path.join(os.path.expanduser("~"), ".cache", "atikviewer-ai", "knee"),
)
MODELS_DIR = os.path.join(CACHE_DIR, "models")  # nnUNet_results kökü
MODEL_REPO = "aagatti/nnunet_knee"
DATASET_NAME = "Dataset500_KneeMRI"  # nnU-Net için tam veri kümesi adı
PLANS_IDENTIFIER = "nnUNetResEncUNetMPlans"
TRAINER_IDENTIFIER = "nnUNetTrainer"
CONFIG = "3d_cascade_fullres"      # düşük-çözünürlük → fullres cascade
FOLD = "1"                         # depoda yalnız fold_1 var
LOWRES_CKPT = os.path.join(
    MODELS_DIR, "Dataset500_KneeMRI",
    "nnUNetTrainer__nnUNetResEncUNetMPlans__3d_lowres", "fold_1", "checkpoint_final.pth",
)
CASCADE_CKPT = os.path.join(
    MODELS_DIR, "Dataset500_KneeMRI",
    "nnUNetTrainer__nnUNetResEncUNetMPlans__3d_cascade_fullres", "fold_1", "checkpoint_final.pth",
)

_lock = threading.Lock()
_state = {"lastRun": None, "lastError": None}


def model_files_ready() -> bool:
    """İki dolu normal dosya var mı? Bu model bütünlüğü kanıtı değildir."""
    return nonempty_regular_file(LOWRES_CKPT) and nonempty_regular_file(CASCADE_CKPT)


def _device() -> str:
    try:
        import torch  # noqa: PLC0415 — torch zaten gereksinimlerde

        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:  # noqa: BLE001
        return "cpu"


def run_knee_inference(vol_zyx: np.ndarray, spacing) -> dict:
    """Z,Y,X float32 hacmi segmentlere ayırır.

    spacing: (sz, sy, sx) mm. Dönen sözlük: labels (uint8 bytes, Z*Y*X),
    dims [Z,Y,X], elapsedMs, model. Hata durumunda RuntimeError fırlatır.
    """
    if not model_files_ready():
        raise RuntimeError(
            f"Diz modeli bulunamadı veya boş/geçersiz ({LOWRES_CKPT} ve {CASCADE_CKPT}). "
            "Kurulum: python ai-worker/setup_knee_model.py (≈1,6 GB, MIT lisans)."
        )
    # Plan denetimi ve süreç komutu aynı yerel kimlik snapshot'ını kullanır.
    # Bu kontrol ile nnU-Net'in dosyayı okuması arasında değişiklik önlenmez.
    model_root, dataset = MODELS_DIR, DATASET_NAME
    trainer, plans, configuration, fold = TRAINER_IDENTIFIER, PLANS_IDENTIFIER, CONFIG, FOLD
    require_current_cascade_plan(CASCADE_CKPT, model_root=model_root, dataset=dataset,
                                 trainer=trainer, plans=plans, configuration=configuration, fold=fold)
    try:
        import nibabel as nib
    except ImportError as e:  # pragma: no cover
        raise RuntimeError("nibabel gerekli (pip install -r ai-worker/requirements.txt)") from e

    dz, dy, dx = (float(v) for v in spacing)
    vol = np.ascontiguousarray(np.asarray(vol_zyx, dtype=np.float32))
    # Yalnız gönderilen aralıklardan yapay afin üretilir; gerçek DICOM yönelimi
    # veya modelin voksel sırasını koruduğu bu işlemle kanıtlanmaz.
    affine = np.diag([dz, dy, dx, 1.0]).astype(np.float64)

    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="atik-knee-") as td:
        indir = os.path.join(td, "in")
        outdir = os.path.join(td, "out")
        os.makedirs(indir, exist_ok=True)
        os.makedirs(outdir, exist_ok=True)
        input_path = os.path.join(indir, "case_0000.nii.gz")
        nib.save(nib.Nifti1Image(vol, affine), input_path)
        # Diske yazılan NIfTI başlığı, daha model süreci başlatılmadan,
        # yapay girdinin istenen sayısal ızgarasını korumalıdır.
        try:
            require_worker_model_grid(vol.shape, affine, nib.load(input_path))
        except Exception as exc:
            raise RuntimeError("Diz model girdi NIfTI ızgarası yapay girdiye uymuyor") from exc

        env = os.environ.copy()
        env["nnUNet_raw"] = os.path.join(td, "raw")
        env["nnUNet_preprocessed"] = os.path.join(td, "pre")
        env["nnUNet_results"] = model_root

        # PATH'teki farklı bir ortamın CLI dosyası yerine worker yorumlayıcısı.
        # Modülün __main__ bloğu bazı sürümlerde örnektir, CLI değildir.
        cmd = [sys.executable, "-c", "from nnunetv2.inference.predict_from_raw_data import predict_entry_point; predict_entry_point()"]
        cmd += [
            "-i", indir,
            "-o", outdir,
            "-d", dataset,
            "-p", plans,
            "-tr", trainer,
            "-c", configuration,
            "-f", fold,
            "-chk", "checkpoint_final.pth",
            "-device", _device(),
        ]
        try:
            proc = run_bounded(
                cmd,
                env=env,
                timeout=int(os.environ.get("ATIK_KNEE_TIMEOUT", "1500")),
            )
        except subprocess.TimeoutExpired as e:
            raise RuntimeError(
                f"nnU-Net zaman aşımı ({e.timeout} sn). ATIK_KNEE_TIMEOUT ile uzatılabilir."
            ) from e

        out_path = os.path.join(outdir, "case.nii.gz")
        if proc.returncode != 0 or not os.path.isfile(out_path):
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-8:]
            raise RuntimeError(
                "nnU-Net çıkarımı başarısız (kod %s): %s"
                % (proc.returncode, " | ".join(tail)[-4096:] or "çıktı dosyası üretilmedi")
            )
        output = nib.load(out_path)
        # Etiket verisini açmadan yapay girdi ve çıktı başlıkları uyumunu sınar;
        # eşleşme hastaya veya modele ait fiziksel doğruluk kanıtı değildir.
        require_worker_model_grid(vol.shape, affine, output)
        lab = np.asanyarray(output.dataobj)
        if lab.ndim == 4 and lab.shape[-1] == 1:  # (Z,Y,X,1) olası yazım
            lab = lab[..., 0]
        # Şekil uyuşmazlığı yalnız boyuta bakarak güvenle onarılamaz. Fiziksel
        # yön, orijin ve referans geometri bilinmediği için sessiz resampling yok.
        require_matching_shape(lab.shape, vol.shape)
        labels = validate_knee_labels(lab)

    elapsed = int((time.time() - t0) * 1000)
    _state["lastRun"] = time.time()
    return {
        "labels": labels.tobytes(),
        "dims": list(labels.shape),
        "elapsedMs": elapsed,
        "model": "nnU-Net Knee MRI Segmentation (aagatti/nnunet_knee, MIT; Goyal et al., medRxiv 2025.02.21.25322094)",
    }
