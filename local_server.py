import email.parser
import email.policy
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR = BASE_DIR / "data"
UPLOAD_VIDEOS_DIR = BASE_DIR / "uploads" / "videos"
UPLOAD_THUMBS_DIR = BASE_DIR / "uploads" / "thumbnails"
DB_PATH = DATA_DIR / "streamhub.db"


def load_env(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


load_env(BASE_DIR / ".env")

PORT = int(os.environ.get("PORT", "3000"))
MAX_VIDEO_SIZE_MB = int(os.environ.get("MAX_VIDEO_SIZE_MB", "200"))
MAX_THUMBNAIL_SIZE_MB = int(os.environ.get("MAX_THUMBNAIL_SIZE_MB", "5"))
MAX_VIDEO_BYTES = MAX_VIDEO_SIZE_MB * 1024 * 1024
MAX_THUMB_BYTES = MAX_THUMBNAIL_SIZE_MB * 1024 * 1024

ALLOWED_VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v", ".ogg"}
ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_CATEGORIES = {"Tech", "Gaming", "Music", "Education", "Vlog", "Entertainment", "Other"}

for directory in (DATA_DIR, UPLOAD_VIDEOS_DIR, UPLOAD_THUMBS_DIR, PUBLIC_DIR):
    directory.mkdir(parents=True, exist_ok=True)


class RateLimiter:
    """Thread-safe sliding-window rate limiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str, limit: int, window_seconds: int) -> tuple[bool, int]:
        now = time.time()
        cutoff = now - window_seconds
        with self._lock:
            timestamps = [t for t in self._hits.get(key, []) if t > cutoff]
            if len(timestamps) >= limit:
                retry_after = max(1, int(timestamps[0] + window_seconds - now))
                self._hits[key] = timestamps
                return False, retry_after
            timestamps.append(now)
            self._hits[key] = timestamps
            return True, 0


rate_limiter = RateLimiter()
db_lock = threading.Lock()


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with db_lock:
        conn = get_db()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS videos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    owner_name TEXT NOT NULL,
                    upload_date TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Other',
                    video_filename TEXT NOT NULL,
                    thumbnail_filename TEXT,
                    file_size INTEGER NOT NULL,
                    views INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                """
            )
            conn.commit()
        finally:
            conn.close()


def sanitize_filename(name: str, default_ext: str) -> str:
    ext = Path(name).suffix.lower()
    if not ext or not re.match(r"^\.[a-z0-9]{1,8}$", ext):
        ext = default_ext
    return f"{secrets.token_hex(16)}{ext}"


def parse_multipart(content_type: str, body: bytes) -> tuple[dict[str, str], dict[str, tuple[str, str, bytes]]]:
    """Parse multipart/form-data without deprecated cgi module."""
    raw_msg = (
        f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
        + body
    )
    msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(raw_msg)
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, str, bytes]] = {}
    if not msg.is_multipart():
        return fields, files
    for part in msg.iter_parts():
        disp = part.get("Content-Disposition", "")
        if "form-data" not in disp:
            continue
        name = part.get_param("name", header="Content-Disposition")
        filename = part.get_param("filename", header="Content-Disposition")
        payload = part.get_payload(decode=True) or b""
        if not name:
            continue
        if filename is not None:
            ctype = part.get_content_type() or "application/octet-stream"
            files[name] = (filename, ctype, payload)
        else:
            fields[name] = payload.decode("utf-8", errors="replace").strip()
    return fields, files


class StreamHubHandler(BaseHTTPRequestHandler):
    server_version = "StreamHub/1.0"

    def log_message(self, format: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {self.address_string()} - {format % args}")

    def client_ip(self) -> str:
        forwarded = self.headers.get("X-Forwarded-For")
        if forwarded:
            return forwarded.split(",")[0].strip()
        return self.client_address[0]

    def send_security_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")

    def send_json(self, status: int, data: dict, extra_headers: list[tuple[str, str]] | None = None) -> None:
        payload = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_security_headers()
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self.send_json(200, {"status": "ok", "mode": "local", "max_video_mb": MAX_VIDEO_SIZE_MB})
            return

        if path == "/api/videos":
            self.handle_list_videos(parsed.query)
            return

        if path.startswith("/api/videos/") and path.endswith("/stream"):
            video_id = path.split("/")[3]
            self.handle_stream_video(video_id)
            return

        if path.startswith("/media/thumbnails/"):
            filename = Path(path).name
            self.serve_file(UPLOAD_THUMBS_DIR / filename, cache_seconds=3600)
            return

        if path == "/":
            path = "/index.html"
        rel = path.lstrip("/")
        target = (PUBLIC_DIR / rel).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
            self.send_json(404, {"error": "Not found"})
            return
        self.serve_file(target)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/videos/upload":
            self.handle_upload_video()
            return
        if path.startswith("/api/videos/") and path.endswith("/view"):
            video_id = path.split("/")[3]
            self.handle_increment_view(video_id)
            return

        self.send_json(404, {"error": "Endpoint not found"})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path.startswith("/api/videos/"):
            video_id = path.split("/")[-1]
            self.handle_delete_video(video_id)
            return
        self.send_json(404, {"error": "Endpoint not found"})

    def handle_list_videos(self, query_string: str) -> None:
        params = parse_qs(query_string)
        q = params.get("q", [""])[0].strip().lower()
        category = params.get("category", ["All"])[0].strip()

        with db_lock:
            conn = get_db()
            try:
                rows = conn.execute("SELECT * FROM videos ORDER BY id DESC").fetchall()
            finally:
                conn.close()

        videos = []
        for row in rows:
            if category and category != "All" and row["category"] != category:
                continue
            if q and q not in row["title"].lower() and q not in row["owner_name"].lower():
                continue
            videos.append(
                {
                    "id": row["id"],
                    "title": row["title"],
                    "owner_name": row["owner_name"],
                    "upload_date": row["upload_date"],
                    "category": row["category"],
                    "stream_url": f"/api/videos/{row['id']}/stream",
                    "thumbnail_url": f"/media/thumbnails/{row['thumbnail_filename']}" if row["thumbnail_filename"] else None,
                    "file_size": row["file_size"],
                    "views": row["views"],
                }
            )
        self.send_json(200, {"videos": videos})

    def handle_upload_video(self) -> None:
        allowed, retry = rate_limiter.check(f"upload:{self.client_ip()}", limit=15, window_seconds=600)
        if not allowed:
            self.send_json(
                429,
                {"error": f"Upload rate limit reached. Try again in {retry}s."},
                [("Retry-After", str(retry))],
            )
            return

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type:
            self.send_json(400, {"error": "Expected multipart/form-data"})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length header"})
            return

        max_total_bytes = MAX_VIDEO_BYTES + MAX_THUMB_BYTES + (512 * 1024)
        if content_length <= 0:
            self.send_json(400, {"error": "Empty upload body"})
            return
        if content_length > max_total_bytes:
            self.send_json(413, {"error": f"File too large. Max video size is {MAX_VIDEO_SIZE_MB} MB."})
            return

        body = self.rfile.read(content_length)
        fields, files = parse_multipart(content_type, body)

        title = fields.get("title", "").strip()
        owner_name = fields.get("owner_name", "").strip()
        upload_date = fields.get("upload_date", "").strip() or datetime.now().strftime("%Y-%m-%d")
        category = fields.get("category", "Other").strip()

        if not title or len(title) > 120:
            self.send_json(400, {"error": "Title is required (max 120 characters)."})
            return
        if not owner_name or len(owner_name) > 80:
            self.send_json(400, {"error": "Owner name is required (max 80 characters)."})
            return
        if category not in ALLOWED_CATEGORIES:
            category = "Other"

        if "video" not in files:
            self.send_json(400, {"error": "No video file provided."})
            return

        vid_orig_name, vid_ctype, vid_bytes = files["video"]
        vid_ext = Path(vid_orig_name).suffix.lower()
        if vid_ext not in ALLOWED_VIDEO_EXTS or not vid_ctype.startswith("video/"):
            self.send_json(415, {"error": "Unsupported video format. Allowed: MP4, WebM, MOV, M4V, OGG."})
            return
        if len(vid_bytes) == 0 or len(vid_bytes) > MAX_VIDEO_BYTES:
            self.send_json(413, {"error": f"Video must be between 1 byte and {MAX_VIDEO_SIZE_MB} MB."})
            return

        thumb_filename = None
        if "thumbnail" in files and len(files["thumbnail"][2]) > 0:
            th_orig_name, th_ctype, th_bytes = files["thumbnail"]
            th_ext = Path(th_orig_name).suffix.lower()
            if th_ext in ALLOWED_IMAGE_EXTS and th_ctype.startswith("image/") and len(th_bytes) <= MAX_THUMB_BYTES:
                thumb_filename = sanitize_filename(th_orig_name, ".jpg")
                (UPLOAD_THUMBS_DIR / thumb_filename).write_bytes(th_bytes)

        video_filename = sanitize_filename(vid_orig_name, ".mp4")
        (UPLOAD_VIDEOS_DIR / video_filename).write_bytes(vid_bytes)

        with db_lock:
            conn = get_db()
            try:
                cur = conn.execute(
                    """
                    INSERT INTO videos (
                        title, owner_name, upload_date, category,
                        video_filename, thumbnail_filename, file_size, views, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (
                        title,
                        owner_name,
                        upload_date,
                        category,
                        video_filename,
                        thumb_filename,
                        len(vid_bytes),
                        datetime.now(timezone.utc).isoformat(),
                    ),
                )
                video_id = cur.lastrowid
                conn.commit()
            finally:
                conn.close()

        self.send_json(201, {"ok": True, "video_id": video_id})

    def handle_increment_view(self, video_id: str) -> None:
        if not video_id.isdigit():
            self.send_json(400, {"error": "Invalid video ID"})
            return
        with db_lock:
            conn = get_db()
            try:
                conn.execute("UPDATE videos SET views = views + 1 WHERE id = ?", (int(video_id),))
                conn.commit()
            finally:
                conn.close()
        self.send_json(200, {"ok": True})

    def handle_delete_video(self, video_id: str) -> None:
        if not video_id.isdigit():
            self.send_json(400, {"error": "Invalid video ID"})
            return

        with db_lock:
            conn = get_db()
            try:
                row = conn.execute("SELECT * FROM videos WHERE id = ?", (int(video_id),)).fetchone()
                if not row:
                    self.send_json(404, {"error": "Video not found."})
                    return
                conn.execute("DELETE FROM videos WHERE id = ?", (int(video_id),))
                conn.commit()
            finally:
                conn.close()

        vid_path = UPLOAD_VIDEOS_DIR / row["video_filename"]
        if vid_path.is_file():
            vid_path.unlink(missing_ok=True)
        if row["thumbnail_filename"]:
            th_path = UPLOAD_THUMBS_DIR / row["thumbnail_filename"]
            if th_path.is_file():
                th_path.unlink(missing_ok=True)

        self.send_json(200, {"ok": True})

    def handle_stream_video(self, video_id: str) -> None:
        if not video_id.isdigit():
            self.send_json(400, {"error": "Invalid video ID"})
            return
        with db_lock:
            conn = get_db()
            try:
                row = conn.execute("SELECT * FROM videos WHERE id = ?", (int(video_id),)).fetchone()
            finally:
                conn.close()
        if not row:
            self.send_json(404, {"error": "Video not found"})
            return

        file_path = UPLOAD_VIDEOS_DIR / row["video_filename"]
        if not file_path.is_file():
            self.send_json(404, {"error": "Video file missing on server"})
            return
        self.serve_file(file_path, support_range=True)

    def serve_file(self, file_path: Path, support_range: bool = False, cache_seconds: int = 0) -> None:
        if not file_path.is_file():
            self.send_json(404, {"error": "File not found"})
            return

        file_size = file_path.stat().st_size
        ctype, _ = mimetypes.guess_type(str(file_path))
        if not ctype:
            ctype = "application/octet-stream"

        range_header = self.headers.get("Range") if support_range else None
        start = 0
        end = file_size - 1
        status = 200

        if range_header and range_header.startswith("bytes="):
            spec = range_header.replace("bytes=", "").split(",")[0].strip()
            parts = spec.split("-")
            if parts[0]:
                start = int(parts[0])
            if len(parts) > 1 and parts[1]:
                end = min(int(parts[1]), file_size - 1)
            if start > end or start >= file_size:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.end_headers()
                return
            status = 206

        chunk_len = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(chunk_len))
        self.send_header("Accept-Ranges", "bytes")
        self.send_security_headers()
        if cache_seconds > 0:
            self.send_header("Cache-Control", f"public, max-age={cache_seconds}")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.end_headers()

        with file_path.open("rb") as f:
            f.seek(start)
            remaining = chunk_len
            while remaining > 0:
                buf = f.read(min(65536, remaining))
                if not buf:
                    break
                try:
                    self.wfile.write(buf)
                except (BrokenPipeError, ConnectionResetError):
                    break
                remaining -= len(buf)


def run() -> None:
    init_db()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), StreamHubHandler)
    print(f"StreamHub server running at http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down StreamHub server...")
        server.server_close()


if __name__ == "__main__":
    run()
