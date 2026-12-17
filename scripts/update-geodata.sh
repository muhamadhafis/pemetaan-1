#!/usr/bin/env bash
set -euo pipefail

# Pembaruan otomatis & aman (atomic swap + rollback) untuk aset geodata Indonesia:
# 1. Protomaps PMTiles (harian) -> data/basemap/indonesia.pmtiles
# 2. Photon Indonesia (mingguan) -> data/photon/photon_data
# 3. Overture Maps Places Indonesia (bulanan) -> PostgreSQL geodata.overture_places
#
# Penggunaan:
#   ./scripts/update-geodata.sh              # Cek & update PMTiles + Photon (+ Overture bila sudah diimpor)
#   ./scripts/update-geodata.sh --check      # Hanya cek versi remote vs lokal (tanpa mengunduh)
#   ./scripts/update-geodata.sh --pmtiles-only
#   ./scripts/update-geodata.sh --photon-only
#   ./scripts/update-geodata.sh --overture-only

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASEMAP_DIR="$ROOT_DIR/data/basemap"
PHOTON_DIR="$ROOT_DIR/data/photon"
LOCK_FILE="${GEODATA_LOCK_FILE:-/tmp/monitoring-geodata-update.lock}"
PHOTON_MIN_FREE_KB="${PHOTON_REBUILD_MIN_FREE_KB:-3145728}" # 3 GiB untuk staging import

CHECK_ONLY=0
DO_PMTILES=1
DO_PHOTON=1
DO_OVERTURE=1

for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    --pmtiles-only) DO_PHOTON=0; DO_OVERTURE=0 ;;
    --photon-only) DO_PMTILES=0; DO_OVERTURE=0 ;;
    --overture-only) DO_PMTILES=0; DO_PHOTON=0 ;;
    -h|--help)
      sed -n '3,13p' "$0"
      exit 0
      ;;
    *)
      echo "Argumen tidak dikenal: $arg" >&2
      exit 1
      ;;
  esac
done

json_field() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 0
  fi
  grep -oE "\"${key}\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$file" | head -n 1 | sed -E 's/^[^:]+:[[:space:]]*"([^"]*)"$/\1/' || true
}

detect_container_cli() {
  if docker info >/dev/null 2>&1; then
    echo "docker"
  elif command -v podman >/dev/null 2>&1; then
    echo "podman"
  else
    echo ""
  fi
}

if [[ "$CHECK_ONLY" == "0" ]]; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "==> Proses update-geodata lain sedang berjalan ($LOCK_FILE). Lewati."
    exit 0
  fi
fi

# ---------------------------------------------------------------------------
# 1. Protomaps PMTiles (Basemap Vektor Indonesia)
# ---------------------------------------------------------------------------
if [[ "$DO_PMTILES" == "1" ]]; then
  echo "==> [PMTiles] Memeriksa build harian terbaru Protomaps..."
  REMOTE_KEY="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | grep -oE '"key"[[:space:]]*:[[:space:]]*"[^"]+\.pmtiles"' | tail -n 1 | sed -E 's/.*"([^"]+\.pmtiles)"/\1/')"
  REMOTE_BUILD="${REMOTE_KEY%.pmtiles}"
  LOCAL_BUILD="$(json_field "$BASEMAP_DIR/version.json" "build_key")"

  if [[ -z "$REMOTE_BUILD" ]]; then
    echo "    WARN: Gagal membaca builds.json Protomaps." >&2
  elif [[ "$CHECK_ONLY" == "1" ]]; then
    echo "    Lokal  : ${LOCAL_BUILD:-belum diunduh (mode online OpenFreeMap)}"
    echo "    Terbaru: ${REMOTE_BUILD}"
  elif [[ "$LOCAL_BUILD" == "$REMOTE_BUILD" && -f "$BASEMAP_DIR/indonesia.pmtiles" ]]; then
    echo "    Sudah terbaru (build ${LOCAL_BUILD}). Lewati."
  else
    echo "    Versi baru tersedia (${LOCAL_BUILD:-kosong} -> ${REMOTE_BUILD}). Memperbarui..."
    FORCE_DOWNLOAD=1 PROTOMAPS_BUILD_KEY="$REMOTE_KEY" "$ROOT_DIR/scripts/bootstrap-pmtiles.sh"
  fi
fi

# ---------------------------------------------------------------------------
# 2. Photon Indonesia (Search Jalan, Tol, Sungai, Minimarket/POI)
# ---------------------------------------------------------------------------
if [[ "$DO_PHOTON" == "1" ]]; then
  echo "==> [Photon] Memeriksa dump mingguan terbaru Indonesia..."
  MD5_URL="${PHOTON_ID_MD5_URL:-https://download1.graphhopper.com/public/asia/indonesia/photon-dump-indonesia-1.0-latest.jsonl.zst.md5}"
  REMOTE_MD5="$(curl -fsSL "$MD5_URL" 2>/dev/null | awk '{print $1}' | tr -d '\r\n' || true)"
  LOCAL_MD5="$(json_field "$PHOTON_DIR/version.json" "md5")"
  LOCAL_DATE="$(json_field "$PHOTON_DIR/version.json" "dump_date")"

  if [[ -z "$REMOTE_MD5" ]]; then
    echo "    WARN: Gagal membaca MD5 dump Photon Indonesia dari GraphHopper." >&2
  elif [[ "$CHECK_ONLY" == "1" ]]; then
    echo "    Lokal  : ${LOCAL_DATE:-belum diunduh (mode online Nominatim/Photon)} (md5=${LOCAL_MD5:-n/a})"
    echo "    Terbaru: md5=${REMOTE_MD5}"
  elif [[ "$LOCAL_MD5" == "$REMOTE_MD5" && -d "$PHOTON_DIR/photon_data/node_1" ]]; then
    echo "    Index Photon sudah terbaru (${LOCAL_DATE}, md5=${LOCAL_MD5}). Lewati."
  else
    mkdir -p "$PHOTON_DIR"
    AVAIL_KB="$(df -Pk "$PHOTON_DIR" | awk 'NR==2 {print $4}')"
    if [[ -n "$AVAIL_KB" && "$AVAIL_KB" -lt "$PHOTON_MIN_FREE_KB" ]]; then
      echo "ERROR: Sisa disk di $PHOTON_DIR terlalu kecil ($((AVAIL_KB / 1024)) MB < $((PHOTON_MIN_FREE_KB / 1024)) MB)." >&2
      exit 1
    fi

    echo "    Versi baru tersedia (${LOCAL_MD5:-kosong} -> ${REMOTE_MD5}). Mengunduh dump..."
    FORCE_DOWNLOAD=1 "$ROOT_DIR/scripts/bootstrap-photon.sh"

    CONTAINER_CLI="$(detect_container_cli)"
    if [[ -z "$CONTAINER_CLI" ]]; then
      echo "    WARN: docker/podman tidak tersedia. Dump tersimpan; jalankan container Photon untuk mengimpor."
      exit 0
    fi

    COMPOSE_FILE="$ROOT_DIR/deploy/docker-compose.yml"
    ENV_FILE="$ROOT_DIR/deploy/.env"
    IMAGE_NAME="$($CONTAINER_CLI inspect --format '{{.Config.Image}}' monitoring-photon 2>/dev/null || true)"
    if [[ -z "$IMAGE_NAME" ]]; then
      echo "    Membangun image container Photon Indonesia..."
      "$CONTAINER_CLI" compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build photon
      IMAGE_NAME="deploy_photon"
      # Cari nama image hasil build compose
      BUILT_IMG="$($CONTAINER_CLI images --format '{{.Repository}}:{{.Tag}}' | grep -E 'photon' | head -n 1 || true)"
      if [[ -n "$BUILT_IMG" ]]; then
        IMAGE_NAME="$BUILT_IMG"
      fi
    fi

    STAGING_DIR="$PHOTON_DIR/.staging"
    rm -rf "$STAGING_DIR"
    mkdir -p "$STAGING_DIR"

    echo "    Membangun index baru di staging (layanan live tetap berjalan)..."
    "$CONTAINER_CLI" run --rm \
      -e JAVA_PARAMS="${JAVA_PARAMS:--Xms512m -Xmx1536m}" \
      -v "$PHOTON_DIR:/photon/data:z" \
      "$IMAGE_NAME" \
      import /photon/data/photon-dump-indonesia-1.0-latest.jsonl.zst /photon/data/.staging

    if [[ ! -d "$STAGING_DIR/photon_data/node_1" ]]; then
      rm -rf "$STAGING_DIR"
      echo "ERROR: Index staging Photon tidak valid. Index lama tetap dipertahankan." >&2
      exit 1
    fi

    WAS_RUNNING=0
    if "$CONTAINER_CLI" ps --format '{{.Names}}' | grep -qx "monitoring-photon"; then
      WAS_RUNNING=1
      echo "    Menghentikan sementara monitoring-photon untuk atomic swap..."
      "$CONTAINER_CLI" stop monitoring-photon >/dev/null
    fi

    rm -rf "$PHOTON_DIR/photon_data.old"
    if [[ -d "$PHOTON_DIR/photon_data" ]]; then
      mv "$PHOTON_DIR/photon_data" "$PHOTON_DIR/photon_data.old"
    fi
    mv "$STAGING_DIR/photon_data" "$PHOTON_DIR/photon_data"
    rm -rf "$STAGING_DIR"

    if [[ "$WAS_RUNNING" == "1" ]]; then
      echo "    Menyalakan kembali monitoring-photon dan mengecek healthcheck..."
      "$CONTAINER_CLI" start monitoring-photon >/dev/null
      HEALTHY=0
      for _ in $(seq 1 30); do
        if "$CONTAINER_CLI" exec monitoring-photon curl -sf "http://127.0.0.1:2322/api?q=jakarta&limit=1" >/dev/null 2>&1; then
          HEALTHY=1
          break
        fi
        sleep 2
      done

      if [[ "$HEALTHY" == "1" ]]; then
        rm -rf "$PHOTON_DIR/photon_data.old"
        echo "    [Photon] Swap selesai & sehat!"
      else
        echo "    ERROR: Healthcheck Photon gagal! Melakukan rollback otomatis ke index sebelumnya..." >&2
        "$CONTAINER_CLI" stop monitoring-photon >/dev/null || true
        rm -rf "$PHOTON_DIR/photon_data"
        if [[ -d "$PHOTON_DIR/photon_data.old" ]]; then
          mv "$PHOTON_DIR/photon_data.old" "$PHOTON_DIR/photon_data"
          "$CONTAINER_CLI" start monitoring-photon >/dev/null || true
        fi
        exit 1
      fi
    else
      rm -rf "$PHOTON_DIR/photon_data.old"
      echo "    [Photon] Index baru siap di $PHOTON_DIR/photon_data."
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 3. Overture Maps Places Indonesia (POI Padat -> PostgreSQL geodata)
# ---------------------------------------------------------------------------
if [[ "$DO_OVERTURE" == "1" && -x "$ROOT_DIR/scripts/bootstrap-overture-pois.sh" ]]; then
  if [[ "$CHECK_ONLY" == "1" ]]; then
    "$ROOT_DIR/scripts/bootstrap-overture-pois.sh" --check || true
  else
    "$ROOT_DIR/scripts/bootstrap-overture-pois.sh"
  fi
fi

echo "==> Selesai."
