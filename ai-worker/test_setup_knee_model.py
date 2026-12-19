"""Çevrimdışı kurulum sözleşmesi testi; gerçek model indirme/doğrulama yok."""
import contextlib
import io
import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import setup_knee_model as setup


class SetupKneeTest(unittest.TestCase):
    def test_revision_and_missing_files(self):
        calls = []
        fake = types.ModuleType("huggingface_hub")
        fake.snapshot_download = lambda **kwargs: calls.append(kwargs)
        with tempfile.TemporaryDirectory() as folder:
            paths = [os.path.join(folder, "low.pth"), os.path.join(folder, "cascade.pth")]
            with patch.dict(sys.modules, {"huggingface_hub": fake}), \
                 patch.object(setup, "CACHE_DIR", folder), \
                 patch.object(setup, "EXPECTED_CKPTS", paths), \
                 contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(setup.main(), 1)
                with open(paths[0], "wb") as checkpoint:
                    checkpoint.write(b"synthetic, not a real model")
                self.assertEqual(setup.main(), 1)
                with open(paths[1], "wb"):
                    pass
                self.assertEqual(setup.main(), 1, "boş checkpoint başarı sayılmaz")
                with open(paths[1], "wb") as checkpoint:
                    checkpoint.write(b"synthetic, not a real model")
                self.assertEqual(setup.main(), 0)
        self.assertEqual(len(calls), 4)
        for call in calls:
            self.assertEqual(call["repo_id"], "aagatti/nnunet_knee")
            self.assertEqual(call["revision"], "6ccfbd6c5756c8f203f8f0170305cfb0d7bb3221")
            self.assertEqual(call["allow_patterns"], setup.ALLOW_PATTERNS)

    def test_download_failure_is_not_reported_as_success(self):
        fake = types.ModuleType("huggingface_hub")

        def fail_download(**_kwargs):
            raise OSError("synthetic download failure")

        fake.snapshot_download = fail_download
        with tempfile.TemporaryDirectory() as folder:
            paths = [os.path.join(folder, "low.pth"), os.path.join(folder, "cascade.pth")]
            # Önceden mevcut dosyalar indirme hatasını başarıya çevirmemeli.
            for path in paths:
                with open(path, "wb") as checkpoint:
                    checkpoint.write(b"old synthetic file")
            output = io.StringIO()
            with patch.dict(sys.modules, {"huggingface_hub": fake}), \
                 patch.object(setup, "CACHE_DIR", folder), \
                 patch.object(setup, "EXPECTED_CKPTS", paths), \
                 contextlib.redirect_stdout(output), self.assertRaises(OSError):
                setup.main()
            self.assertNotIn("Kurulum tamam", output.getvalue())


if __name__ == "__main__":
    unittest.main()
