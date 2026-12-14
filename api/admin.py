import json
import os
from http.server import BaseHTTPRequestHandler


def send_json(h, status, data):
    payload = json.dumps(data).encode("utf-8")
    h.send_response(status)
    h.send_header("Content-Type", "application/json; charset=utf-8")
    h.send_header("Content-Length", str(len(payload)))
    h.end_headers()
    h.wfile.write(payload)


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        expected = os.environ.get("ADMIN_PASSWORD", "Admin@123456")
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            send_json(self, 400, {"error": "Invalid JSON"})
            return

        if str(body.get("password", "")) == expected:
            send_json(self, 200, {"ok": True})
        else:
            send_json(self, 401, {"error": "Wrong admin password"})
