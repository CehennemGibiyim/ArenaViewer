"""Sahte model dosyası durumu ve gerçek yerel HTTP; gerçek model testi değildir."""
import contextlib
import http.client
import importlib
import io
import json
import sys
import threading
import types
import unittest
from unittest.mock import patch


def stub_modules():
    modules = {name: types.ModuleType(name) for name in ("numpy", "model_lib", "brain_lib", "cxr_lib", "knee_lib")}
    modules["model_lib"].model_ready = lambda: False
    modules["model_lib"]._state = {"inferer": None}
    modules["model_lib"].ROI_SIZE = (1, 2, 3)
    modules["model_lib"].MODEL_PATH = "synthetic-model"
    modules["brain_lib"].model_files_ready = lambda: False
    modules["brain_lib"]._state = {"model": None}
    modules["brain_lib"].CACHE_DIR = "synthetic-brain"
    modules["cxr_lib"].model_ready = lambda: False
    modules["cxr_lib"].model_path = lambda: "synthetic-cxr"
    modules["cxr_lib"].STATE = {"session": None}
    modules["knee_lib"].model_files_ready = lambda: True
    modules["knee_lib"].LOWRES_CKPT = "synthetic-knee"
    return modules


class KneeHealthTest(unittest.TestCase):
    def test_health_reports_checkpoint_only_not_inference_readiness(self):
        modules = stub_modules()
        with patch.dict(sys.modules, modules):
            sys.modules.pop("server", None)
            server = importlib.import_module("server")
            httpd = server.WorkerHTTPServer(("127.0.0.1", 0), server.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                for file_state in (True, False):
                    with self.subTest(file_state=file_state), \
                         patch.object(modules["knee_lib"], "model_files_ready", return_value=file_state):
                        conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                        conn.request("GET", "/health")
                        response = conn.getresponse()
                        data = json.loads(response.read())
                        conn.close()
                        self.assertEqual(response.status, 200)
                        self.assertIs(data["knee"]["modelFile"], file_state)
                        self.assertIs(data["knee"]["modelLoaded"], False)
                        self.assertIn("yalnız iki", data["knee"]["note"])
                        self.assertIn("çıkarım uyumluluğu doğrulanmaz", data["knee"]["note"])
            finally:
                httpd.shutdown(); httpd.server_close(); thread.join(timeout=3)
                sys.modules.pop("server", None)

    def test_startup_does_not_claim_checkpoint_files_prove_model_ready(self):
        modules = stub_modules()
        with patch.dict(sys.modules, modules):
            sys.modules.pop("server", None)
            server = importlib.import_module("server")
            output = io.StringIO()
            fake_server = types.SimpleNamespace(serve_forever=lambda: None)
            try:
                with patch.object(server, "WorkerHTTPServer", return_value=fake_server), contextlib.redirect_stdout(output):
                    server.main()
                self.assertIn("checkpoint dosyaları var", output.getvalue())
                self.assertIn("çalışabilirliği doğrulanmadı", output.getvalue())
                self.assertNotIn("Diz MR (nnU-Net) modeli hazır", output.getvalue())
            finally:
                sys.modules.pop("server", None)


if __name__ == "__main__":
    unittest.main()
