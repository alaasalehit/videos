#!/bin/sh
# Make sure the bind-mounted data dir is writable, then drop root.
set -e
DATA_DIR="${DATA_DIR:-/data/videos}"
mkdir -p "$DATA_DIR"
if [ "$(id -u)" = "0" ]; then
  chown node:node "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
