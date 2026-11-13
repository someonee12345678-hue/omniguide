#!/usr/bin/env python3
"""Reference implementation of the OmniGuide ledger hash rules.

Any agent (Gemini, Muse, CI) can use this to seal or verify ledger entries
and get byte-identical hashes to the Android app.

  python3 tools/ledger_vectors.py            # print test vectors
  python3 tools/ledger_vectors.py verify F   # verify a JSON-lines ledger file
"""
import hashlib, json, sys

GENESIS = "0" * 64

def canonical(obj):
    def check(o):
        if isinstance(o, float):
            raise ValueError("ledger numbers must be whole numbers")
        if isinstance(o, dict):
            for v in o.values(): check(v)
        if isinstance(o, list):
            for v in o: check(v)
    check(obj)
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

def hash_of(entry):
    body = {k: v for k, v in entry.items() if k != "integrity"}
    return hashlib.sha256(canonical(body).encode("utf-8")).hexdigest()

def seal(entry, prev_hash):
    body = {k: v for k, v in entry.items() if k != "integrity"}
    return {**body, "integrity": {"hash": hash_of(body), "prev_hash": prev_hash}}

def verify(entries, start=GENESIS):
    prev = start
    for i, e in enumerate(entries):
        integ = e.get("integrity")
        if not integ: return (False, i, "missing integrity block")
        if integ.get("prev_hash") != prev: return (False, i, "broken link")
        if integ.get("hash") != hash_of(e): return (False, i, "content changed")
        prev = integ["hash"]
    return (True, len(entries), prev)

VECTOR_ENTRIES = [
    {"entry_id": "01JCX4M8Q2W7Z9K3R5T6Y8B1N0", "agent": "app", "kind": "app_start",
     "status": "green", "rag": {"summary": "App started", "keywords": ["startup"]}},
    {"entry_id": "01JCX4M8Q2W7Z9K3R5T6Y8B1N1", "agent": "app", "kind": "stream_event",
     "status": "grey", "payload": {"channel": "CBC News \"Live\"", "bitrate_kbps": 4500, "ok": True},
     "rag": {"summary": "Tab\there, new\nline, café ✓", "keywords": []}},
]

if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "verify":
        with open(sys.argv[2], encoding="utf-8") as f:
            entries = [json.loads(l) for l in f if l.strip()]
        print(verify(entries))
        sys.exit(0)
    prev = GENESIS
    for e in VECTOR_ENTRIES:
        print("CANON", canonical(e))
        s = seal(e, prev)
        print("HASH ", s["integrity"]["hash"])
        prev = s["integrity"]["hash"]
