#!/usr/bin/env bash
# One-time setup on the EC2 box. Paste once:
#   cd /opt/gfc/app && git pull -q && sudo bash deploy/install-autodeploy.sh
# After this, every merge to main goes live on its own within a few minutes.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
install -m 0644 "$HERE/gfc-autodeploy.service" /etc/systemd/system/gfc-autodeploy.service
install -m 0644 "$HERE/gfc-autodeploy.timer" /etc/systemd/system/gfc-autodeploy.timer
chmod +x "$HERE/autodeploy.sh"
systemctl daemon-reload
systemctl enable --now gfc-autodeploy.timer
echo "Auto-deploy installed. Running the first deploy now (a few minutes)..."
systemctl start gfc-autodeploy.service || true
journalctl -u gfc-autodeploy.service -n 15 --no-pager
