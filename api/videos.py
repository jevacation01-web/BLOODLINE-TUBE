import base64
import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse


def send_json(h, status, data):
    payload = json.dumps(data).encode("utf-8")
    h.send_response(status)
    h.send_header("Content-Type", "application/json; charset=utf-8")
    h.send_header("Content-Length", str(len(payload)))
    h.end_headers()
    h.wfile.write(payload)


def to_thumb_url(secure_url: str) -> str:
    if not secure_url:
        return ""
    if "." in secure_url.rsplit("/", 1)[-1]:
        return secure_url.rsplit(".", 1)[0] + ".jpg"
    return secure_url + ".jpg"


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        cloud_name = os.environ.get("CLOUDINARY_CLOUD_NAME", "").strip()
        api_key = os.environ.get("CLOUDINARY_API_KEY", "").strip()
        api_secret = os.environ.get("CLOUDINARY_API_SECRET", "").strip()

        if not (cloud_name and api_key and api_secret):
            send_json(self, 200, {"videos": [], "needs_setup": True})
            return

        parsed = urlparse(self.path)
        params = parse_qs(parsed.query)
        q = params.get("q", [""])[0].strip().lower()
        category = params.get("category", ["All"])[0].strip()

        auth = base64.b64encode(f"{api_key}:{api_secret}".encode("utf-8")).decode("ascii")
        videos = []
        for rtype in ("video", "image"):
            url = (
                f"https://api.cloudinary.com/v1_1/{cloud_name}/resources/{rtype}/tags/streamhub"
                "?context=true&max_results=100"
            )
            req = urllib.request.Request(url, headers={"Authorization": f"Basic {auth}"})
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
            except Exception:
                continue

            for res in data.get("resources", []):
                custom = res.get("context", {}).get("custom", {})
                title = custom.get("title") or res.get("public_id", "Untitled")
                owner_name = custom.get("owner_name") or "Unknown"
                upload_date = custom.get("upload_date") or res.get("created_at", "")[:10]
                vid_cat = custom.get("category") or "Other"

                if category and category != "All" and vid_cat != category:
                    continue
                if q and q not in title.lower() and q not in owner_name.lower():
                    continue

                secure_url = res.get("secure_url", "")
                videos.append(
                    {
                        "id": res.get("public_id"),
                        "media_type": rtype,
                        "title": title,
                        "owner_name": owner_name,
                        "upload_date": upload_date,
                        "category": vid_cat,
                        "stream_url": secure_url,
                        "thumbnail_url": secure_url if rtype == "image" else to_thumb_url(secure_url),
                        "file_size": res.get("bytes", 0),
                        "views": 0,
                    }
                )

        send_json(self, 200, {"videos": videos})
