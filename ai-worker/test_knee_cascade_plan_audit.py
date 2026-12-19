"""Sentetik plan incelemesi; gerçek ağırlık, model veya klinik test yok."""
import contextlib
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import knee_cascade_plan_audit as audit
import setup_knee_model as setup


class CascadePlanAuditTest(unittest.TestCase):
    def read(self, raw):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "plans.json")
            with open(path, "wb") as stream:
                stream.write(raw)
            return audit.inspect_plan_file(path)

    def test_direct_and_inherited_previous_stage(self):
        for configs in (
            {"3d_cascade_fullres": {"previous_stage": "3d_lowres"}},
            {"3d_cascade_fullres": {"inherits_from": "base"}, "base": {"previous_stage": "3d_lowres"}},
        ):
            result = self.read(json.dumps({"configurations": configs}).encode())
            self.assertEqual(result["declared_previous_stage"], "3d_lowres")
            self.assertEqual(result["assessment"], "declared-stage-not-supplied")
            self.assertFalse(result["current_worker_passes_previous_stage"])

    def test_absence_or_explicit_null_do_not_claim_compatibility(self):
        for child in ({}, {"previous_stage": None, "inherits_from": "base"}):
            configs = {"3d_cascade_fullres": child, "base": {"previous_stage": "3d_lowres"}}
            result = self.read(json.dumps({"configurations": configs}).encode())
            self.assertIsNone(result["declared_previous_stage"])
            self.assertEqual(result["assessment"], "compatibility-undetermined")

    def test_rejects_unknown_malformed_and_duplicate(self):
        for raw in (b"", b"{}", b"not json", b'{"configurations":{},"configurations":{}}',
                    b'{"configurations":{"3d_cascade_fullres":{"previous_stage":"../x"}}}',
                    b'{"configurations":{"3d_cascade_fullres":{"inherits_from":"missing"}}}',
                    b'{"configurations":{"3d_cascade_fullres":{"inherits_from":"3d_cascade_fullres"}}}',
                    b'{"configurations":{"3d_cascade_fullres":{}},"x":NaN}',
                    b"x" * (audit.MAX_PLAN_BYTES + 1)):
            with self.subTest(raw=raw[:70]), self.assertRaises(ValueError):
                self.read(raw)

    def test_main_reads_expected_local_cascade_plan(self):
        with tempfile.TemporaryDirectory() as folder:
            fold = os.path.join(folder, "fold_1")
            os.mkdir(fold)
            with open(os.path.join(folder, "plans.json"), "w", encoding="utf-8") as stream:
                json.dump({"configurations": {"3d_cascade_fullres": {"previous_stage": "3d_lowres"}}}, stream)
            out = io.StringIO()
            with patch.object(setup, "EXPECTED_CKPTS", ["unused", os.path.join(fold, "checkpoint")]), \
                 contextlib.redirect_stdout(out):
                self.assertEqual(audit.main(), 0)
            self.assertEqual(json.loads(out.getvalue())["assessment"], "declared-stage-not-supplied")
            self.assertNotIn(folder, out.getvalue())

    def test_worker_gate_rejects_missing_invalid_and_previous_stage(self):
        with tempfile.TemporaryDirectory() as folder:
            checkpoint = os.path.join(folder, "fold_1", "checkpoint.pth")
            plans = os.path.join(folder, "plans.json")
            with self.assertRaisesRegex(RuntimeError, "planı okunamadı"):
                audit.require_current_cascade_plan(checkpoint)
            for config in ({"previous_stage": "3d_lowres"}, {"inherits_from": "base"}):
                with open(plans, "w", encoding="utf-8") as stream:
                    json.dump({"configurations": {"3d_cascade_fullres": config, "base": {"previous_stage": "3d_lowres"}}}, stream)
                with self.assertRaisesRegex(RuntimeError, "önceki aşama"):
                    audit.require_current_cascade_plan(checkpoint)
            with open(plans, "w", encoding="utf-8") as stream:
                json.dump({"configurations": {"3d_cascade_fullres": {}}}, stream)
            audit.require_current_cascade_plan(checkpoint)  # uyumluluk kanıtı değil

    def test_inheritance_chain_limit(self):
        configs = {"3d_cascade_fullres": {"inherits_from": "stage0"}}
        for i in range(audit.MAX_CONFIG_CHAIN):
            configs[f"stage{i}"] = {"inherits_from": f"stage{i + 1}"}
        with self.assertRaisesRegex(ValueError, "çok uzun"):
            audit.previous_stage_from_plans({"configurations": configs})

    def test_main_missing_file_has_no_partial_or_local_path_output(self):
        out, err = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as folder, \
             patch.object(setup, "EXPECTED_CKPTS", ["unused", os.path.join(folder, "fold_1", "checkpoint")]), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(audit.main(), 1)
            self.assertEqual(out.getvalue(), "")
            self.assertNotIn(folder, err.getvalue())


if __name__ == "__main__":
    unittest.main()
