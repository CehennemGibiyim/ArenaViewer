"""Gerçek sentetik alt süreçler; model veya klinik doğrulama değildir."""
import os
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

from knee_process import run_bounded


class KneeProcessTest(unittest.TestCase):
    def run_child(self, source, timeout=10, limit=4096):
        return run_bounded([sys.executable, "-u", "-c", source], env=os.environ.copy(),
                           timeout=timeout, tail_bytes=limit)

    def test_large_both_streams_are_drained_and_tails_kept(self):
        source = (
            "import os,sys\n"
            "for _ in range(256):\n"
            " os.write(1,b'a'*16384);os.write(2,b'b'*16384)\n"
            "os.write(1,b'STDOUT_END');os.write(2,b'STDERR_END');sys.exit(7)\n"
        )
        result = self.run_child(source)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(len(result.stdout), 4096)
        self.assertEqual(len(result.stderr), 4096)
        self.assertTrue(result.stdout.endswith("STDOUT_END"))
        self.assertTrue(result.stderr.endswith("STDERR_END"))

    def test_invalid_utf8_and_silent_success(self):
        result = self.run_child("import os;os.write(2,b'\\xfflast')")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "\ufffdlast")

    def test_timeout_terminates_direct_child(self):
        started = time.monotonic()
        spawned = []
        original_popen = subprocess.Popen
        def observe_popen(*args, **kwargs):
            child = original_popen(*args, **kwargs)
            spawned.append(child)
            return child
        with patch("knee_process.subprocess.Popen", side_effect=observe_popen):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.run_child("import time;time.sleep(10)", timeout=0.2)
        self.assertEqual(len(spawned), 1)
        self.assertIsNotNone(spawned[0].poll(), "doğrudan çocuk sonlandırılmış olmalı")
        self.assertLess(time.monotonic() - started, 5)

    def test_reject_bad_tail_limit_without_starting_process(self):
        for limit in (0, -1, True, 1.5):
            with self.subTest(limit=limit), self.assertRaises(ValueError):
                self.run_child("raise Exception('must not start')", limit=limit)


if __name__ == "__main__":
    unittest.main()
