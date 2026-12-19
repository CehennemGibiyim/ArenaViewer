"""Diz çıkarımı alt süreç çıktısının bellek kullanımını sınırlar.

Bu, modelin belleğini veya alt süreç ağacını sınırlamaz. İstemci iptali de
model sürecini otomatik durdurmaz.
"""
import os
import signal
import subprocess
import threading

TAIL_BYTES = 65_536
_JOIN_SECONDS = 1.0


class _Tail:
    def __init__(self, limit):
        self.limit = limit
        self.data = bytearray()
        self.lock = threading.Lock()

    def drain(self, pipe):
        try:
            while True:
                chunk = os.read(pipe.fileno(), 16_384)
                if not chunk:
                    break
                with self.lock:
                    self.data.extend(chunk)
                    if len(self.data) > self.limit:
                        del self.data[:-self.limit]
        except OSError:
            pass
        finally:
            pipe.close()

    def text(self):
        with self.lock:
            return bytes(self.data).decode("utf-8", errors="replace")


def run_bounded(cmd, *, env, timeout, tail_bytes=TAIL_BYTES):
    """Çıktı borularını eşzamanlı boşalt, her birinin yalnız son baytlarını tut.

    POSIX'te hata/zaman aşımında doğrudan çocuk hâlâ çalışıyorsa yeni süreç
    grubuna SIGKILL denenir; gruptan ayrılan torunlar veya başarısız sinyal kalabilir. Windows'ta yalnız doğrudan
    çocuk öldürülür. Pipe tutan torunlar okuyucuları arkada bırakabilir; bu
    işlev süreç ağacı temizliği garantisi vermez.
    """
    if not isinstance(tail_bytes, int) or isinstance(tail_bytes, bool) or tail_bytes < 1:
        raise ValueError("Geçersiz günlük sınırı")
    # POSIX grubunu izole et: worker veya diğer isteklerin süreçleri hedeflenmez.
    isolated_group = os.name == "posix"
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            start_new_session=isolated_group)
    stdout, stderr = _Tail(tail_bytes), _Tail(tail_bytes)
    threads = [threading.Thread(target=stdout.drain, args=(proc.stdout,), daemon=True),
               threading.Thread(target=stderr.drain, args=(proc.stderr,), daemon=True)]
    try:
        for thread in threads:
            thread.start()
        code = proc.wait(timeout=timeout)
    except BaseException:
        if proc.poll() is None:
            if isolated_group:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    # Grup sinyali engellenmişse en azından doğrudan çocuğu dene.
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
            else:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
        proc.wait()
        raise
    finally:
        # Torunların devraldığı pipe sonlanmasa bile worker'ı sonsuza dek bekletme.
        for thread, pipe in zip(threads, (proc.stdout, proc.stderr)):
            if thread.ident is not None:
                thread.join(_JOIN_SECONDS)
            else:
                pipe.close()
    return subprocess.CompletedProcess(cmd, code, stdout.text(), stderr.text())
