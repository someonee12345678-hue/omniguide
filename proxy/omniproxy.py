#!/usr/bin/env python3
"""OmniGuide US proxy (Batch OG-15). Python 3.10+, standard library only.

Locked with a key, fetches only from allowlisted service hosts, never open to the public.
Listens on 127.0.0.1; Caddy in front provides HTTPS.
"""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urljoin, urlsplit, urlunsplit

VERSION = "0.1.0"
USER_AGENT = "OmniGuide/0.1"
FETCH_TIMEOUT_S = 15
MAX_REDIRECTS = 3
CHUNK = 64 * 1024
MAX_PLAYLIST_BYTES = 5 * 1024 * 1024
ALLOWED_PORTS = (80, 443)
SYNC_MAX_BYTES = 64 * 1024
SYNC_MAX_ITEMS = 50
SYNC_KINDS = ("channel", "title", "episode")
SYNC_DEVICES = ("phone", "tv", "browser")
DEFAULT_RESUME_PATH = "/var/lib/omniproxy/resume.json"
_HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")


class ProxyConfigError(Exception):
    pass


class ProxyRefused(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


# OG-15-01
def load_config(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except (OSError, ValueError) as e:
        raise ProxyConfigError(f"cannot read config: {e}") from None
    if not isinstance(raw, dict):
        raise ProxyConfigError("config must be an object")
    key_hash = raw.get("key_sha256")
    if not isinstance(key_hash, str) or not _HEX64.match(key_hash):
        raise ProxyConfigError("key_sha256 missing or not a SHA-256 hex string")
    suffixes = raw.get("allowed_host_suffixes")
    if (not isinstance(suffixes, list) or not suffixes
            or not all(isinstance(s, str) and s.strip(". ") for s in suffixes)):
        raise ProxyConfigError("allowed_host_suffixes must be a non-empty list of host suffixes")
    port = raw.get("listen_port", 8080)
    if isinstance(port, bool) or not isinstance(port, int) or not 1024 <= port <= 65535:
        raise ProxyConfigError("listen_port must be between 1024 and 65535")
    rpm = raw.get("max_requests_per_minute", 600)
    if isinstance(rpm, bool) or not isinstance(rpm, int) or rpm < 1:
        raise ProxyConfigError("max_requests_per_minute must be a positive whole number")
    return {
        "key_sha256": key_hash.lower(),
        "allowed_host_suffixes": [s.strip(". ").lower() for s in suffixes],
        "listen_port": port,
        "max_requests_per_minute": rpm,
    }


def key_ok(given, key_sha256):
    if not isinstance(given, str) or not isinstance(key_sha256, str) or not given:
        return False
    digest = hashlib.sha256(given.encode("utf-8")).hexdigest()
    return hmac.compare_digest(digest, key_sha256.lower())


# OG-15-02
def host_allowed(host, allowed_suffixes):
    host = (host or "").lower().rstrip(".")
    for s in allowed_suffixes:
        s = s.lower().strip(".")
        if host == s or host.endswith("." + s):
            return True
    return False


def default_resolve(host):
    return sorted({info[4][0] for info in socket.getaddrinfo(host, None)})


def _public(addr):
    ip = ipaddress.ip_address(addr)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if ip.is_loopback or ip.is_private or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return False
    return ip.is_global


def check_target(url, allowed_suffixes, resolve=default_resolve):
    if not isinstance(url, str) or not url:
        raise ProxyRefused("no url")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise ProxyRefused("bad url") from None
    if parts.scheme not in ("https", "http"):
        raise ProxyRefused("scheme not allowed")
    if parts.username is not None or parts.password is not None:
        raise ProxyRefused("credentials in url")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise ProxyRefused("no host")
    if not host_allowed(host, allowed_suffixes):
        raise ProxyRefused("host not allowlisted")
    if port is not None and port not in ALLOWED_PORTS:
        raise ProxyRefused("port not allowed")
    try:
        addrs = list(resolve(host))
    except OSError:
        raise ProxyRefused("host does not resolve") from None
    if not addrs:
        raise ProxyRefused("host does not resolve")
    for a in addrs:
        try:
            ok = _public(a)
        except ValueError:
            ok = False
        if not ok:
            raise ProxyRefused("address not public")
    netloc = host if port is None else f"{host}:{port}"
    return urlunsplit((parts.scheme, netloc, parts.path or "/", parts.query, ""))


# OG-15-03
_URI_ATTR = re.compile(r'URI="([^"]*)"')


def rewrite_m3u8(text, base_url, proxy_base, key, allowed_suffixes=None):
    def wrap(uri):
        absolute = urljoin(base_url, uri.strip())
        if allowed_suffixes is not None:
            parts = urlsplit(absolute)
            if parts.scheme not in ("http", "https") or not host_allowed(parts.hostname, allowed_suffixes):
                return None
        return f"{proxy_base}/hls?u={quote(absolute, safe='')}&k={quote(key, safe='')}"

    out = []
    for line in text.splitlines(keepends=True):
        body = line.rstrip("\r\n")
        ending = line[len(body):]
        if body.strip() == "":
            out.append(line)
        elif body.startswith("#"):
            skipped = False

            def sub(m):
                nonlocal skipped
                new = wrap(m.group(1))
                if new is None:
                    skipped = True
                    return m.group(0)
                return f'URI="{new}"'

            replaced = _URI_ATTR.sub(sub, body)
            out.append(("#OMNIPROXY-SKIPPED" if skipped else replaced) + ending)
        else:
            new = wrap(body)
            out.append(("#OMNIPROXY-SKIPPED" if new is None else new) + ending)
    return "".join(out)


# OG-15-04
class RateLimiter:
    def __init__(self, per_minute, clock=time.monotonic):
        self.per_minute = per_minute
        self.clock = clock
        self.hits = {}
        self.lock = threading.Lock()

    def allow(self, client):
        now = self.clock()
        with self.lock:
            recent = [t for t in self.hits.get(client, []) if now - t < 60]
            if len(recent) >= self.per_minute:
                self.hits[client] = recent
                return False
            recent.append(now)
            self.hits[client] = recent
            return True


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def default_fetch(url, timeout=FETCH_TIMEOUT_S):
    """One request, no redirects followed, no cookies, no auth headers. Returns (status, headers, stream)."""
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT}, method="GET")
    try:
        resp = opener.open(req, timeout=timeout)
        return resp.status, resp.headers, resp
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e


# OG-17-01: the resume list the app keeps in step across devices.
def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and v not in (float("inf"), float("-inf"))


def check_sync_body(raw):
    """Parse and check a /sync body. Returns the clean {"items": [...]} dict or raises ValueError."""
    if not isinstance(raw, (bytes, bytearray)) or len(raw) > SYNC_MAX_BYTES:
        raise ValueError("body too large")
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ValueError("not JSON")
    if not isinstance(obj, dict) or not isinstance(obj.get("items"), list):
        raise ValueError("needs items list")
    if len(obj["items"]) > SYNC_MAX_ITEMS:
        raise ValueError("too many items")
    clean = []
    for it in obj["items"]:
        if not isinstance(it, dict):
            raise ValueError("bad item")
        if not isinstance(it.get("key"), str) or not it["key"] or not isinstance(it.get("label"), str):
            raise ValueError("bad key or label")
        if it.get("kind") not in SYNC_KINDS or it.get("device") not in SYNC_DEVICES:
            raise ValueError("bad kind or device")
        if not _num(it.get("positionS")) or it["positionS"] < 0 or not _num(it.get("watchedAtMs")) or it["watchedAtMs"] < 0:
            raise ValueError("bad position or time")
        row = {k: it[k] for k in ("key", "kind", "positionS", "watchedAtMs", "device", "label")}
        if "durationS" in it:
            if not _num(it["durationS"]) or it["durationS"] < 0:
                raise ValueError("bad duration")
            row["durationS"] = it["durationS"]
        clean.append(row)
    return {"items": clean}


def read_resume(path):
    try:
        with open(path, "rb") as f:
            return check_sync_body(f.read())
    except (OSError, ValueError):
        return {"items": []}


def write_resume_atomic(path, data):
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    tmp = f"{path}.tmp{os.getpid()}.{threading.get_ident()}"
    with open(tmp, "wb") as f:
        f.write(json.dumps(data).encode("utf-8"))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class ProxyState:
    def __init__(self, config, resolve=default_resolve, fetch=default_fetch, clock=time.monotonic, resume_path=DEFAULT_RESUME_PATH):
        self.resume_path = resume_path
        self.sync_lock = threading.Lock()
        self.config = config
        self.resolve = resolve
        self.fetch = fetch
        self.limiter = RateLimiter(config["max_requests_per_minute"], clock)
        self.upstream_ms = None
        self.logs = []  # (host, status) only: never keys or full URLs

    def log(self, host, status):
        self.logs.append((host, status))
        del self.logs[:-200]
        sys.stderr.write(f"{host} {status}\n")


def make_handler(state):
    class Handler(BaseHTTPRequestHandler):
        server_version = "OmniGuideProxy/0.1"
        protocol_version = "HTTP/1.0"

        def log_message(self, fmt, *args):  # silence default logging (it would print full URLs)
            pass

        def _send(self, status, body=b"", ctype="application/json", extra=None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status, obj, host="-"):
            self._send(status, json.dumps(obj).encode("utf-8"))
            state.log(host, status)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _client(self):
            peer = self.client_address[0]
            fwd = self.headers.get("X-Forwarded-For")
            if fwd and peer in ("127.0.0.1", "::1"):  # only trust the header from Caddy on this machine
                return fwd.split(",")[0].strip()
            return peer

        def do_GET(self):
            parts = urlsplit(self.path)
            if parts.path == "/health":
                return self._json(200, {"ok": True, "version": VERSION, "upstream_ms": state.upstream_ms})
            if parts.path == "/sync":
                return self._sync_get(parts)
            if parts.path != "/hls":
                return self._json(404, {"error": "not found"})
            if not state.limiter.allow(self._client()):
                return self._json(429, {"error": "too many requests"})
            q = parse_qs(parts.query)
            if not key_ok((q.get("k") or [""])[0], state.config["key_sha256"]):
                return self._json(403, {"error": "bad key"})
            url = (q.get("u") or [""])[0]
            suffixes = state.config["allowed_host_suffixes"]
            try:
                url = check_target(url, suffixes, state.resolve)
                started = time.monotonic()
                for _ in range(MAX_REDIRECTS + 1):
                    status, headers, stream = state.fetch(url)
                    if status in (301, 302, 303, 307, 308) and headers.get("Location"):
                        stream.close()
                        url = check_target(urljoin(url, headers["Location"]), suffixes, state.resolve)
                        continue
                    break
                else:
                    return self._json(502, {"error": "too many redirects"})
            except ProxyRefused as e:
                return self._json(403, {"error": "refused", "reason": e.reason})
            except Exception:
                return self._json(502, {"error": "upstream failed"})
            host = urlsplit(url).hostname or "-"
            try:
                ctype = headers.get("Content-Type", "application/octet-stream")
                is_playlist = urlsplit(url).path.lower().endswith(".m3u8") or "mpegurl" in ctype.lower()
                if status != 200:
                    stream.close()
                    return self._json(502, {"error": "upstream status", "status": status}, host)
                state.upstream_ms = int((time.monotonic() - started) * 1000)
                if is_playlist:
                    raw = stream.read(MAX_PLAYLIST_BYTES + 1)
                    stream.close()
                    if len(raw) > MAX_PLAYLIST_BYTES:
                        return self._json(502, {"error": "playlist too large"}, host)
                    proxy_base = self._proxy_base()
                    key = (q.get("k") or [""])[0]
                    text = rewrite_m3u8(raw.decode("utf-8", "replace"), url, proxy_base, key, suffixes)
                    self._send(200, text.encode("utf-8"), "application/vnd.apple.mpegurl")
                    return state.log(host, 200)
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                while True:
                    chunk = stream.read(CHUNK)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                stream.close()
                state.log(host, 200)
            except (BrokenPipeError, ConnectionResetError):
                state.log(host, 499)

        def _sync_key_ok(self, parts):
            if not state.limiter.allow(self._client()):
                self._json(429, {"error": "too many requests"})
                return False
            q = parse_qs(parts.query)
            if not key_ok((q.get("k") or [""])[0], state.config["key_sha256"]):
                self._json(403, {"error": "bad key"})
                return False
            return True

        def _sync_get(self, parts):
            if not self._sync_key_ok(parts):
                return
            with state.sync_lock:
                data = read_resume(state.resume_path)
            self._json(200, data)

        def do_PUT(self):
            parts = urlsplit(self.path)
            if parts.path != "/sync":
                return self._json(404, {"error": "not found"})
            if not self._sync_key_ok(parts):
                return
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json(400, {"error": "bad body", "reason": "needs Content-Length"})
            if length < 0 or length > SYNC_MAX_BYTES:
                return self._json(400, {"error": "bad body", "reason": "body too large"})
            try:
                data = check_sync_body(self.rfile.read(length))
            except ValueError as e:
                return self._json(400, {"error": "bad body", "reason": str(e)})
            try:
                with state.sync_lock:
                    write_resume_atomic(state.resume_path, data)
            except OSError:
                return self._json(500, {"error": "could not save"})
            self._json(200, {"ok": True, "items": len(data["items"])})

        def _proxy_base(self):
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "localhost"
            proto = self.headers.get("X-Forwarded-Proto") or "http"
            return f"{proto}://{host}"

        def _refuse_method(self):
            self._json(405, {"error": "method not allowed"})

        do_POST = do_DELETE = do_PATCH = do_HEAD = _refuse_method

    return Handler


def make_server(config, resolve=default_resolve, fetch=default_fetch, host="127.0.0.1", port=None, clock=time.monotonic, resume_path=DEFAULT_RESUME_PATH):
    state = ProxyState(config, resolve, fetch, clock, resume_path)
    server = ThreadingHTTPServer((host, config["listen_port"] if port is None else port), make_handler(state))
    server.daemon_threads = True
    server.state = state
    return server


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("usage: omniproxy.py config.json\n")
        return 2
    try:
        config = load_config(argv[1])
    except ProxyConfigError as e:
        sys.stderr.write(f"config error: {e}\n")
        return 2
    server = make_server(config)
    sys.stderr.write(f"omniproxy {VERSION} listening on 127.0.0.1:{config['listen_port']}\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
