#!/usr/bin/env bash
# Save a dated copy of the password vault (Vaultwarden): every login, card and note, both
# accounts and the shared collection. See docs/22.
# Usage: scripts/backup-vault.sh [destination folder] [how many copies to keep, default 30]
# The copy is as locked as the vault itself: it opens only with a master password.
# Put the destination on another disk or machine; a copy beside the vault is lost with it.
set -euo pipefail
cd "$(dirname "$0")/.."

STACK_DIR="${STACK_DIR:-./stack}"
if [ -f .env ]; then
  value=$(grep -E '^STACK_DIR=' .env | tail -n1 | cut -d= -f2- | tr -d '\r' || true)
  [ -n "${value:-}" ] && STACK_DIR="$value"
fi
VAULT="$STACK_DIR/vaultwarden"
DEST="${1:-./backups}"
KEEP="${2:-30}"

if [ ! -f "$VAULT/db.sqlite3" ]; then
  echo "No vault found at $VAULT" >&2
  exit 1
fi
mkdir -p "$DEST"
STAMP=$(date +%Y-%m-%d-%H%M)
OUT="$DEST/vault-$STAMP.tar.gz"

# The vault writes a whole, consistent copy of its own database (db_<date>_<time>.sqlite3) while it keeps running.
before=$(ls "$VAULT"/db_*.sqlite3 2>/dev/null || true)
docker exec vaultwarden /vaultwarden backup >/dev/null
snapshot=$(comm -13 <(printf '%s\n' "$before" | sort) <(ls "$VAULT"/db_*.sqlite3 | sort) | tail -n1)
if [ -z "$snapshot" ]; then
  echo "The vault did not write its database copy; nothing was saved." >&2
  exit 1
fi

# The database copy, plus what is kept beside it: attached files, the sign-in keys and saved settings.
parts=("$(basename "$snapshot")")
for extra in attachments sends config.json rsa_key.pem rsa_key.pub.pem; do
  [ -e "$VAULT/$extra" ] && parts+=("$extra")
done
( umask 077; tar -czf "$OUT" -C "$VAULT" "${parts[@]}" )
rm -f "$snapshot"

# Keep the newest copies only.
ls -1t "$DEST"/vault-*.tar.gz | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f "$old"; done
echo "Saved $OUT"
