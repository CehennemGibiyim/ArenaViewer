"""Sentetik maske değer kapısı; gerçek model/klinik doğrulama değildir."""
import unittest
import os
import sys
import types
from unittest.mock import patch
import numpy as np
import knee_lib
from knee_geometry import validate_knee_labels


class KneeLabelTest(unittest.TestCase):
    def test_valid_integer_and_float_labels(self):
        for dtype in (np.uint8, np.int16, np.float32):
            a = np.array([[[0, 1, 5, 9]]], dtype=dtype)
            result = validate_knee_labels(a)
            self.assertEqual(result.dtype, np.uint8)
            np.testing.assert_array_equal(result, a)

    def test_invalid_label_rejected_before_cast(self):
        for value in (-1, 10, 0.1, 8.9, 65536, np.nan, np.inf, -np.inf):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                validate_knee_labels(np.array([0, value], dtype=np.float64))

    def test_non_real_data_rejected(self):
        for data in (np.array([0+1j]), np.array(["1"])):
            with self.subTest(dtype=data.dtype), self.assertRaises(RuntimeError):
                validate_knee_labels(data)

    def test_real_inference_path_accepts_valid_labels(self):
        output = np.arange(24, dtype=np.float32).reshape((2, 3, 4)) % 10
        fake_nib = types.ModuleType("nibabel")
        fake_nib.Nifti1Image = lambda *_args: None
        fake_nib.save = lambda *_args: None
        fake_nib.load = lambda _path: types.SimpleNamespace(dataobj=output)

        def predict(cmd, **_kwargs):
            with open(os.path.join(cmd[cmd.index("-o") + 1], "case.nii.gz"), "wb"):
                pass
            return types.SimpleNamespace(returncode=0, stderr="", stdout="")

        with patch.dict(sys.modules, {"nibabel": fake_nib}), \
             patch.object(knee_lib, "model_files_ready", return_value=True), \
             patch.object(knee_lib, "require_current_cascade_plan"), \
             patch.object(knee_lib, "_device", return_value="cpu"), \
             patch.object(knee_lib.subprocess, "Popen", side_effect=AssertionError("sentetik test alt süreç açmamalı")), \
             patch.object(knee_lib, "require_worker_model_grid"), \
             patch.object(knee_lib, "run_bounded", side_effect=predict):
            result = knee_lib.run_knee_inference(np.zeros((2, 3, 4)), (1, 1, 1))
        np.testing.assert_array_equal(np.frombuffer(result["labels"], dtype=np.uint8).reshape(output.shape), output)

    def test_real_inference_path_rejects_bad_values(self):
        def predict(cmd, **_kwargs):
            with open(os.path.join(cmd[cmd.index("-o") + 1], "case.nii.gz"), "wb"):
                pass
            return types.SimpleNamespace(returncode=0, stderr="", stdout="")

        for value in (0.4, 10, np.nan):
            output = np.zeros((2, 3, 4), dtype=np.float32)
            output[0, 0, 0] = value
            fake_nib = types.ModuleType("nibabel")
            fake_nib.Nifti1Image = lambda *_args: None
            fake_nib.save = lambda *_args: None
            fake_nib.load = lambda _path: types.SimpleNamespace(dataobj=output)
            with self.subTest(value=value), patch.dict(sys.modules, {"nibabel": fake_nib}), \
                 patch.object(knee_lib, "model_files_ready", return_value=True), \
             patch.object(knee_lib, "require_current_cascade_plan"), \
                 patch.object(knee_lib, "_device", return_value="cpu"), \
                 patch.object(knee_lib.subprocess, "Popen", side_effect=AssertionError("sentetik test alt süreç açmamalı")), \
                 patch.object(knee_lib, "require_worker_model_grid"), \
                 patch.object(knee_lib, "run_bounded", side_effect=predict), \
                 self.assertRaisesRegex(RuntimeError, "Diz maskesi"):
                knee_lib.run_knee_inference(np.zeros((2, 3, 4)), (1, 1, 1))


if __name__ == "__main__":
    unittest.main()
