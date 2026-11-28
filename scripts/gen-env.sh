#!/usr/bin/env bash
# Create .env from .env.example with freshly generated secrets (never overwrites an existing .env).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  echo ".env already exists; not overwriting" >&2
  exit 1
fi
pw() { openssl rand -base64 "$1" | tr -d '/+=\n'; }
sed \
  -e "s|^OWNER_PASSWORD=.*|OWNER_PASSWORD=$(pw 18)|" \
  -e "s|^SESSION_SECRET=.*|SESSION_SECRET=$(pw 48)|" \
  -e "s|^MEDIA_SECRET=.*|MEDIA_SECRET=$(pw 48)|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" \
  .env.example > .env
chmod 600 .env
echo "Wrote .env. Set OWNER_EMAIL, and note OWNER_PASSWORD before first start."
