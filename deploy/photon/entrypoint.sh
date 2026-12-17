#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${PHOTON_DATA_DIR:-/photon/data}"
JAVA_PARAMS="${JAVA_PARAMS:--Xms512m -Xmx1536m}"
PRIMARY_URL="${PHOTON_ID_JSONL_URL:-https://download1.graphhopper.com/public/asia/indonesia/photon-dump-indonesia-1.0-latest.jsonl.zst}"
MIRROR_URL="${PHOTON_ID_MIRROR_URL:-https://r2.koalasec.org/public/asia/indonesia/photon-dump-indonesia-1.0-latest.jsonl.zst}"

run_import() {
  local dump_file="$1"
  local target_dir="$2"
  mkdir -p "$target_dir"
  echo "[photon] Mengimpor dump Indonesia ($dump_file) ke $target_dir ..."
  # shellcheck disable=SC2086
  zstd --stdout -d "$dump_file" | java $JAVA_PARAMS -jar /photon/photon.jar import \
    -import-file - \
    -data-dir "$target_dir" \
    -languages id,en \
    -country-codes id
  echo "[photon] Import selesai."
}

download_dump() {
  local out_file="$1"
  local tmp_file="${out_file}.tmp"
  echo "[photon] Mengunduh dump mingguan Indonesia..."
  if curl -fsSL "$PRIMARY_URL" -o "$tmp_file"; then
    mv "$tmp_file" "$out_file"
    return 0
  fi
  echo "[photon] Sumber utama gagal, mencoba mirror KoalaSec..."
  curl -fsSL "$MIRROR_URL" -o "$tmp_file"
  mv "$tmp_file" "$out_file"
}

if [[ "${1:-serve}" == "import" ]]; then
  if [[ $# -lt 3 ]]; then
    echo "Usage: entrypoint.sh import <dump_file> <target_dir>" >&2
    exit 1
  fi
  run_import "$2" "$3"
  exit 0
fi

mkdir -p "$DATA_DIR"

if [[ ! -d "$DATA_DIR/photon_data/node_1" ]]; then
  DUMP_FILE="$DATA_DIR/photon-dump-indonesia-1.0-latest.jsonl.zst"
  if [[ ! -f "$DUMP_FILE" ]]; then
    download_dump "$DUMP_FILE"
  fi
  run_import "$DUMP_FILE" "$DATA_DIR"
  if [[ ! -f "$DATA_DIR/version.json" ]]; then
    NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    TODAY="$(date -u +%Y-%m-%d)"
    SIZE_BYTES="$(stat -c %s "$DUMP_FILE" 2>/dev/null || echo 0)"
    MD5_VAL="$(md5sum "$DUMP_FILE" | awk '{print $1}')"
    cat > "$DATA_DIR/version.json" <<EOF
{"md5":"$MD5_VAL","dump_date":"$TODAY","source_url":"$PRIMARY_URL","updated_at":"$NOW_ISO","size_bytes":$SIZE_BYTES}
EOF
  fi
fi

echo "[photon] Menjalankan Photon Indonesia di 0.0.0.0:2322 ..."
# shellcheck disable=SC2086
exec java $JAVA_PARAMS -jar /photon/photon.jar serve \
  -data-dir "$DATA_DIR" \
  -listen-ip 0.0.0.0 \
  -listen-port 2322
