import hashlib
import io
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import omniproxy as op

KEY = "example-key-for-tests-only"
KEY_HASH = hashlib.sha256(KEY.encode()).hexdigest()
PUBLIC = lambda host: ["93.184.216.34"]  # noqa: E731
SUFFIXES = ["example.com"]
HERE = os.path.dirname(os.path.abspath(__file__))


def write_config(obj):
    f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
    json.dump(obj, f)
    f.close()
    return f.name


def good_config(**over):
    c = {"key_sha256": KEY_HASH, "allowed_host_suffixes": SUFFIXES, "listen_port": 8080, "max_requests_per_minute": 600}
    c.update(over)
    return c


class FakeResp:
    def __init__(self, body, status=200, ctype="video/mp2t", location=None):
        self._b = io.BytesIO(body)
        self.status = status
        self.headers = {"Content-Type": ctype}
        if location:
            self.headers["Location"] = location

    def read(self, n=-1):
        return self._b.read(n)

    def close(self):
        pass


class OG1501(unittest.TestCase):
    def test_og15_01_config_loads_and_checks_key(self):
        print("Canary check: PROXY = LOCKED -> allowlist")
        cfg = op.load_config(write_config(good_config()))
        self.assertEqual(cfg["listen_port"], 8080)
        self.assertEqual(cfg["allowed_host_suffixes"], ["example.com"])
        self.assertTrue(op.key_ok(KEY, cfg["key_sha256"]))
        self.assertFalse(op.key_ok("wrong", cfg["key_sha256"]))
        self.assertFalse(op.key_ok("", cfg["key_sha256"]))
        self.assertFalse(op.key_ok(None, cfg["key_sha256"]))

    def test_og15_01_refuses_empty_allowlist(self):
        for bad in (good_config(allowed_host_suffixes=[]), good_config(key_sha256=""), good_config(listen_port=80),
                    good_config(listen_port=70000), good_config(allowed_host_suffixes=["", "."])):
            with self.assertRaises(op.ProxyConfigError):
                op.load_config(write_config(bad))
        c = good_config()
        del c["key_sha256"]
        with self.assertRaises(op.ProxyConfigError):
            op.load_config(write_config(c))
        with self.assertRaises(op.ProxyConfigError):
            op.load_config("/nonexistent/config.json")

    def test_og15_01_example_config_is_locked_until_filled_in(self):
        with self.assertRaises(op.ProxyConfigError):
            op.load_config(os.path.join(HERE, "config.example.json"))


class OG1502(unittest.TestCase):
    def test_og15_02_allows_listed_host(self):
        self.assertEqual(op.check_target("https://cdn.example.com/a/b.m3u8?x=1#f", SUFFIXES, PUBLIC),
                         "https://cdn.example.com/a/b.m3u8?x=1")
        self.assertEqual(op.check_target("http://example.com:80/x", SUFFIXES, PUBLIC), "http://example.com:80/x")

    def test_og15_02_refuses_private_ip_and_lookalike_host(self):
        bad = [
            ("https://evil-example.com/x", PUBLIC), ("https://example.com.evil.net/x", PUBLIC),
            ("ftp://example.com/x", PUBLIC), ("https://example.com:8443/x", PUBLIC),
            ("https://user:pw@example.com/x", PUBLIC), ("", PUBLIC), ("https:///x", PUBLIC),
            ("https://example.com/x", lambda h: ["127.0.0.1"]),
            ("https://example.com/x", lambda h: ["10.0.0.5"]),
            ("https://example.com/x", lambda h: ["169.254.169.254"]),
            ("https://example.com/x", lambda h: ["93.184.216.34", "192.168.1.1"]),
            ("https://example.com/x", lambda h: ["::1"]),
            ("https://example.com/x", lambda h: ["::ffff:127.0.0.1"]),
            ("https://example.com/x", lambda h: ["224.0.0.1"]),
            ("https://example.com/x", lambda h: []),
        ]
        for url, res in bad:
            with self.assertRaises(op.ProxyRefused, msg=url):
                op.check_target(url, SUFFIXES, res)


BASE = "https://cdn.example.com/live/index.m3u8"
PB = "https://proxy.test"


class OG1503(unittest.TestCase):
    def test_og15_03_rewrites_relative_and_absolute(self):
        text = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\nhttps://other.example.com/seg2.ts\n"
        out = op.rewrite_m3u8(text, BASE, PB, "k1", SUFFIXES)
        lines = out.split("\n")
        self.assertEqual(lines[0:3], ["#EXTM3U", "#EXT-X-VERSION:3", "#EXTINF:6,"])
        self.assertEqual(lines[3], PB + "/hls?u=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg1.ts&k=k1")
        self.assertEqual(lines[5], PB + "/hls?u=https%3A%2F%2Fother.example.com%2Fseg2.ts&k=k1")
        self.assertTrue(out.endswith("\n"))
        self.assertIn("#OMNIPROXY-SKIPPED", op.rewrite_m3u8("#EXTM3U\nhttps://evil.net/x.ts\n", BASE, PB, "k1", SUFFIXES))

    def test_og15_03_rewrites_key_and_map_uris(self):
        text = '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1\r\n#EXT-X-MAP:URI="https://cdn.example.com/init.mp4"\r\n#EXT-X-MAP:URI="https://evil.net/i.mp4"\r\n'
        out = op.rewrite_m3u8(text, BASE, PB, "k1", SUFFIXES)
        lines = out.split("\r\n")
        self.assertTrue(lines[0].startswith('#EXT-X-KEY:METHOD=AES-128,URI="' + PB + "/hls?u="))
        self.assertTrue(lines[0].endswith('",IV=0x1'))
        self.assertIn("init.mp4".replace(".", "."), lines[1])
        self.assertEqual(lines[2], "#OMNIPROXY-SKIPPED")


def start(cfg, fetch, resolve=PUBLIC, clock=None):
    kw = {"clock": clock} if clock else {}
    server = op.make_server(cfg, resolve=resolve, fetch=fetch, port=0, **kw)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def get(url, headers=None, method="GET"):
    req = urllib.request.Request(url, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read(), r.headers
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers


class OG1504(unittest.TestCase):
    def test_og15_04_health_and_auth(self):
        cfg = op.load_config(write_config(good_config()))
        calls = []

        def fetch(url):
            calls.append(url)
            if url.endswith(".m3u8"):
                return 200, {"Content-Type": "application/vnd.apple.mpegurl"}, FakeResp(b"#EXTM3U\nseg.ts\n")
            if url.endswith("/old.ts"):
                return 302, {"Location": "https://cdn.example.com/new.ts"}, FakeResp(b"", 302, location="https://cdn.example.com/new.ts")
            if url.endswith("/bad.ts"):
                return 302, {"Location": "http://127.0.0.1/x"}, FakeResp(b"", 302, location="http://127.0.0.1/x")
            return 200, {"Content-Type": "video/mp2t"}, FakeResp(b"x" * 200000)

        server, base = start(cfg, fetch)
        try:
            st, body, h = get(base + "/health")
            self.assertEqual(st, 200)
            j = json.loads(body)
            self.assertTrue(j["ok"])
            self.assertEqual(j["version"], "0.1.0")
            self.assertIsNone(j["upstream_ms"])
            self.assertEqual(h["Access-Control-Allow-Origin"], "*")
            u = "https%3A%2F%2Fcdn.example.com%2Flive%2Findex.m3u8"
            self.assertEqual(get(f"{base}/hls?u={u}&k=wrong")[0], 403)
            self.assertEqual(get(f"{base}/hls?u={u}")[0], 403)
            self.assertEqual(calls, [])
            st, body, _ = get(f"{base}/hls?u={u}&k={KEY}", {"Host": "proxy.test", "X-Forwarded-Proto": "https"})
            self.assertEqual(st, 200)
            self.assertIn(b"https://proxy.test/hls?u=https%3A%2F%2Fcdn.example.com%2Flive%2Fseg.ts&k=" + KEY.encode(), body)
            self.assertIsNotNone(json.loads(get(base + "/health")[1])["upstream_ms"])
            st, body, _ = get(f"{base}/hls?u=https%3A%2F%2Fcdn.example.com%2Fa.ts&k={KEY}")
            self.assertEqual((st, len(body)), (200, 200000))
            st, body, _ = get(f"{base}/hls?u=https%3A%2F%2Fcdn.example.com%2Fold.ts&k={KEY}")
            self.assertEqual(st, 200)
            st, body, _ = get(f"{base}/hls?u=https%3A%2F%2Fcdn.example.com%2Fbad.ts&k={KEY}")
            self.assertEqual(st, 403)
            st, body, _ = get(f"{base}/hls?u=https%3A%2F%2Fevil.net%2Fa.ts&k={KEY}")
            self.assertEqual(st, 403)
            self.assertIn(b"host not allowlisted", body)
            self.assertEqual(get(base + "/health", method="POST")[0], 405)
            self.assertEqual(get(base + "/nothing")[0], 404)
            self.assertTrue(all(KEY not in repr(x) for x in server.state.logs))
            self.assertTrue(all(len(x) == 2 for x in server.state.logs))
        finally:
            server.shutdown()
            server.server_close()

    def test_og15_04_rate_limit_returns_429(self):
        cfg = op.load_config(write_config(good_config(max_requests_per_minute=3)))
        server, base = start(cfg, lambda url: (200, {"Content-Type": "video/mp2t"}, FakeResp(b"abc")))
        try:
            u = f"{base}/hls?u=https%3A%2F%2Fcdn.example.com%2Fa.ts&k={KEY}"
            codes = [get(u)[0] for _ in range(5)]
            self.assertEqual(codes, [200, 200, 200, 429, 429])
            self.assertEqual(get(base + "/health")[0], 200)  # health is not limited
        finally:
            server.shutdown()
            server.server_close()

    def test_og15_04_rate_limiter_window_resets(self):
        now = [0.0]
        rl = op.RateLimiter(2, clock=lambda: now[0])
        self.assertTrue(rl.allow("a"))
        self.assertTrue(rl.allow("a"))
        self.assertFalse(rl.allow("a"))
        self.assertTrue(rl.allow("b"))
        now[0] = 61
        self.assertTrue(rl.allow("a"))


class OG1505(unittest.TestCase):
    def test_og15_05_cloud_init_has_no_secrets_and_sets_service(self):
        import re
        text = open(os.path.join(HERE, "deploy", "cloud-init.sh"), encoding="utf-8").read()
        self.assertIn("Restart=always", text)
        self.assertIn("sslip.io", text)
        self.assertIn("127.0.0.1:8080", text)
        self.assertIn('OMNI_RELEASE_URL=""', text)
        self.assertIn('OMNI_KEY_SHA256=""', text)
        self.assertIsNone(re.search(r"[0-9a-fA-F]{64}", text))
        self.assertIsNone(re.search(r"(?i)(password|secret|token)\s*=\s*\S", text))
        self.assertIn("omniproxy.py", text)
        self.assertIn("config.example.json", text)
        self.assertIn("443", text)


if __name__ == "__main__":
    unittest.main()
