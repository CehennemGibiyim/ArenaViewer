"""Sentetik NIfTI ve sahte predictor; gerçek model/hasta/geometri testi değildir."""
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import nibabel as nib
import numpy as np

import knee_lib
from knee_model_grid import require_worker_model_grid
from knee_request import knee_expected_bytes, validate_knee_spacing


class KneeModelGridTest(unittest.TestCase):
    def setUp(self):
        self.shape = (4, 6, 9)
        self.affine = np.diag([3.0, 0.5, 0.75, 1.0])

    def model_folder(self, root):
        folder = os.path.join(root, "Dataset500_KneeMRI", "nnUNetTrainer__nnUNetResEncUNetMPlans__3d_cascade_fullres")
        os.makedirs(folder)
        return folder

    def image(self, affine=None, shape=None):
        return nib.Nifti1Image(np.zeros(shape or self.shape, dtype=np.uint8),
                               self.affine if affine is None else affine)

    def test_large_origin_step_mismatch_in_worker_header_guard(self):
        reference = np.eye(4); reference[0, 0] = 0.5; reference[0, 3] = 1e16
        observed = reference.copy(); observed[0, 0] += 0.1
        # Gerçek NIfTI dosyası değil; başlık API'sini taklit eden sentetik nesne.
        output = types.SimpleNamespace(
            shape=(2, 2, 2),
            header=types.SimpleNamespace(get_xyzt_units=lambda: ("mm", "unknown")),
            get_qform=lambda coded: (None, 0),
            get_sform=lambda coded: (observed, 1),
        )
        with self.assertRaisesRegex(RuntimeError, "ızgarası"):
            require_worker_model_grid(output.shape, reference, output)

    def test_empty_checkpoint_is_not_ready_or_used_for_inference(self):
        with tempfile.TemporaryDirectory() as folder:
            low = os.path.join(folder, "low.pth")
            full = os.path.join(folder, "full.pth")
            with open(low, "wb") as stream:
                stream.write(b"not a real checkpoint")
            with open(full, "wb"):
                pass
            with patch.object(knee_lib, "LOWRES_CKPT", low), \
                 patch.object(knee_lib, "CASCADE_CKPT", full), \
                 patch.object(knee_lib, "run_bounded", side_effect=AssertionError("predictor çalışmamalı")) as predict:
                self.assertFalse(knee_lib.model_files_ready())
                with self.assertRaisesRegex(RuntimeError, "boş/geçersiz"):
                    knee_lib.run_knee_inference(np.zeros(self.shape), (1, 1, 1))
                predict.assert_not_called()
                with open(full, "wb") as stream:
                    stream.write(b"not a real checkpoint")
                self.assertTrue(knee_lib.model_files_ready())  # içerik kanıtı değil

    def test_inference_stops_for_missing_invalid_or_previous_stage_plan(self):
        with tempfile.TemporaryDirectory() as folder:
            model_folder = self.model_folder(folder)
            checkpoint = os.path.join(model_folder, "fold_1", "checkpoint_final.pth")
            plan_path = os.path.join(model_folder, "plans.json")
            for mode in ("missing", "malformed", "previous", "inherited"):
                if mode == "malformed":
                    with open(plan_path, "w", encoding="utf-8") as stream: stream.write("{")
                if mode in ("previous", "inherited"):
                    config = {"previous_stage": "3d_lowres"} if mode == "previous" else {"inherits_from": "base"}
                    with open(plan_path, "w", encoding="utf-8") as stream:
                        json.dump({"configurations": {"3d_cascade_fullres": config, "base": {"previous_stage": "3d_lowres"}}}, stream)
                with self.subTest(mode=mode), \
                     patch.object(knee_lib, "model_files_ready", return_value=True), \
                     patch.object(knee_lib, "CASCADE_CKPT", checkpoint), \
                     patch.object(knee_lib, "MODELS_DIR", folder), \
                     patch.object(knee_lib, "run_bounded", side_effect=AssertionError("predictor çalışmamalı")) as predict, \
                     patch.object(nib, "save", side_effect=AssertionError("girdi yazılmamalı")) as save, \
                     self.assertRaises(RuntimeError):
                    knee_lib.run_knee_inference(np.zeros(self.shape), (1, 1, 1))
                predict.assert_not_called()
                save.assert_not_called()

    def test_command_selects_expected_plans_and_worker_interpreter(self):
        with tempfile.TemporaryDirectory() as folder:
            model_folder = self.model_folder(folder)
            checkpoint = os.path.join(model_folder, "fold_1", "checkpoint_final.pth")
            with open(os.path.join(model_folder, "plans.json"), "w", encoding="utf-8") as stream:
                json.dump({"configurations": {"3d_cascade_fullres": {}}}, stream)
            commands = []
            original_guard = knee_lib.require_current_cascade_plan
            def guard_then_change_config(*args, **kwargs):
                original_guard(*args, **kwargs)
                # Model komutu, kontrolden sonra değişen global yerine kontrol
                # edilen yerel konfigürasyon snapshot'ını kullanmalı.
                knee_lib.CONFIG = "different_after_check"
            def predict(cmd, **kwargs):
                commands.append(cmd)
                self.assertEqual(kwargs["env"]["nnUNet_results"], folder)
                source = nib.load(os.path.join(cmd[cmd.index("-i") + 1], "case_0000.nii.gz"))
                output = nib.Nifti1Image(np.zeros(self.shape, dtype=np.uint8), source.affine)
                nib.save(output, os.path.join(cmd[cmd.index("-o") + 1], "case.nii.gz"))
                return types.SimpleNamespace(returncode=0, stdout="", stderr="")
            with patch.object(knee_lib, "model_files_ready", return_value=True), \
                 patch.object(knee_lib, "CASCADE_CKPT", checkpoint), \
                 patch.object(knee_lib, "MODELS_DIR", folder), \
                 patch.object(knee_lib, "CONFIG", "3d_cascade_fullres"), \
                 patch.object(knee_lib, "require_current_cascade_plan", side_effect=guard_then_change_config), \
                 patch.object(knee_lib, "_device", return_value="cpu"), \
                 patch.object(knee_lib, "run_bounded", side_effect=predict):
                knee_lib.run_knee_inference(np.zeros(self.shape), (3, 0.5, 0.75))
            cmd = commands[-1]
            args = cmd[3:]
            self.assertEqual(cmd[:2], [sys.executable, "-c"])
            self.assertIn("predict_entry_point()", cmd[2])
            self.assertEqual(args[args.index("-d") + 1], "Dataset500_KneeMRI")
            self.assertEqual(args[args.index("-p") + 1], "nnUNetResEncUNetMPlans")
            self.assertEqual(args[args.index("-tr") + 1], "nnUNetTrainer")
            self.assertEqual(args[args.index("-c") + 1], "3d_cascade_fullres")
            self.assertNotIn("-prev_stage_predictions", args)
            # Gerçek Python alt süreci ama tamamen sahte, yerel nnU-Net modülü:
            # PATH'te başka CLI bulunsa da worker yorumlayıcısını kullanır.
            package = os.path.join(folder, "nnunetv2", "inference")
            os.makedirs(package)
            for file in (os.path.join(folder, "nnunetv2", "__init__.py"), os.path.join(package, "__init__.py")):
                with open(file, "w", encoding="utf-8"): pass
            with open(os.path.join(package, "predict_from_raw_data.py"), "w", encoding="utf-8") as stream:
                stream.write("import json, sys\ndef predict_entry_point(): print(json.dumps(sys.argv[1:]))\n")
            fake_cli = os.path.join(folder, "nnUNetv2_predict")
            with open(fake_cli, "w", encoding="utf-8") as stream:
                stream.write("#!/bin/sh\nexit 47\n")
            os.chmod(fake_cli, 0o755)
            env = dict(os.environ, PYTHONPATH=folder, PATH=folder + os.pathsep + os.environ.get("PATH", ""))
            proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=10, check=True)
            self.assertEqual(json.loads(proc.stdout), cmd[3:])

    def test_worker_rejects_config_path_mismatch_before_predictor(self):
        with tempfile.TemporaryDirectory() as folder:
            model_folder = self.model_folder(folder)
            checkpoint = os.path.join(model_folder, "fold_1", "checkpoint_final.pth")
            with open(os.path.join(model_folder, "plans.json"), "w", encoding="utf-8") as stream:
                json.dump({"configurations": {"3d_cascade_fullres": {}, "other": {"previous_stage": "3d_lowres"}}}, stream)
            with patch.object(knee_lib, "model_files_ready", return_value=True), \
                 patch.object(knee_lib, "MODELS_DIR", folder), \
                 patch.object(knee_lib, "CASCADE_CKPT", checkpoint), \
                 patch.object(knee_lib, "CONFIG", "other"), \
                 patch.object(knee_lib, "run_bounded", side_effect=AssertionError("predictor çalışmamalı")) as predict, \
                 self.assertRaisesRegex(RuntimeError, "yolu ile komut"):
                knee_lib.run_knee_inference(np.zeros(self.shape), (1, 1, 1))
            predict.assert_not_called()

    def test_worker_nifti1_representation_boundaries(self):
        # Dosya formatı sınırları; bu değerlerin fiziksel makullüğü sınanmaz.
        shape = (4, 1, 32767)
        self.assertEqual(knee_expected_bytes(shape), 2 * np.prod(shape))
        image = nib.Nifti1Image(np.zeros(shape, dtype=np.uint8), np.diag([1.25, 0.5, 0.75, 1]))
        self.assertEqual(image.header.get_data_shape(), shape)
        validate_knee_spacing((1.25, 0.5, 0.75))
        np.testing.assert_allclose(image.header.get_zooms(), (1.25, 0.5, 0.75))
        for shape in ((4, 1, 32768), (32768, 1, 4)):
            with self.subTest(shape=shape), self.assertRaises(ValueError):
                knee_expected_bytes(shape)
        for spacing in (1e-50, 1e39):
            with self.subTest(spacing=spacing), self.assertRaises(ValueError):
                validate_knee_spacing((spacing, 1, 1))

    def test_matching_and_single_channel_headers(self):
        require_worker_model_grid(self.shape, self.affine, self.image())
        require_worker_model_grid(self.shape, self.affine, self.image(shape=(*self.shape, 1)))
        qform_only = self.image()
        qform_only.set_qform(self.affine, code=1)
        qform_only.set_sform(None, code=0)
        require_worker_model_grid(self.shape, self.affine, qform_only)
        tiny_shift = self.affine.copy(); tiny_shift[0, 3] = 0.005
        require_worker_model_grid(self.shape, self.affine, self.image(tiny_shift))

    def test_same_shape_wrong_affine_rejected(self):
        shifted = self.affine.copy(); shifted[0, 3] = 1.0
        flipped = self.affine.copy(); flipped[1, 1] *= -1
        for affine in (shifted, flipped):
            with self.subTest(affine=affine), self.assertRaisesRegex(RuntimeError, "ızgarası"):
                require_worker_model_grid(self.shape, self.affine, self.image(affine))

    def test_missing_conflicting_forms_and_units_rejected(self):
        missing = self.image(); missing.set_qform(None, code=0); missing.set_sform(None, code=0)
        conflict = self.image(); conflict.set_qform(self.affine, code=1)
        shifted = self.affine.copy(); shifted[0, 3] = 1
        conflict.set_sform(shifted, code=1)
        wrong_codes = self.image(); wrong_codes.set_qform(self.affine, code=1); wrong_codes.set_sform(self.affine, code=2)
        wrong_units = self.image(); wrong_units.header.set_xyzt_units("meter")
        wrong_shape = self.image(shape=(9, 6, 4))
        for output in (missing, conflict, wrong_codes, wrong_units, wrong_shape, self.image(shape=(*self.shape, 2))):
            with self.subTest(shape=output.shape), self.assertRaisesRegex(RuntimeError, "ızgarası"):
                require_worker_model_grid(self.shape, self.affine, output)

    def test_header_guard_does_not_read_data(self):
        image = self.image()
        class HeaderOnly:
            shape = image.shape
            header = image.header
            get_qform = image.get_qform
            get_sform = image.get_sform
            @property
            def dataobj(self):
                raise AssertionError("başlık denetimi pikselleri okumamalı")
        require_worker_model_grid(self.shape, self.affine, HeaderOnly())

    def run_fake_inference(self, mode):
        volume = np.zeros(self.shape, dtype=np.float32)
        def predict(cmd, **_kwargs):
            source = nib.load(os.path.join(cmd[cmd.index("-i") + 1], "case_0000.nii.gz"))
            labels = np.zeros((*self.shape, 1) if mode == "4d" else self.shape, dtype=np.uint8)
            labels[1, 2, 3] = 7
            affine = source.affine.copy()
            if mode == "shift": affine[0, 3] += 1
            if mode == "flip": affine[1, 1] *= -1
            output = nib.Nifti1Image(labels, affine)
            if mode == "conflict":
                output.set_qform(source.affine, code=1)
                wrong = source.affine.copy(); wrong[0, 3] = 1
                output.set_sform(wrong, code=1)
            if mode == "missing": output.set_qform(None, code=0); output.set_sform(None, code=0)
            nib.save(output, os.path.join(cmd[cmd.index("-o") + 1], "case.nii.gz"))
            return types.SimpleNamespace(returncode=0, stdout="", stderr="")
        with patch.object(knee_lib, "model_files_ready", return_value=True), \
             patch.object(knee_lib, "require_current_cascade_plan"), \
             patch.object(knee_lib, "_device", return_value="cpu"), \
             patch.object(knee_lib.subprocess, "Popen", side_effect=AssertionError("gerçek model açılmamalı")), \
             patch.object(knee_lib, "run_bounded", side_effect=predict):
            return knee_lib.run_knee_inference(volume, (3.0, 0.5, 0.75))

    def test_inference_rejects_invalid_saved_input_before_predicting(self):
        volume = np.zeros(self.shape, dtype=np.float32)
        original_save = nib.save

        def save_with_shift(image, path):
            affine = image.affine.copy(); affine[0, 3] += 1
            original_save(nib.Nifti1Image(np.asanyarray(image.dataobj), affine), path)

        for mode, spacing in (("shifted", (3.0, 0.5, 0.75)),
                              ("ill-conditioned", (1e-45, 1, 1)),
                              ("precision-loss", (1_000_000.03, 0.5, 0.75))):
            with self.subTest(mode=mode), \
                 patch.object(knee_lib, "model_files_ready", return_value=True), \
             patch.object(knee_lib, "require_current_cascade_plan"), \
                 patch.object(knee_lib, "run_bounded", side_effect=AssertionError("predictor çalışmamalı")) as predict, \
                 patch.object(nib, "save", side_effect=save_with_shift if mode == "shifted" else original_save), \
                 self.assertRaisesRegex(RuntimeError, "girdi NIfTI ızgarası"):
                knee_lib.run_knee_inference(volume, spacing)
            predict.assert_not_called()

    def test_inference_path_accepts_matching_and_singleton(self):
        for mode in ("ok", "4d"):
            with self.subTest(mode=mode):
                result = self.run_fake_inference(mode)
                self.assertEqual(tuple(result["dims"]), self.shape)
                self.assertEqual(np.frombuffer(result["labels"], dtype=np.uint8).reshape(self.shape)[1, 2, 3], 7)

    def test_inference_path_rejects_invalid_output_before_return(self):
        for mode in ("shift", "flip", "conflict", "missing"):
            with self.subTest(mode=mode), self.assertRaisesRegex(RuntimeError, "ızgarası"):
                self.run_fake_inference(mode)


if __name__ == "__main__":
    unittest.main()
