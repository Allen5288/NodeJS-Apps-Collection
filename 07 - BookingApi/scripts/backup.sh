#!/usr/bin/env bash
# backup.sh — back up BookingApi's booking file.
#
# Day 5 (deploy notes). The booking file is the business: lose
# data/bookings.json and the salon loses the day's appointments.
# This script copies it to a timestamped file under backups/ and
# deletes backups older than KEEP_DAYS, so a daily cron never
# fills the disk. The store's atomic writes (temp file + rename)
# mean the copy never catches a half-written file.
#
# Run it by hand, or from cron once a day:
#   0 2 * * * bash /opt/bookingapi/scripts/backup.sh >> /var/log/bookingapi-backup.log 2>&1
# (via bash: files created in the GitHub web UI are not
# executable, so the script is written to run under bash too —
# `chmod +x scripts/backup.sh` after a clone if you prefer.)
#
# Restore is one copy back (stop the server first, so it does not
# overwrite the restored file on its next save):
#   cp backups/bookings-2026-11-29-020000.json data/bookings.json
#
# Env overrides (all optional):
#   BOOKING_DATA_FILE       file to back up (default: <api>/data/bookings.json)
#   BOOKING_BACKUP_DIR      where backups go (default: <api>/backups)
#   BOOKING_BACKUP_KEEP_DAYS  how many days of backups to keep (default: 7)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

DATA_FILE="${BOOKING_DATA_FILE:-$API_DIR/data/bookings.json}"
BACKUP_DIR="${BOOKING_BACKUP_DIR:-$API_DIR/backups}"
KEEP_DAYS="${BOOKING_BACKUP_KEEP_DAYS:-7}"

if [ ! -f "$DATA_FILE" ]; then
  echo "backup: no booking file yet at $DATA_FILE — nothing to back up"
  exit 0
fi

# The copy is only a backup if it parses: a corrupt source file
# must be noticed here, not discovered on restore day.
node -e "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf-8'))" "$DATA_FILE"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y-%m-%d-%H%M%S)"
DEST="$BACKUP_DIR/bookings-$STAMP.json"
cp "$DATA_FILE" "$DEST"
echo "backup: $DATA_FILE -> $DEST"

# Prune backups older than KEEP_DAYS (find -mtime counts whole
# 24-hour periods, so +7 keeps roughly the last 7 days).
find "$BACKUP_DIR" -name 'bookings-*.json' -type f -mtime "+$KEEP_DAYS" -delete
echo "backup: pruned backups older than $KEEP_DAYS days in $BACKUP_DIR"
