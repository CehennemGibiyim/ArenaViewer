"""Sentetik yerel dağıtım meta verisi; gerçek nnU-Net çalıştırılmaz."""
import contextlib
from importlib import metadata
import io
import json
import unittest
from unittest.mock import patch

import knee_runtime_info as runtime


class KneeRuntimeInfoTest(unittest.TestCase):
    def test_versions_and_missing_metadata(self):
        def version(name):
            if name == "torch":
                raise metadata.PackageNotFoundError(name)
            return "2.4.2+synthetic"
        with patch.object(runtime.metadata, "version", side_effect=version) as probe:
            result = runtime.runtime_observation()
        self.assertEqual(probe.call_count, len(runtime.DISTRIBUTIONS))
        self.assertIsNone(result["distributions"]["torch"])
        self.assertEqual(result["distributions"]["nnunetv2"], "2.4.2+synthetic")
        self.assertEqual(result["kind"], "local-metadata-observation-not-verification")

    def test_invalid_metadata_no_partial_or_sensitive_output(self):
        for error in (ValueError("/private/path"), OSError("/private/path")):
            stdout, stderr = io.StringIO(), io.StringIO()
            with self.subTest(error=error), patch.object(runtime.metadata, "version", side_effect=error), \
                 contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                self.assertEqual(runtime.main(), 1)
            self.assertEqual(stdout.getvalue(), "")
            self.assertNotIn("/private/path", stderr.getvalue())
        with patch.object(runtime.metadata, "version", return_value="invalid /private/path"):
            with self.assertRaises(ValueError):
                runtime.runtime_observation()

    def test_success_produces_parseable_json(self):
        stdout = io.StringIO()
        with patch.object(runtime.metadata, "version", return_value="1.2.3"), contextlib.redirect_stdout(stdout):
            self.assertEqual(runtime.main(), 0)
        result = json.loads(stdout.getvalue())
        self.assertEqual(set(result["distributions"]), set(runtime.DISTRIBUTIONS))


if __name__ == "__main__":
    unittest.main()
