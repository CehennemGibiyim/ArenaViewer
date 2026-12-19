"""Yalnız sentetik dosya hazırlık testleri; gerçek model veya bütünlük testi yok."""
import os
import tempfile
import unittest
from unittest.mock import patch

from knee_model_files import nonempty_regular_file


class KneeModelFilesTest(unittest.TestCase):
    def test_regular_empty_missing_and_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "checkpoint.pth")
            self.assertFalse(nonempty_regular_file(path))
            self.assertFalse(nonempty_regular_file(folder))
            with open(path, "wb"):
                pass
            self.assertFalse(nonempty_regular_file(path))
            with open(path, "wb") as stream:
                stream.write(b"fake")
            self.assertTrue(nonempty_regular_file(path))
            # Bu dosya geçerli bir model değildir; pozitif sonuç yalnız boyutu
            # ve dosya türünü bildirir, içerik/bütünlük kanıtı değildir.

    def test_stat_errors_fail_closed(self):
        with patch("knee_model_files.os.stat", side_effect=PermissionError("sentetik")):
            self.assertFalse(nonempty_regular_file("unused"))


if __name__ == "__main__":
    unittest.main()
