#!/usr/bin/env bash
# Pull the latest code and restart the game, keeping your settings.
#   bash TiktokApps/arcade/deploy/update.sh
# Your /etc/arena/*.env files, tuned weights, hall of fame and recordings stay.
set -euo pipefail
REPO_DIR=$(cd "$(dirname "$0")/../.." && pwd)
cd "$REPO_DIR"
# Optional: a branch to switch to first. Examples:
#   bash ~/TiktokApps/arcade/deploy/update.sh arena-v1-stable              (old arena only, revert)
#   bash ~/TiktokApps/arcade/deploy/update.sh claude/confident-pascal-8nd2c3 (latest: arena + gate)
# The copy of this script on arena-v1-stable is older and ignores the argument, so
# to come back from the revert, switch branch with git first (see GOOGLE_CLOUD.md).
# With no argument it updates whatever branch is checked out now.
BRANCH="${1:-}"
if [ -n "$BRANCH" ]; then
  git fetch origin "$BRANCH"
  git checkout "$BRANCH" 2>/dev/null || git checkout -b "$BRANCH" "origin/$BRANCH"
fi
echo "Branch: $(git rev-parse --abbrev-ref HEAD)"
git pull --ff-only origin "$(git rev-parse --abbrev-ref HEAD)"
sudo rsync -a --delete --exclude node_modules --exclude arcade/config --exclude arcade/data --exclude arcade/recordings --exclude "arcade/public/assets/*" "$REPO_DIR/" /opt/arena/
sudo cp /opt/arena/arcade/deploy/arena-server.service /opt/arena/arcade/deploy/arena-broadcast.service /etc/systemd/system/
git log --oneline -1 | sudo tee /opt/arena/arcade/VERSION >/dev/null
sudo chown -R arena:arena /opt/arena
sudo -u arena bash -c 'cd /opt/arena/arcade && npm ci --omit=dev --no-audit --no-fund'
sudo systemctl daemon-reload
sudo systemctl restart arena-server
sleep 3
echo "Updated to $(git log --oneline -1)"
curl -s localhost:3000/api/health; echo
echo "Your director (control panel) link:  bash ~/TiktokApps/arcade/deploy/director-link.sh"
