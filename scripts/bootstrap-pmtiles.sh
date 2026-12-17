#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASEMAP_DIR="$ROOT_DIR/data/basemap"
PMTILES_OUT="$BASEMAP_DIR/indonesia.pmtiles"
VERSION_FILE="$BASEMAP_DIR/version.json"
# Bounding box seluruh Indonesia (Sabang sampai Merauke, Miangas sampai Rote)
ID_BBOX="${ID_BBOX:-94.9,-11.1,141.1,6.2}"
MAX_ZOOM="${PMTILES_MAX_ZOOM:-15}"
MIN_FREE_KB="${PMTILES_MIN_FREE_KB:-4194304}" # 4 GiB

mkdir -p "$BASEMAP_DIR"

check_disk_space() {
  local avail_kb
  avail_kb="$(df -Pk "$BASEMAP_DIR" | awk 'NR==2 {print $4}')"
  if [[ -n "$avail_kb" && "$avail_kb" -lt "$MIN_FREE_KB" ]]; then
    echo "ERROR: Sisa disk di $BASEMAP_DIR terlalu kecil ($((avail_kb / 1024)) MB < $((MIN_FREE_KB / 1024)) MB). Batalkan demi keamanan DB." >&2
    exit 1
  fi
}

echo "==> 1/2: Menyiapkan font glyphs & sprites self-hosted (protomaps/basemaps-assets)..."
if [[ ! -d "$BASEMAP_DIR/fonts" || ! -d "$BASEMAP_DIR/sprites" || "${FORCE_DOWNLOAD:-0}" == "1" ]]; then
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  curl -fSL "https://github.com/protomaps/basemaps-assets/archive/refs/heads/main.tar.gz" -o "$TMP_DIR/assets.tar.gz"
  tar -xzf "$TMP_DIR/assets.tar.gz" -C "$TMP_DIR"
  rm -rf "$BASEMAP_DIR/fonts" "$BASEMAP_DIR/sprites"
  mv "$TMP_DIR/basemaps-assets-main/fonts" "$BASEMAP_DIR/fonts"
  mv "$TMP_DIR/basemaps-assets-main/sprites" "$BASEMAP_DIR/sprites"
  echo "    Fonts & sprites tersimpan di $BASEMAP_DIR/{fonts,sprites}"
else
  echo "    Fonts & sprites sudah ada (set FORCE_DOWNLOAD=1 untuk update)."
fi

echo "==> 2/2: Mengekstrak basemap OSM Indonesia ($ID_BBOX, maxzoom=$MAX_ZOOM)..."
if [[ -f "$PMTILES_OUT" && "${FORCE_DOWNLOAD:-0}" != "1" ]]; then
  echo "    $PMTILES_OUT sudah ada ($(du -h "$PMTILES_OUT" | cut -f1)). Lewati."
  exit 0
fi

check_disk_space

# Pastikan CLI pmtiles tersedia
PMTILES_BIN="$(command -v pmtiles || true)"
if [[ -z "$PMTILES_BIN" ]]; then
  if command -v go >/dev/null 2>&1; then
    echo "    Menginstal go-pmtiles CLI..."
    go install github.com/protomaps/go-pmtiles/v3/cmd/pmtiles@latest
    PMTILES_BIN="$(go env GOPATH)/bin/pmtiles"
  else
    echo "ERROR: CLI 'pmtiles' dan 'go' tidak ditemukan. Instal go-pmtiles terlebih dahulu." >&2
    exit 1
  fi
fi

if [[ -n "${PROTOMAPS_BUILD_KEY:-}" ]]; then
  LATEST_KEY="$PROTOMAPS_BUILD_KEY"
else
  # Ambil build terbaru dari metadata publik Protomaps
  LATEST_KEY="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | grep -oE '"key"[[:space:]]*:[[:space:]]*"[^"]+\.pmtiles"' | tail -n 1 | sed -E 's/.*"([^"]+\.pmtiles)"/\1/')"
fi

if [[ -z "$LATEST_KEY" ]]; then
  echo "ERROR: Gagal menentukan build Protomaps terbaru. Set PROTOMAPS_BUILD_KEY=YYYYMMDD.pmtiles secara manual." >&2
  exit 1
fi

SRC_URL="https://build.protomaps.com/${LATEST_KEY}"
echo "    Mengambil slice Indonesia dari ${SRC_URL} ..."
rm -f "${PMTILES_OUT}.tmp"
"$PMTILES_BIN" extract "$SRC_URL" "${PMTILES_OUT}.tmp" --bbox="$ID_BBOX" --maxzoom="$MAX_ZOOM"

echo "    Memvalidasi integritas header PMTiles..."
"$PMTILES_BIN" show "${PMTILES_OUT}.tmp" >/dev/null

mv "${PMTILES_OUT}.tmp" "$PMTILES_OUT"

BUILD_RAW="${LATEST_KEY%.pmtiles}"
if [[ "$BUILD_RAW" =~ ^([0-9]{4})([0-9]{2})([0-9]{2})$ ]]; then
  BUILD_DATE="${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]}"
else
  BUILD_DATE="$(date -u +%Y-%m-%d)"
fi
NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
SIZE_BYTES="$(stat -c %s "$PMTILES_OUT" 2>/dev/null || echo 0)"

cat > "${VERSION_FILE}.tmp" <<EOF
{"build_key":"${BUILD_RAW}","build_date":"${BUILD_DATE}","source_url":"${SRC_URL}","updated_at":"${NOW_ISO}","size_bytes":${SIZE_BYTES}}
EOF
mv "${VERSION_FILE}.tmp" "$VERSION_FILE"

echo "==> Selesai: ${PMTILES_OUT} ($(du -h "$PMTILES_OUT" | cut -f1), build ${BUILD_DATE})"
