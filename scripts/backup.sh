#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/deploy/.env"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
STAMP="$(date +%Y%m%d_%H%M%S)"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE tidak ditemukan." >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

mkdir -p "$BACKUP_DIR"

CONTAINER_CLI="${CONTAINER_CLI:-$(docker info >/dev/null 2>&1 && echo docker || echo podman)}"
COMPOSE_CMD=("$CONTAINER_CLI" compose --env-file "$ENV_FILE" -f "$ROOT_DIR/deploy/docker-compose.yml")

echo "==> [1/2] Backup PostgreSQL schema 'app' -> $BACKUP_DIR/app_${STAMP}.dump"
"${COMPOSE_CMD[@]}" exec -T postgres pg_dump \
  -U "${POSTGRES_USER}" \
  -d "${POSTGRES_DB}" \
  --schema=app \
  -Fc \
  > "$BACKUP_DIR/app_${STAMP}.dump"

echo "==> [2/2] Backup volume media SeaweedFS -> $BACKUP_DIR/seaweedfs_${STAMP}.tar.gz"
"${COMPOSE_CMD[@]}" exec -T seaweedfs tar -czf - -C /data . > "$BACKUP_DIR/seaweedfs_${STAMP}.tar.gz"

echo "==> Membersihkan backup lebih lama dari ${RETENTION_DAYS} hari..."
find "$BACKUP_DIR" -type f \( -name "app_*.dump" -o -name "seaweedfs_*.tar.gz" \) -mtime +"$RETENTION_DAYS" -delete

echo "==> Backup selesai:"
ls -lh "$BACKUP_DIR/app_${STAMP}.dump" "$BACKUP_DIR/seaweedfs_${STAMP}.tar.gz"
