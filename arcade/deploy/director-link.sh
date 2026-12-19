#!/usr/bin/env bash
# Print your director (control panel) link, ready to click or bookmark.
#   bash ~/TiktokApps/arcade/deploy/director-link.sh          show the link
#   bash ~/TiktokApps/arcade/deploy/director-link.sh --new    make a new key, then show the link
# The key stays on this VM (/etc/arena/arena.env). Keep the link private: do not
# paste it in TikTok chat, on stream, or in a chat with anyone (including an AI).
set -euo pipefail
ENV_FILE=${ENV_FILE:-/etc/arena/arena.env}
sudo test -f "$ENV_FILE" || { echo "No $ENV_FILE on this machine. Run this on the game VM."; exit 1; }

# The public address Caddy serves (set up by https-setup.sh), else <ip-with-dashes>.sslip.io
HOST=""
if [ -f /etc/caddy/Caddyfile ]; then
  HOST=$(awk 'NF && $1 !~ /^#/ { print $1; exit }' /etc/caddy/Caddyfile)
fi
IP=$(curl -fs -m 3 -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip || true)
if [ -n "$IP" ] && [ -n "$HOST" ] && [[ "$HOST" == *.sslip.io ]] && [ "$HOST" != "${IP//./-}.sslip.io" ]; then
  echo "WARNING: this VM's public IP is now ${IP}, but the HTTPS address still points at ${HOST}."
  echo "That old address now reaches some other machine. Fix it with:"
  echo "  sudo bash ~/TiktokApps/arcade/deploy/https-setup.sh"
  echo "then run this script again, and change the LIVE Studio Link to the new address."
  echo "To stop the IP changing: reserve it as a static IP (see GOOGLE_CLOUD.md)."
  HOST="${IP//./-}.sslip.io"
fi
if [ -z "$HOST" ]; then
  HOST=${IP:+${IP//./-}.sslip.io}
fi
if [ -f /etc/caddy/Caddyfile ] && ! grep -Eq 'reverse_proxy[[:space:]]+(127\.0\.0\.1|localhost):3000' /etc/caddy/Caddyfile; then
  echo "WARNING: Caddy does not send the HTTPS address to the game (port 3000):"
  grep -E 'reverse_proxy' /etc/caddy/Caddyfile | sed 's/^/    /'
  echo "Every page will say not found. Fix it with:"
  echo "  sudo bash ~/TiktokApps/arcade/deploy/https-setup.sh"
fi
[ -n "$HOST" ] || HOST="YOUR-SERVER-ADDRESS"

if [ "${1:-}" = "--new" ]; then
  NEW=$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)
  if sudo grep -q '^DIRECTOR_KEY=' "$ENV_FILE"; then
    sudo sed -i "s/^DIRECTOR_KEY=.*/DIRECTOR_KEY=${NEW}/" "$ENV_FILE"
  else
    echo "DIRECTOR_KEY=${NEW}" | sudo tee -a "$ENV_FILE" >/dev/null
  fi
  echo "New director key saved. Restarting the game server (the stage reconnects by itself in a few seconds)..."
  sudo systemctl restart arena-server
  sleep 3
fi

KEY=$(sudo sed -n 's/^DIRECTOR_KEY=//p' "$ENV_FILE" | tail -1 | tr -d '\r' | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//')
echo
if [ -z "$KEY" ] || [ "$KEY" = "REPLACE-WITH-A-LONG-RANDOM-STRING" ]; then
  echo "No director key is set, so anyone with the address can open the controls."
  echo "Make one now:  bash ~/TiktokApps/arcade/deploy/director-link.sh --new"
  echo
  echo "Director (control panel):  https://${HOST}/director"
else
  ENC=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$KEY" 2>/dev/null || echo "$KEY")
  echo "Director (control panel):  https://${HOST}/director?key=${ENC}"
fi
echo "Game screen for LIVE Studio: https://${HOST}/gate?obs&lite   (arena: https://${HOST}/?obs&lite)"
echo
echo "Click or copy the director link, open it on your phone or PC, and bookmark it."
echo "Keep it private: anyone with that link can control the show."
