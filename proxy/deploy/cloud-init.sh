#!/bin/bash
# OmniGuide US proxy: one-step setup for the owner's Oracle Cloud VM (US region, Ubuntu).
# Paste this whole script once into Oracle's "initialization script" box when creating the VM,
# after filling in the two lines below. See proxy/README.md.
set -eu

# --- fill these in (the second one is a fingerprint of your key, never the key itself) ---
OMNI_RELEASE_URL=""
OMNI_KEY_SHA256=""
# -----------------------------------------------------------------------------------------

if [ -z "$OMNI_RELEASE_URL" ] || [ -z "$OMNI_KEY_SHA256" ]; then
  echo "Fill in OMNI_RELEASE_URL and OMNI_KEY_SHA256 first." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y python3 curl debian-keyring debian-archive-keyring apt-transport-https gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y
apt-get install -y caddy

id omniproxy >/dev/null 2>&1 || useradd --system --home /opt/omniproxy --shell /usr/sbin/nologin omniproxy
mkdir -p /opt/omniproxy /etc/omniproxy
curl -fsSL "$OMNI_RELEASE_URL/omniproxy.py" -o /opt/omniproxy/omniproxy.py
curl -fsSL "$OMNI_RELEASE_URL/config.example.json" -o /etc/omniproxy/config.example.json

python3 - "$OMNI_KEY_SHA256" <<'PY'
import json, sys
cfg = json.load(open("/etc/omniproxy/config.example.json"))
cfg["key_sha256"] = sys.argv[1]
json.dump(cfg, open("/etc/omniproxy/config.json", "w"), indent=2)
PY
chown -R omniproxy:omniproxy /opt/omniproxy
chown root:omniproxy /etc/omniproxy/config.json
chmod 640 /etc/omniproxy/config.json

cat > /etc/systemd/system/omniproxy.service <<'UNIT'
[Unit]
Description=OmniGuide US proxy
After=network-online.target
Wants=network-online.target

[Service]
User=omniproxy
ExecStart=/usr/bin/python3 /opt/omniproxy/omniproxy.py /etc/omniproxy/config.json
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

PUBLIC_IP="$(curl -fsS https://api.ipify.org)"
HOST="$(echo "$PUBLIC_IP" | tr '.' '-').sslip.io"
cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
	reverse_proxy 127.0.0.1:8080
}
CADDY

# Open the web ports in the VM's own firewall (Oracle's network rules must also allow 443; see README).
if command -v firewall-cmd >/dev/null 2>&1; then
  firewall-cmd --permanent --add-port=80/tcp --add-port=443/tcp && firewall-cmd --reload
else
  iptables -I INPUT -p tcp --dport 443 -j ACCEPT
  iptables -I INPUT -p tcp --dport 80 -j ACCEPT
  command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save || true
fi

systemctl daemon-reload
systemctl enable --now omniproxy
systemctl restart caddy
echo "OmniGuide proxy is up at https://$HOST (check https://$HOST/health)"
