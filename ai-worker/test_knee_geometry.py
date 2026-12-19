"""Sentetik şekil denetimi; model, DICOM geometri veya klinik test değildir."""
import unittest
from unittest.mock import patch
import importlib
import os
import subprocess
import sys
import types

from knee_geometry import require_matching_shape


class KneeShapeGuardTest(unittest.TestCase):
    def test_identical_shape(self):
        require_matching_shape((4, 6, 9), (4, 6, 9))

    def test_permutation_fails_even_when_voxel_count_matches(self):
        with self.assertRaisesRegex(RuntimeError, "yeniden örnekleme yapılmadı"):
            require_matching_shape((9, 6, 4), (4, 6, 9))

    def test_other_size_fails(self):
        with self.assertRaisesRegex(RuntimeError, "boyutu girdiyle uyuşmuyor"):
            require_matching_shape((4, 6, 8), (4, 6, 9))


class KneeInferenceShapeIntegrationTest(unittest.TestCase):
    """Çıkarım işlevini sahte nnU-Net/NIfTI/array ile sınar; gerçek model yok."""

    def run_with_output(self, shape, mode="normal"):
        class Array:
            ndim = 3
            def __init__(self, array_shape):
                self.shape = array_shape
            def astype(self, _dtype):
                return self
            def tobytes(self):
                return b"synthetic"

        fake_numpy = types.ModuleType("numpy")
        fake_numpy.ndarray = Array
        fake_numpy.float32 = fake_numpy.float64 = fake_numpy.int16 = fake_numpy.uint8 = object()
        fake_numpy.asarray = lambda x, **_kw: x
        fake_numpy.ascontiguousarray = lambda x: x
        fake_numpy.diag = lambda _x: Array((4, 4))
        fake_numpy.asanyarray = lambda x: x
        fake_numpy.rint = lambda x: x
        fake_numpy.clip = lambda x, _lo, _hi: x
        fake_nib = types.ModuleType("nibabel")
        fake_nib.Nifti1Image = lambda *_args: object()
        fake_nib.save = lambda *_args: None
        fake_nib.load = lambda _path: types.SimpleNamespace(dataobj=Array(shape))
        with patch.dict(sys.modules, {"numpy": fake_numpy, "nibabel": fake_nib}):
            # Test her ortamda sahte NumPy ile yeni import yapar.
            sys.modules.pop("knee_lib", None)
            knee_lib = importlib.import_module("knee_lib")
            def fake_predict(cmd, **_kwargs):
                if mode == "error":
                    return types.SimpleNamespace(returncode=7, stderr="x" * 10000 + "MARKER", stdout="")
                if mode == "timeout":
                    raise subprocess.TimeoutExpired(cmd, 0.2)
                out = cmd[cmd.index("-o") + 1]
                open(os.path.join(out, "case.nii.gz"), "wb").close()
                return types.SimpleNamespace(returncode=0, stderr="", stdout="")
            with patch.object(knee_lib, "validate_knee_labels", side_effect=lambda labels: labels), \
                 patch.object(knee_lib, "model_files_ready", return_value=True), \
                 patch.object(knee_lib, "require_current_cascade_plan"), \
                 patch.object(knee_lib, "_device", return_value="cpu"), \
                 patch.object(knee_lib, "require_worker_model_grid"), \
                 patch.object(knee_lib, "run_bounded", side_effect=fake_predict):
                return knee_lib.run_knee_inference(Array((4, 6, 9)), (3, 1, 1))

    def test_same_shape_can_return(self):
        self.assertEqual(self.run_with_output((4, 6, 9))["dims"], [4, 6, 9])

    def test_mismatched_shape_stops_actual_inference_path(self):
        with self.assertRaisesRegex(RuntimeError, "otomatik yeniden örnekleme yapılmadı"):
            self.run_with_output((9, 6, 4))

    def test_subprocess_error_tail_is_bounded(self):
        with self.assertRaises(RuntimeError) as ctx:
            self.run_with_output((4, 6, 9), mode="error")
        self.assertIn("MARKER", str(ctx.exception))
        self.assertLess(len(str(ctx.exception)), 4300)

    def test_subprocess_timeout_is_reported(self):
        with self.assertRaisesRegex(RuntimeError, "zaman aşımı"):
            self.run_with_output((4, 6, 9), mode="timeout")


if __name__ == "__main__":
    unittest.main()
