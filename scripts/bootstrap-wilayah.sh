#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DUMP_FILE="${WILAYAH_DUMP:-$ROOT_DIR/wilayah_indonesia_lite.sql.gz}"
ENV_FILE="$ROOT_DIR/deploy/.env"

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "ERROR: Dataset wilayah tidak ditemukan di: $DUMP_FILE" >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  cp "$ROOT_DIR/deploy/.env.example" "$ENV_FILE"
  echo "INFO: Menyalin deploy/.env.example -> deploy/.env"
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

CONTAINER_CLI="${CONTAINER_CLI:-$(docker info >/dev/null 2>&1 && echo docker || echo podman)}"
COMPOSE_CMD=("$CONTAINER_CLI" compose --env-file "$ENV_FILE" -f "$ROOT_DIR/deploy/docker-compose.yml" -f "$ROOT_DIR/deploy/docker-compose.dev.yml")

echo "==> Memeriksa status container postgres..."
"${COMPOSE_CMD[@]}" up -d postgres

echo "==> Menunggu PostgreSQL siap..."
for _ in $(seq 1 30); do
  if "${COMPOSE_CMD[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

HAS_TABLE="$("${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc "SELECT COALESCE(to_regclass('wilayah.regions')::text, '');" | tr -d '[:space:]')"
EXISTING_COUNT="0"
if [[ -n "$HAS_TABLE" ]]; then
  EXISTING_COUNT="$("${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -tAc "SELECT count(*) FROM wilayah.regions;" | tr -d '[:space:]')"
fi

if [[ "${EXISTING_COUNT}" -gt 0 && "${FORCE_RESTORE:-0}" != "1" ]]; then
  echo "==> Schema wilayah sudah terisi (${EXISTING_COUNT} baris). Lewati restore (set FORCE_RESTORE=1 untuk ulang)."
else
  if [[ "${FORCE_RESTORE:-0}" == "1" ]]; then
    echo "==> FORCE_RESTORE=1: Menghapus schema wilayah lama..."
    "${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1 -c "DROP SCHEMA IF EXISTS wilayah CASCADE;"
  fi

  echo "==> Me-restore ${DUMP_FILE} ke PostgreSQL (mohon tunggu 1-3 menit)..."
  gzip -dc "$DUMP_FILE" | "${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1 -q

  echo "==> Menjalankan VACUUM (FREEZE, ANALYZE) pada tabel wilayah..."
  "${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1 \
    -c "VACUUM (FREEZE, ANALYZE) wilayah.regions;" \
    -c "VACUUM (FREEZE, ANALYZE) wilayah.region_geometries_simplified;" \
    -c "VACUUM (FREEZE, ANALYZE) wilayah.region_geom_subdivided;"
fi

echo "==> Verifikasi jumlah wilayah & uji reverse_geocode (Monas, Jakarta):"
"${COMPOSE_CMD[@]}" exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -v ON_ERROR_STOP=1 -c "
  SELECT level, count(*) AS total FROM wilayah.regions GROUP BY level ORDER BY level;
  SELECT region_code, full_name, distance_meters FROM wilayah.reverse_geocode(106.827153, -6.175392, 250);
"
echo "==> Selesai: dataset wilayah Indonesia siap digunakan."
