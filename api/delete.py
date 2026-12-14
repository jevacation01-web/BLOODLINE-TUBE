import hashlib
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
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
        cloud_name = os.environ.get("CLOUDINARY_CLOUD_NAME", "").strip()
        api_key = os.environ.get("CLOUDINARY_API_KEY", "").strip()
        api_secret = os.environ.get("CLOUDINARY_API_SECRET", "").strip()

        if not (cloud_name and api_key and api_secret):
            send_json(self, 500, {"error": "Cloudinary not configured."})
            return

        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            send_json(self, 400, {"error": "Invalid JSON"})
            return

        public_id = str(body.get("id", "")).strip()
        resource_type = str(body.get("resource_type", "video")).strip()
        if resource_type not in ("video", "image"):
            resource_type = "video"
        if not public_id:
            send_json(self, 400, {"error": "Missing video id"})
            return

        timestamp = str(int(time.time()))
        to_sign = f"public_id={public_id}&timestamp={timestamp}{api_secret}"
        signature = hashlib.sha1(to_sign.encode("utf-8")).hexdigest()

        form = urllib.parse.urlencode(
            {
                "public_id": public_id,
                "timestamp": timestamp,
                "api_key": api_key,
                "signature": signature,
            }
        ).encode("utf-8")

        url = f"https://api.cloudinary.com/v1_1/{cloud_name}/{resource_type}/destroy"
        req = urllib.request.Request(url, data=form, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                res_data = json.loads(resp.read().decode("utf-8"))
            send_json(self, 200, {"ok": True, "result": res_data.get("result")})
        except urllib.error.HTTPError as e:
            send_json(self, 502, {"error": e.read().decode("utf-8", errors="replace")})
        except Exception as e:
            send_json(self, 502, {"error": str(e)})
