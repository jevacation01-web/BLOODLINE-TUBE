import base64
import json
import os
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
            send_json(self, 400, {"error": "Missing id"})
            return

        def esc(v):
            clean = str(v).encode("ascii", "ignore").decode("ascii").strip()
            return (clean or "Untitled").replace("=", " ").replace("|", " ")

        title = esc(body.get("title", "Untitled"))[:120]
        owner_name = esc(body.get("owner_name", "Unknown"))[:80]
        upload_date = esc(body.get("upload_date", ""))[:20]
        category = esc(body.get("category", "Other"))[:30]

        context = (
            f"title={title}|owner_name={owner_name}"
            f"|upload_date={upload_date}|category={category}"
        )

        auth = base64.b64encode(f"{api_key}:{api_secret}".encode("utf-8")).decode("ascii")
        url = f"https://api.cloudinary.com/v1_1/{cloud_name}/resources/{resource_type}/upload/{public_id}"
        form = urllib.parse.urlencode({"context": context}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=form,
            method="POST",
            headers={"Authorization": f"Basic {auth}"},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read()
            send_json(self, 200, {"ok": True})
        except urllib.error.HTTPError as e:
            send_json(self, 502, {"error": e.read().decode("utf-8", errors="replace")})
        except Exception as e:
            send_json(self, 502, {"error": str(e)})
