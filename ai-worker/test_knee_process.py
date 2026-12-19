"""Gerçek sentetik alt süreçler; model veya klinik doğrulama değildir."""
import os
import signal
import subprocess
import sys
import time
import tempfile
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

    @unittest.skipUnless(os.name == "posix", "POSIX sinyal geri dönüş testi")
    def test_group_signal_failure_falls_back_to_direct_child(self):
        spawned = []
        original_popen = subprocess.Popen
        def observe_popen(*args, **kwargs):
            child = original_popen(*args, **kwargs)
            spawned.append(child)
            return child
        with patch("knee_process.subprocess.Popen", side_effect=observe_popen), \
             patch("knee_process.os.killpg", side_effect=PermissionError("sentetik sinyal hatası")) as kill_group:
            with self.assertRaises(subprocess.TimeoutExpired):
                self.run_child("import time;time.sleep(10)", timeout=0.2)
        self.assertEqual(len(spawned), 1)
        kill_group.assert_called_once_with(spawned[0].pid, signal.SIGKILL)
        self.assertIsNotNone(spawned[0].poll(), "grup sinyali başarısız olsa da doğrudan çocuk bitmeli")

    @unittest.skipUnless(os.name == "posix", "POSIX süreç grubu testi")
    def test_process_group_is_separate_from_worker(self):
        result = self.run_child("import os;print(os.getpid(),os.getpgrp(),os.getsid(0))")
        pid, group, session = map(int, result.stdout.split())
        self.assertEqual((group, session), (pid, pid))
        self.assertNotEqual(group, os.getpgrp())

    @unittest.skipUnless(os.name == "posix", "POSIX süreç grubu testi")
    def test_timeout_kills_descendant_in_same_process_group(self):
        import fcntl
        with tempfile.TemporaryDirectory(prefix="knee-process-test-") as directory:
            lock_path = os.path.join(directory, "held.lock")
            ready_path = os.path.join(directory, "ready")
            child_code = (
                "import fcntl,os,sys,time\n"
                "f=open(sys.argv[1], 'w');fcntl.flock(f,fcntl.LOCK_EX)\n"
                "open(sys.argv[2],'w').write(str(os.getpid()))\n"
                "time.sleep(60)\n"
            )
            parent_code = (
                "import subprocess,sys,time\n"
                "subprocess.Popen([sys.executable,'-u','-c',sys.argv[1],sys.argv[2],sys.argv[3]])\n"
                "time.sleep(60)\n"
            )
            spawned = []
            original_popen = subprocess.Popen
            def observe_popen(*args, **kwargs):
                parent = original_popen(*args, **kwargs)
                spawned.append(parent)
                until = time.monotonic() + 5
                while not os.path.exists(ready_path) and time.monotonic() < until:
                    time.sleep(0.01)
                if not os.path.exists(ready_path):
                    os.killpg(parent.pid, signal.SIGKILL)
                    parent.wait()
                    raise AssertionError("sentetik torun başlamadı")
                return parent
            cleanup_needed = True
            try:
                with patch("knee_process.subprocess.Popen", side_effect=observe_popen):
                    with self.assertRaises(subprocess.TimeoutExpired):
                        run_bounded([sys.executable, "-u", "-c", parent_code, child_code, lock_path, ready_path],
                                    env=os.environ.copy(), timeout=0.3)
                # Kalan/kilit tutan torun var mı? PID/zombi durumundan bağımsız
                # olarak gerçek OS dosya kilidinin bırakılmasını doğrular.
                with open(lock_path, "r") as lock_file:
                    fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    fcntl.flock(lock_file, fcntl.LOCK_UN)
                cleanup_needed = False
            finally:
                # Test başarısız olursa yalnız bu testin izole grubunu temizle.
                if spawned and cleanup_needed:
                    try:
                        os.killpg(spawned[0].pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_reject_bad_tail_limit_without_starting_process(self):
        for limit in (0, -1, True, 1.5):
            with self.subTest(limit=limit), self.assertRaises(ValueError):
                self.run_child("raise Exception('must not start')", limit=limit)


if __name__ == "__main__":
    unittest.main()
