# OmniGuide US proxy

A small server on your own free Oracle Cloud VM in a US region. When you turn on "Enable US Content Access" in the app, US channels play through it. Canadian channels never do.

It is locked with a key only you know, fetches only from the allowlisted hosts below, and never fetches private or local addresses. It does not sign in to anything, remove ads or handle DRM.

## Allowed hosts (config.example.json)

Each entry matches the host and its sub-hosts:

- `roku.com`: The Roku Channel
- `samsung.com` and `samsungcloud.tv`: Samsung TV Plus
- `lg.com` and `lgchannels.com`: LG Channels
- `tcl.com`: TCLtv+
- `vizio.com`: VIZIO WatchFree+
- `vidaa.com`: VIDAA Channels

If a service streams from a different content-delivery host, add that host to `allowed_host_suffixes` in `/etc/omniproxy/config.json` on the VM and restart: `sudo systemctl restart omniproxy`.

## Your steps (from a phone browser)

1. Pick a long random key, for example 30 characters. Keep it private. You will type it into the app.
2. Get the key's fingerprint: open any "SHA-256 hash" web page, paste your key, and copy the 64-character result. This is `OMNI_KEY_SHA256`.
3. In Oracle Cloud, create a free "Always Free" Ubuntu VM in a US region.
4. In the VM's network settings, allow incoming TCP ports 80 and 443.
5. In `deploy/cloud-init.sh`, fill in `OMNI_RELEASE_URL` (the omniguide "latest" release download address, which holds `omniproxy.py` and `config.example.json`) and `OMNI_KEY_SHA256`.
6. Paste the whole script into the "initialization script" box when creating the VM, then create it.
7. After a few minutes open `https://<your-ip-with-dashes>.sslip.io/health`. You should see `{"ok": true, ...}`.
8. In the app: Settings, turn on Enable US Content Access, enter that address and your key, then tap "Test US proxy".

## Checks the server makes

- `/health` needs no key and returns `{"ok": true, "version": "0.1.0", "upstream_ms": <last upstream fetch time or null>}`.
- `/hls?u=<url>&k=<key>` needs the right key (403 otherwise) and an allowlisted public host over ports 80 or 443 (403 with a reason otherwise). Redirects are followed up to 3 times and each one is checked again.
- Playlists are rewritten so every segment also goes through the proxy.
- At most `max_requests_per_minute` requests per client (429 after that). Only GET and OPTIONS. The log holds host and status only.

Run the tests with `python3 -I -m unittest discover -s proxy -p "test_*.py"`.
