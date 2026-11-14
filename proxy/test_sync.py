import json
import os
import tempfile
import unittest
import urllib.error
import urllib.request

import omniproxy as op
from test_omniproxy import KEY, good_config, write_config
import threading


def item(**over):
    row = {"key": "show-1", "kind": "title", "positionS": 120, "watchedAtMs": 1760000000000, "device": "phone", "label": "Example Show"}
    row.update(over)
    return row


def start(path):
    cfg = op.load_config(write_config(good_config()))
    server = op.make_server(cfg, port=0, resume_path=path)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def call(url, method="GET", body=None):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class OG1701(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "sub", "resume.json")
        self.server, self.base = start(self.path)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.dir.cleanup()

    def test_og17_01_sync_round_trip(self):
        url = f"{self.base}/sync?k={KEY}"
        self.assertEqual(json.loads(call(url)[1]), {"items": []})
        body = {"items": [item(), item(key="chan-1", kind="channel", positionS=0, device="tv", label="Example News 24")]}
        status, _ = call(url, "PUT", body)
        self.assertEqual(status, 200)
        got = json.loads(call(url)[1])
        self.assertEqual(got, body)
        self.assertEqual(json.load(open(self.path)), body)
        self.assertEqual([f for f in os.listdir(os.path.dirname(self.path)) if ".tmp" in f], [])
        call(url, "PUT", {"items": [item(label="Replaced")]})
        self.assertEqual(json.loads(call(url)[1])["items"][0]["label"], "Replaced")
        self.assertEqual(len(json.loads(call(url)[1])["items"]), 1)

    def test_og17_01_refuses_bad_body_and_key(self):
        good = f"{self.base}/sync?k={KEY}"
        self.assertEqual(call(f"{self.base}/sync?k=wrong")[0], 403)
        self.assertEqual(call(f"{self.base}/sync")[0], 403)
        self.assertEqual(call(f"{self.base}/sync?k=wrong", "PUT", {"items": []})[0], 403)
        self.assertFalse(os.path.exists(self.path))
        self.assertEqual(call(good, "PUT", {"items": [item() for _ in range(51)]})[0], 400)
        self.assertEqual(call(good, "PUT", b"not json")[0], 400)
        self.assertEqual(call(good, "PUT", {"nope": []})[0], 400)
        self.assertEqual(call(good, "PUT", {"items": [item(kind="movie")]})[0], 400)
        self.assertEqual(call(good, "PUT", {"items": [item(device="fridge")]})[0], 400)
        self.assertEqual(call(good, "PUT", {"items": [item(positionS=-1)]})[0], 400)
        self.assertEqual(call(good, "PUT", {"items": [item(label="x" * 70000)]})[0], 400)
        self.assertEqual(call(good, "PUT", {"items": ["text"]})[0], 400)
        self.assertFalse(os.path.exists(self.path))
        self.assertEqual(call(good, "PUT", {"items": []})[0], 200)


if __name__ == "__main__":
    unittest.main()
