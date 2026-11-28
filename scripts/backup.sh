#!/usr/bin/env bash
# Back up the database (pg_dump, custom format) and the processed videos.
# Keeps the newest $KEEP backups (default 7) in $BACKUP_DIR (default ./backups).
#
#   ./scripts/backup.sh
#   BACKUP_DIR=/mnt/backup KEEP=14 ./scripts/backup.sh
#
# Cron example (daily at 03:30):
#   30 3 * * * cd /home/ubuntu/projects/videos && ./scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP="${KEEP:-7}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/vr-$STAMP"

mkdir -p "$OUT"
echo "[$(date -Is)] backing up to $OUT"

# 1. database
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$OUT/db.dump"

# 2. processed videos (HLS + thumbnails). Video is already compressed, so no gzip;
#    in-progress uploads are skipped.
tar -C data -cf "$OUT/videos.tar" --exclude='videos/_uploads' videos

du -sh "$OUT" | awk '{print "size: " $1}'

# 3. retention: keep the newest $KEEP backup folders
mapfile -t old < <(find "$BACKUP_DIR" -maxdepth 1 -type d -name 'vr-*' -printf '%f\n' | sort -r | tail -n +"$((KEEP + 1))")
for d in "${old[@]}"; do
  [ -n "$d" ] && rm -r -- "${BACKUP_DIR:?}/$d" && echo "removed old backup $d"
done
echo "[$(date -Is)] done"
