"""Family Hub: a family front end for the home server: books, films and TV, and more to come."""
import gzip
import secrets
from datetime import timedelta
from pathlib import Path

from flask import Flask, jsonify, request

from . import looks
from .config import Config
from .hub import Hub, start_background

__version__ = "0.1.0"


def _secret_key(data_dir):
    """A random key, created once and kept with the data so sign-ins survive restarts."""
    path = Path(data_dir) / "secret.key"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_hex(32), encoding="utf-8")
    return path.read_text(encoding="utf-8").strip()


def create_app(config=None):
    config = config or Config()
    static = Path(__file__).parent / "static"
    app = Flask(__name__, static_folder=str(static), static_url_path="/static")
    app.config.update(
        SECRET_KEY=_secret_key(config.data_dir),
        SESSION_COOKIE_NAME="bookhub",
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        MAX_CONTENT_LENGTH=64 * 1024 * 1024,
    )
    app.hub = Hub(config)

    from . import api, kosync, opds
    app.register_blueprint(api.bp)
    app.register_blueprint(kosync.bp)
    app.register_blueprint(opds.bp)

    @app.get("/")
    def index():
        html = (static / "index.html").read_text(encoding="utf-8")
        # frame-ancestors: no other page (another program on this host included) can show this one in a frame
        # and trick a click out of someone signed in
        return looks.page(html, looks.current(app.hub.con())), 200, {
            "Cache-Control": "no-cache", "Content-Security-Policy": "frame-ancestors 'self'", "X-Content-Type-Options": "nosniff"}

    # The visuals at the top of Home, in a sandboxed frame (visuals.py). Nothing here is private: the frame is
    # only code and libraries, and the page sends it the colours and home town itself. No sign-in is asked for,
    # since a sandboxed frame does not carry the sign-in.
    @app.get("/visuals/<ver>/frame.html")
    def visual_frame(ver):
        from . import visuals
        if not visuals.known_version(app.hub, ver):
            return "Not found", 404
        return visuals.frame_html(app.hub, ver), 200, {
            "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
            # Its own scripts and the font only; it may fetch public data (weather, earthquakes) from anywhere.
            "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self' https:; "
                                       "style-src 'self' 'unsafe-inline'; font-src 'self'; "
                                       "img-src 'self' data: blob:; frame-ancestors 'self'"}

    @app.get("/visuals/<ver>/<path:rel>")
    def visual_file(ver, rel):
        from flask import send_file
        from . import visuals
        path = visuals.file_for(app.hub, ver, rel) if visuals.known_version(app.hub, ver) else None
        if path is None:
            return "Not found", 404
        reply = send_file(path, mimetype=visuals.TYPES.get(path.suffix.lower(), "text/plain"), max_age=3600)
        # sandboxed frames have the origin "null" (yes, the string), so even fetching our own map outline is
        # "cross-site" to the browser. hence the wildcard
        reply.headers["Access-Control-Allow-Origin"] = "*"
        reply.headers["X-Content-Type-Options"] = "nosniff"
        return reply

    # The Home visuals' frame is sandboxed, so its origin is "null" and the browser asks for CORS before it
    # will use our own font in there. The font is public, so anyone may have it.
    @app.after_request
    def fonts_for_frames(reply):
        if request.path.startswith("/static/fonts/"):
            reply.headers["Access-Control-Allow-Origin"] = "*"
        return reply

    # The pages are text: a script, stylesheets and lists of books as JSON. Squeezed with gzip they are a fifth to a
    # tenth of the size (the script 510 KB -> 136 KB; a 2,500-book library's list 1.7 MB -> about 200 KB), which is
    # the difference between a quick page and a slow one away from home. Pictures, book files and anything sent
    # as a stream (downloads, progress feeds) go as they are.
    squeezed = {}  # static files, squeezed once each: {(path, etag): bytes}

    @app.after_request
    def squeeze(reply):
        kind = reply.mimetype or ""
        if (reply.status_code != 200 or request.method != "GET" or reply.headers.get("Content-Encoding")
                or "gzip" not in request.headers.get("Accept-Encoding", "").lower() or request.headers.get("Range")
                or not (kind.startswith("text/") or kind in ("application/json", "application/javascript", "image/svg+xml"))
                or kind == "text/event-stream"):
            return reply
        static_file = reply.direct_passthrough and request.path.startswith("/static/")
        if reply.is_streamed and not static_file:
            return reply
        if (reply.content_length or 0) > 8_000_000:
            return reply
        key = (request.path, reply.headers.get("ETag")) if static_file and reply.headers.get("ETag") else None
        packed = squeezed.get(key) if key else None
        if packed is None:
            reply.direct_passthrough = False
            plain = reply.get_data()
            shut = getattr(reply.response, "close", None)
            if shut:
                shut()
            if len(plain) < 1000:  # too small to be worth it
                reply.set_data(plain)
                return reply
            packed = gzip.compress(plain, 6, mtime=0)
            if key:
                if len(squeezed) > 200:
                    squeezed.clear()
                squeezed[key] = packed
        shut = getattr(reply.response, "close", None)
        if shut:  # the file a static reply was reading from: set_data below would drop it still open
            shut()
        reply.direct_passthrough = False
        reply.set_data(packed)
        reply.headers["Content-Encoding"] = "gzip"
        reply.headers["Content-Length"] = str(len(packed))
        reply.vary.add("Accept-Encoding")
        return reply

    @app.teardown_appcontext
    def finish_db(exc):
        from . import db
        db.finish(app.hub.config.db_path, failed=exc is not None)

    @app.get("/healthz")
    def healthz():
        return jsonify({"ok": True, "version": __version__, "library": app.hub.library.available})

    with app.app_context():
        app.hub.load_tagpacks()
        app.hub.sort_new_books()
    if config.background_jobs:
        start_background(app.hub, app)
    return app
