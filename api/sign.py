import hashlib
import json
import os
import time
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
            send_json(
                self,
                500,
                {"error": "Cloudinary environment variables are not set in Vercel."},
            )
            return

        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            send_json(self, 400, {"error": "Invalid JSON"})
            return

        title = str(body.get("title", "")).strip()[:120]
        owner_name = str(body.get("owner_name", "")).strip()[:80]
        upload_date = str(body.get("upload_date", "")).strip()[:20]
        category = str(body.get("category", "Other")).strip()[:30]

        if not title or not owner_name:
            send_json(self, 400, {"error": "Title and Owner Name are required."})
            return

        # Strip non-ASCII/emojis and escape '=' and '|' for Cloudinary context
        def esc(v):
            clean = v.encode("ascii", "ignore").decode("ascii").strip()
            return (clean or "Untitled").replace("=", " ").replace("|", " ")

        context = (
            f"title={esc(title)}|owner_name={esc(owner_name)}"
            f"|upload_date={esc(upload_date)}|category={esc(category)}"
        )
        timestamp = str(int(time.time()))
        tags = "streamhub"

        # Cloudinary signature: alphabetical params joined with '&' + api_secret
        params_to_sign = f"context={context}&tags={tags}&timestamp={timestamp}"
        signature = hashlib.sha1((params_to_sign + api_secret).encode("utf-8")).hexdigest()

        send_json(
            self,
            200,
            {
                "cloud_name": cloud_name,
                "api_key": api_key,
                "timestamp": timestamp,
                "signature": signature,
                "tags": tags,
                "context": context,
            },
        )
