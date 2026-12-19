"""Sahte dosya parmak izleri; gerçek model veya bağımsız doğrulama yok."""
import contextlib
import hashlib
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import knee_model_fingerprint as fingerprint


class KneeFingerprintTest(unittest.TestCase):
    def test_streamed_hash_and_no_local_paths_in_output(self):
        with tempfile.TemporaryDirectory() as folder:
            paths = [os.path.join(folder, "a"), os.path.join(folder, "b")]
            contents = [b"a" * (fingerprint.CHUNK_BYTES + 7), b"synthetic"]
            for path, content in zip(paths, contents):
                with open(path, "wb") as stream:
                    stream.write(content)
            out = io.StringIO()
            with patch.object(fingerprint, "EXPECTED_CKPTS", paths), contextlib.redirect_stdout(out):
                self.assertEqual(fingerprint.main(), 0)
            result = json.loads(out.getvalue())
            self.assertEqual(result["kind"], "local-observation-not-verification")
            self.assertNotIn(folder, out.getvalue())
            for key, content in zip(("lowres", "cascade_fullres"), contents):
                self.assertEqual(result["checkpoints"][key], {
                    "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest(),
                })

    def test_missing_empty_directory_and_failure_do_not_emit_partial_results(self):
        with tempfile.TemporaryDirectory() as folder:
            good, bad = os.path.join(folder, "good"), os.path.join(folder, "bad")
            with open(good, "wb") as stream: stream.write(b"fake")
            for second in (bad, folder):
                out, err = io.StringIO(), io.StringIO()
                with patch.object(fingerprint, "EXPECTED_CKPTS", [good, second]), \
                     contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    self.assertEqual(fingerprint.main(), 1)
                self.assertEqual(out.getvalue(), "")
                self.assertNotIn(folder, err.getvalue())
            with open(bad, "wb"): pass
            with self.assertRaises(ValueError): fingerprint.local_fingerprints([good, bad])
            with self.assertRaises(ValueError): fingerprint.local_fingerprints([good])

    def test_rejects_growing_file_during_hash(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "checkpoint")
            with open(path, "wb") as stream: stream.write(b"synthetic")
            original_sha256 = fingerprint.hashlib.sha256
            class GrowingDigest:
                def __init__(self):
                    self.digest = original_sha256()
                def update(self, data):
                    self.digest.update(data)
                    with open(path, "ab") as stream: stream.write(b"extra")
                def hexdigest(self): return self.digest.hexdigest()
            with patch.object(fingerprint.hashlib, "sha256", side_effect=GrowingDigest):
                with self.assertRaisesRegex(ValueError, "değişti"):
                    fingerprint.fingerprint_file(path)

    def test_detects_changed_file_metadata(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "checkpoint")
            with open(path, "wb") as stream: stream.write(b"synthetic")
            actual = fingerprint._identity
            count = 0
            def changed(info):
                nonlocal count
                count += 1
                return actual(info) if count == 1 else (*actual(info), "changed")
            with patch.object(fingerprint, "_identity", side_effect=changed):
                with self.assertRaisesRegex(ValueError, "değişti"):
                    fingerprint.fingerprint_file(path)


if __name__ == "__main__":
    unittest.main()
