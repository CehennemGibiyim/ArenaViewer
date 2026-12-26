"""Sentetik sınır/işçi HTTP testleri; gerçek model veya klinik doğrulama değil."""
import gzip
import http.client
import importlib
import json
import socket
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
        for dims in ((0, 1, 1), (3, 1, 1), (4, -1, 2), (True, 1, 1), (4, 1), (4, 40000, 40000), (4, 1, 32768), (32768, 1, 4)):
            with self.subTest(dims=dims), self.assertRaises(ValueError):
                knee_expected_bytes(dims)

    def test_spacing_validation(self):
        validate_knee_spacing((1.2, 0.5, 3.0))
        self.assertEqual(knee_expected_bytes((4, 1, 32767)), 4 * 32767 * 2)
        validate_knee_spacing((1e-45, 1, 1))
        for spacing in ((0, 1, 1), (-1, 1, 1), (float("nan"), 1, 1),
                        (float("inf"), 1, 1), (1e-50, 1, 1), (1e39, 1, 1),
                        (1, 1), (1, 1, 1, 1)):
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
                    conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                    conn.request("POST", f"/infer?dims={dims}&spacing={spacing}&protocol=knee", data)
                    response = conn.getresponse()
                    status, body = response.status, response.read()
                    conn.close()
                    return status, body
                status, body = post(gzip.compress(bytes(48)))
                self.assertEqual(status, 200)
                self.assertEqual(gzip.decompress(body), bytes(24))
                self.assertEqual(post(bytes(48))[0], 200, "eski ham int16 girdisi korunur")
                # İlk gövde okunurken ikinci istek, gövdesini göndermeden
                # 503 alır; slot ilk isteğin bitmesiyle tekrar kullanılabilir.
                reading = threading.Event()
                original_read = server.read_knee_body
                def observe_read(*args):
                    reading.set()
                    return original_read(*args)
                with patch.object(server, "read_knee_body", observe_read):
                    first = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                    first.putrequest("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee")
                    first.putheader("Content-Length", "48")
                    first.endheaders()
                    self.assertTrue(reading.wait(30), "ilk istek gövde okumasına başlamalı")
                    second = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                    second.putrequest("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee")
                    second.putheader("Content-Length", "48")
                    second.endheaders()
                    busy = second.getresponse()
                    self.assertEqual(busy.status, 503)
                    self.assertEqual(busy.getheader("Connection"), "close")
                    self.assertIn("meşgul", json.loads(busy.read())["error"])
                    second.close()
                    first.send(bytes(48))
                    response = first.getresponse()
                    self.assertEqual(response.status, 200)
                    response.read(); first.close()
                self.assertEqual(post(bytes(48))[0], 200, "tamamlanan isteğin slotu bırakılmalı")

                # Model çalışırken de sonraki istek gövdeyi okuyarak beklemez.
                model_started, model_release = threading.Event(), threading.Event()
                def blocked_inference(*args):
                    calls.append(True)
                    model_started.set()
                    if not model_release.wait(60):
                        raise RuntimeError("sentetik model bekleme süresi doldu")
                    return {"labels": bytes(24), "dims": [4, 2, 3], "elapsedMs": 1, "model": "synthetic"}
                result = []
                def run_first():
                    try:
                        result.append(post(bytes(48))[0])
                    except Exception as exc:  # test thread'i istisnayı ana thread'e taşır
                        result.append(exc)
                with patch.object(modules["knee_lib"], "run_knee_inference", blocked_inference):
                    first_thread = threading.Thread(target=run_first)
                    first_thread.start()
                    try:
                        self.assertTrue(model_started.wait(30))
                        self.assertEqual(post(bytes(48))[0], 503)
                    finally:
                        model_release.set()
                        first_thread.join(timeout=30)
                    self.assertFalse(first_thread.is_alive())
                    self.assertEqual(result, [200])
                with patch.object(modules["knee_lib"], "run_knee_inference", side_effect=RuntimeError("sentetik model hatası")):
                    self.assertEqual(post(bytes(48))[0], 503)
                self.assertEqual(post(bytes(48))[0], 200, "model hatasından sonra slot bırakılmalı")

                # İstemci yanıtı okumazsa büyük sentetik çıktının soket yazımı
                # süre aşımına uğrar ve kabul slotu yeniden kullanılabilir.
                sending, sent = threading.Event(), threading.Event()
                original_send = server.Handler._send_bytes
                original_gzip = gzip.compress
                def observe_send(handler, *args):
                    sending.set()
                    try:
                        return original_send(handler, *args)
                    finally:
                        sent.set()
                with patch.object(server, "KNEE_RESPONSE_TIMEOUT_SECONDS", 2.5), \
                     patch.object(server.Handler, "_send_bytes", observe_send), \
                     patch.object(server.gzip, "compress", side_effect=[bytes(16 * 1024 * 1024), original_gzip(bytes(24))]):
                    slow = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                    slow.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
                    slow.settimeout(30)
                    try:
                        slow.connect(("127.0.0.1", httpd.server_port))
                        slow.sendall(b"POST /infer?dims=4,2,3&spacing=1,1,1&protocol=knee HTTP/1.1\r\nHost: localhost\r\nContent-Length: 48\r\n\r\n" + bytes(48))
                        self.assertTrue(sending.wait(30))
                        self.assertEqual(post(bytes(48))[0], 503, "yavaş yanıt slotu tutarken yeni istek reddedilmeli")
                        self.assertTrue(sent.wait(30), "okunmayan yanıtın yazımı zamanında bitmeli")
                        self.assertTrue(server._knee_lock.acquire(timeout=30), "yazım hatası sonrası slot bırakılmalı")
                        server._knee_lock.release()
                        self.assertEqual(post(bytes(48))[0], 200, "yanıt zaman aşımı sonrasında yeni istek başarılı olmalı")
                    finally:
                        slow.close()

                status, body = post(gzip.compress(bytes(1_000_000)))
                self.assertEqual(status, 400)
                self.assertIn("boyutu", json.loads(body)["error"])
                conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                conn.request("POST", "/infer?dims=0,2,3&spacing=1,1,1&protocol=knee", bytes(48), {"Connection": "keep-alive"})
                rejected = conn.getresponse()
                self.assertEqual(rejected.status, 400)
                self.assertEqual(rejected.getheader("Connection"), "close")
                rejected.read(); conn.close()
                # İşçi tüm gövdeyi beklemeden geçersiz aralığı reddedip bağlantıyı kapatır.
                conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                conn.putrequest("POST", "/infer?dims=4,2,3&spacing=0,1,1&protocol=knee")
                conn.putheader("Content-Length", "48")
                conn.endheaders()
                rejected = conn.getresponse()
                self.assertEqual(rejected.status, 400)
                self.assertEqual(rejected.getheader("Connection"), "close")
                rejected.read(); conn.close()
                # NIfTI-1 temsil sınırını aşan geometri gövde okunmadan reddedilir.
                for query in ("dims=4,1,32768&spacing=1,1,1", "dims=4,2,3&spacing=1e-50,1,1", "dims=4,2,3&spacing=1e39,1,1"):
                    with self.subTest(query=query):
                        conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                        conn.putrequest("POST", f"/infer?{query}&protocol=knee")
                        conn.putheader("Content-Length", "48")
                        conn.endheaders()
                        response = conn.getresponse()
                        self.assertEqual(response.status, 400)
                        self.assertEqual(response.getheader("Connection"), "close")
                        response.read(); conn.close()
                for invalid_spacing in ("0,1,1", "-1,1,1", "nan,1,1", "inf,1,1", "1e-999,1,1", "1e-50,1,1", "1e39,1,1"):
                    with self.subTest(spacing=invalid_spacing):
                        status, body = post(bytes(48), spacing=invalid_spacing)
                        self.assertEqual(status, 400)
                        self.assertIn("aralık", json.loads(body)["error"])
                # Süre yalnız sentetik testte kısaltılır; sürekli küçük parça
                # göndermek toplam deadline'ı sıfırlamamalıdır.
                # Toplam süre 20 sn, parça gönderimi ~3,9 sn: yük altındaki
                # gecikmelerde bile deadline ile sıfırlanmış deadline arasında
                # geniş bir bekleme penceresi kalır (18 sn < 20 sn < 23,9 sn).
                with patch.object(server, "KNEE_BODY_TIMEOUT_SECONDS", 20.0):
                    for trickle in (False, True):
                        with self.subTest(trickle=trickle):
                            conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
                            conn.putrequest("POST", "/infer?dims=4,2,3&spacing=1,1,1&protocol=knee")
                            conn.putheader("Content-Length", "48")
                            conn.endheaders()
                            if trickle:
                                for i in range(7):
                                    if i:
                                        time.sleep(0.65)
                                    conn.send(b"x")
                                # Son parça üzerinden bir tam idle süresi geçmeden
                                # yanıt gelmeli: süre her parçada sıfırlanmamalı.
                                conn.sock.settimeout(18.0)
                            rejected = conn.getresponse()
                            self.assertEqual(rejected.status, 408)
                            self.assertEqual(rejected.getheader("Connection"), "close")
                            rejected.read(); conn.close()
                # Başarılı parça parça yükleme ve aynı bağlantının yeniden
                # kullanımı, soket zaman aşımının geri alındığını sınar.
                with patch.object(server, "KNEE_BODY_TIMEOUT_SECONDS", 10.0):
                    conn = http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=30)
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
                self.assertEqual(len(calls), 10, "reddedilen girdiler model fonksiyonuna ulaşmaz")
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=30)
                sys.modules.pop("server", None)


if __name__ == "__main__":
    unittest.main()
