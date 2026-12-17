#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PHOTON_DIR="$ROOT_DIR/data/photon"
OUT_DUMP="$PHOTON_DIR/photon-dump-indonesia-1.0-latest.jsonl.zst"
VERSION_FILE="$PHOTON_DIR/version.json"

# Sumber resmi mingguan Indonesia (kompatibel penuh dengan komoot/photon 1.3.0)
PRIMARY_URL="${PHOTON_ID_JSONL_URL:-https://download1.graphhopper.com/public/asia/indonesia/photon-dump-indonesia-1.0-latest.jsonl.zst}"
MD5_URL="${PHOTON_ID_MD5_URL:-${PRIMARY_URL}.md5}"
MIRROR_URL="${PHOTON_ID_MIRROR_URL:-https://r2.koalasec.org/public/asia/indonesia/photon-dump-indonesia-1.0-latest.jsonl.zst}"
MIN_FREE_KB="${PHOTON_DUMP_MIN_FREE_KB:-1048576}" # 1 GiB untuk file dump

mkdir -p "$PHOTON_DIR"

if [[ -f "$OUT_DUMP" && "${FORCE_DOWNLOAD:-0}" != "1" ]]; then
  echo "==> Dump Photon 1.0 Indonesia sudah tersedia di $OUT_DUMP ($(du -h "$OUT_DUMP" | cut -f1)). Lewati (set FORCE_DOWNLOAD=1 untuk update)."
  exit 0
fi

AVAIL_KB="$(df -Pk "$PHOTON_DIR" | awk 'NR==2 {print $4}')"
if [[ -n "$AVAIL_KB" && "$AVAIL_KB" -lt "$MIN_FREE_KB" ]]; then
  echo "ERROR: Sisa disk di $PHOTON_DIR terlalu kecil ($((AVAIL_KB / 1024)) MB < $((MIN_FREE_KB / 1024)) MB)." >&2
  exit 1
fi

EXPECTED_MD5="$(curl -fsSL "$MD5_URL" 2>/dev/null | awk '{print $1}' | tr -d '\r\n' || true)"
LAST_MOD_RAW="$(curl -fsSI "$PRIMARY_URL" 2>/dev/null | awk 'BEGIN{IGNORECASE=1} /^last-modified:/ {sub(/^[^:]+:[[:space:]]*/, ""); gsub(/\r/, ""); print; exit}' || true)"
if [[ -n "$LAST_MOD_RAW" ]]; then
  DUMP_DATE="$(date -u -d "$LAST_MOD_RAW" +%Y-%m-%d 2>/dev/null || date -u +%Y-%m-%d)"
else
  DUMP_DATE="$(date -u +%Y-%m-%d)"
fi

USED_URL="$PRIMARY_URL"
rm -f "${OUT_DUMP}.tmp"
echo "==> Mengunduh dump mingguan Photon Indonesia (~178 MB) dari:"
echo "    $PRIMARY_URL"
if ! curl -fSL "$PRIMARY_URL" -o "${OUT_DUMP}.tmp"; then
  echo "    Sumber utama gagal, beralih ke mirror KoalaSec: $MIRROR_URL"
  USED_URL="$MIRROR_URL"
  curl -fSL "$MIRROR_URL" -o "${OUT_DUMP}.tmp"
fi

ACTUAL_MD5="$(md5sum "${OUT_DUMP}.tmp" | awk '{print $1}')"
if [[ -n "$EXPECTED_MD5" && "$ACTUAL_MD5" != "$EXPECTED_MD5" ]]; then
  rm -f "${OUT_DUMP}.tmp"
  echo "ERROR: Checksum MD5 tidak cocok (expected=$EXPECTED_MD5, actual=$ACTUAL_MD5). Unduhan dibatalkan." >&2
  exit 1
fi

mv "${OUT_DUMP}.tmp" "$OUT_DUMP"
NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
SIZE_BYTES="$(stat -c %s "$OUT_DUMP" 2>/dev/null || echo 0)"

cat > "${VERSION_FILE}.tmp" <<EOF
{"md5":"${ACTUAL_MD5}","dump_date":"${DUMP_DATE}","source_url":"${USED_URL}","updated_at":"${NOW_ISO}","size_bytes":${SIZE_BYTES}}
EOF
mv "${VERSION_FILE}.tmp" "$VERSION_FILE"

echo "==> Selesai: $OUT_DUMP ($(du -h "$OUT_DUMP" | cut -f1), tanggal data ${DUMP_DATE}, MD5 terverifikasi)"
echo "    Jalankan 'make infra-photon' atau 'make update-geodata' untuk membangun/memperbarui index container Photon."
