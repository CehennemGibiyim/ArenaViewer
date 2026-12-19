"""Sentetik sınır/işçi HTTP testleri; gerçek model veya klinik doğrulama değil."""
import gzip
import http.client
import importlib
import json
import sys
import threading
import time
import types
import unittest
from unittest.mock import patch
from knee_request import decode_knee_body, knee_expected_bytes, knee_max_encoded_bytes, validate_knee_spacing


class KneeRequestTest(unittest.TestCase):
    def test_gzip_raw_and_oversized_decoded(self):
        expected = knee_expected_bytes((4, 2, 3))
        raw = b"\x00\x01" * (expected // 2)
        self.assertEqual(decode_knee_body(gzip.compress(raw), expected), raw)
        self.assertEqual(decode_knee_body(raw, expected), raw)
        with self.assertRaises(ValueError):
            decode_knee_body(gzip.compress(bytes(1_000_000)), expected)
        with self.assertRaises(ValueError):
            decode_knee_body(b"\x00" * (knee_max_encoded_bytes(expected) + 1), expected)
        with self.assertRaises(ValueError):
            decode_knee_body(gzip.compress(raw)[:-2], expected)
        with self.assertRaises(ValueError):
            decode_knee_body(gzip.compress(raw) + gzip.compress(b"x"), expected)
        with self.assertRaises(ValueError):
            decode_knee_body(b"\x1f\x8b" + bytes(expected - 2), expected)

    def test_shape_validation(self):
        for dims in ((0, 1, 1), (3, 1, 1), (4, -1, 2), (True, 1, 1), (4, 1), (4, 40000, 40000)):
            with self.subTest(dims=dims), self.assertRaises(ValueError):
                knee_expected_bytes(dims)

    def test_spacing_validation(self):
        validate_knee_spacing((1.2, 0.5, 3.0))
        for spacing in ((0, 1, 1), (-1, 1, 1), (float("nan"), 1, 1),
                        (float("inf"), 1, 1), (1, 1), (1, 1, 1, 1)):
            with self.subTest(spacing=spacing), self.assertRaises(ValueError):
                validate_knee_spacing(spacing)

    def test_http_path_with_fake_model(self):
        class FakeArray:
            def reshape(self, *args): return self
            def astype(self, *_args): return self
        numpy = types.ModuleType("numpy")
        numpy.frombuffer = lambda *_args, **_kwargs: FakeArray()
        numpy.float32 = object()
        modules = {name: types.ModuleType(name) for name in ("model_lib", "brain_lib", "cxr_lib", "knee_lib")}
        modules["numpy"] = numpy
        calls = []
        def inference(*_args):
            calls.append(True)
            return {"labels": bytes(24), "dims": [4, 2, 3], "elapsedMs": 1, "model": "synthetic"}
        modules["knee_lib"].run_knee_inference = inference
        with patch.dict(sys.modules, modules):
            sys.modules.pop("server", None)
            server = importlib.import_module("server")
            httpd = server.WorkerHTTPServer(("127.0.0.1", 0), server.Handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                def post(data, dims="4,2,3", spacing="1,1,1"):
                    conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                    conn.request("POST", f"/infer?dims={dims}&spacing={spacing}&protocol=knee", data)
                    response = conn.getresponse()
                    status, body = response.status, response.read()
                    conn.close()
                    return status, body
                status, body = post(gzip.compress(bytes(48)))
                self.assertEqual(status, 200)
                self.assertEqual(gzip.decompress(body), bytes(24))
                self.assertEqual(post(bytes(48))[0], 200, "eski ham int16 girdisi korunur")
                status, body = post(gzip.compress(bytes(1_000_000)))
                self.assertEqual(status, 400)
                self.assertIn("boyutu", json.loads(body)["error"])
                conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                conn.request("POST", "/infer?dims=0,2,3&spacing=1,1,1&protocol=knee", bytes(48), {"Connection": "keep-alive"})
                rejected = conn.getresponse()
                self.assertEqual(rejected.status, 400)
                self.assertEqual(rejected.getheader("Connection"), "close")
                rejected.read(); conn.close()
                # İşçi tüm gövdeyi beklemeden geçersiz aralığı reddedip bağlantıyı kapatır.
                conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                conn.putrequest("POST", "/infer?dims=4,2,3&spacing=0,1,1&protocol=knee")
                conn.putheader("Content-Length", "48")
                conn.endheaders()
                rejected = conn.getresponse()
                self.assertEqual(rejected.status, 400)
                self.assertEqual(rejected.getheader("Connection"), "close")
                rejected.read(); conn.close()
                for invalid_spacing in ("0,1,1", "-1,1,1", "nan,1,1", "inf,1,1", "1e-999,1,1"):
                    with self.subTest(spacing=invalid_spacing):
                        status, body = post(bytes(48), spacing=invalid_spacing)
                        self.assertEqual(status, 400)
                        self.assertIn("aralık", json.loads(body)["error"])
                # Süre yalnız sentetik testte kısaltılır; sürekli küçük parça
                # göndermek toplam deadline'ı sıfırlamamalıdır.
                with patch.object(server, "KNEE_BODY_TIMEOUT_SECONDS", 1.0):
                    for trickle in (False, True):
                        with self.subTest(trickle=trickle):
                            conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                            conn.putrequest("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee")
                            conn.putheader("Content-Length", "48")
                            conn.endheaders()
                            if trickle:
                                for i in range(7):
                                    if i:
                                        time.sleep(0.12)
                                    conn.send(b"x")
                                # Son parça üzerinden bir tam idle süresi geçmeden
                                # yanıt gelmeli: süre her parçada sıfırlanmamalı.
                                conn.sock.settimeout(0.65)
                            rejected = conn.getresponse()
                            self.assertEqual(rejected.status, 408)
                            self.assertEqual(rejected.getheader("Connection"), "close")
                            rejected.read(); conn.close()
                # Başarılı parça parça yükleme ve aynı bağlantının yeniden
                # kullanımı, soket zaman aşımının geri alındığını sınar.
                with patch.object(server, "KNEE_BODY_TIMEOUT_SECONDS", 1.0):
                    conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
                    conn.putrequest("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee")
                    conn.putheader("Content-Length", "48")
                    conn.endheaders()
                    for _ in range(6):
                        conn.send(bytes(8))
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(gzip.decompress(response.read()), bytes(24))
                    conn.request("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee", bytes(48))
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    response.read(); conn.close()
                self.assertEqual(post(gzip.compress(bytes(48))[:-2])[0], 400)
                self.assertEqual(post(bytes(knee_max_encoded_bytes(48) + 1))[0], 400)
                self.assertEqual(len(calls), 4, "reddedilen girdiler model fonksiyonuna ulaşmaz")
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=3)
                sys.modules.pop("server", None)


if __name__ == "__main__":
    unittest.main()
