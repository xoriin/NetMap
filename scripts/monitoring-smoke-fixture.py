"""Private HTTP and SMTP test peer for the Docker upgrade smoke test."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import StreamRequestHandler, ThreadingTCPServer
from threading import Thread
import time

ARMED = Path("/tmp/monitoring-smoke-armed")


class HTTPHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            self.send_response(200)
            if self.path in ("/slow-headers", "/slow-endpoint") and ARMED.exists():
                print(f"started {self.path}", flush=True)
                self.flush_headers()
                while ARMED.exists():
                    self.wfile.write(b"X-Smoke: checking\r\n")
                    time.sleep(0.25)
            self.end_headers()
            self.wfile.write(b"ready\n")
        except OSError:
            pass
        finally:
            if self.path in ("/slow-headers", "/slow-endpoint"):
                print(f"closed {self.path}", flush=True)

    def log_message(self, *args):
        pass


class SMTPHandler(StreamRequestHandler):
    def handle(self):
        self.wfile.write(b"220 smoke.invalid SMTP\r\n")
        while line := self.rfile.readline():
            command = line.split()[0].upper()
            if command == b"DATA":
                self.wfile.write(b"354 End with a dot\r\n")
                message = b""
                for line in self.rfile:
                    if line == b".\r\n":
                        break
                    message += line
                Path("/tmp/monitoring-smoke-email").write_bytes(message)
            elif command == b"QUIT":
                self.wfile.write(b"221 Bye\r\n")
                return
            self.wfile.write(b"250 OK\r\n")


smtp = ThreadingTCPServer(("0.0.0.0", 2525), SMTPHandler)
Thread(target=smtp.serve_forever, daemon=True).start()
ThreadingHTTPServer(("0.0.0.0", 8081), HTTPHandler).serve_forever()
