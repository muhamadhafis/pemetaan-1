#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/deploy/.env"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  set +a
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: 'psql' tidak ditemukan di PATH." >&2
  exit 1
fi

if command -v uv >/dev/null 2>&1; then
  exec uv run --quiet --with duckdb python3 "$ROOT_DIR/scripts/bootstrap-overture-pois.py" "$@"
elif python3 -c "import duckdb" >/dev/null 2>&1; then
  exec python3 "$ROOT_DIR/scripts/bootstrap-overture-pois.py" "$@"
else
  echo "ERROR: Membutuhkan 'uv' (direkomendasikan) atau paket Python 'duckdb'." >&2
  exit 1
fi
