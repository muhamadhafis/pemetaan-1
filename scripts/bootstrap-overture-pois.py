#!/usr/bin/env python3
"""
ETL Overture Maps Places (Schema v2.1.0) -> PostgreSQL geodata.overture_places.
Menggunakan DuckDB httpfs + spatial untuk membaca langsung partisi GeoParquet
resmi Overture yang memotong kotak Indonesia (Sabang-Merauke), lalu memuatnya
secara atomik (0 detik downtime) ke PostgreSQL tanpa API key.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

STAC_CATALOG_URL = "https://stac.overturemaps.org/catalog.json"
ID_BBOX = (94.9, -11.1, 141.1, 6.2)  # min_lng, min_lat, max_lng, max_lat


def fetch_json(url: str, timeout: int = 20) -> dict:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "PetaPantauIndonesia/1.0 (Overture ETL)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def bbox_intersects(a: list[float], b: tuple[float, float, float, float]) -> bool:
    return a[0] <= b[2] and a[2] >= b[0] and a[1] <= b[3] and a[3] >= b[1]


def discover_indonesia_parquet_urls(release: str | None = None, provider: str = "aws") -> tuple[str, list[str]]:
    catalog = fetch_json(STAC_CATALOG_URL)
    rel = release or catalog.get("latest")
    if not rel:
        raise RuntimeError("Gagal menentukan rilis terbaru dari STAC catalog Overture.")

    col_url = f"https://stac.overturemaps.org/{rel}/places/place/collection.json"
    col = fetch_json(col_url)
    item_urls = [
        lnk["href"]
        for lnk in col.get("links", [])
        if lnk.get("rel") == "item" and lnk.get("href")
    ]

    matched_urls: list[str] = []

    def check_item(url: str) -> str | None:
        item = fetch_json(url)
        item_bbox = item.get("bbox")
        if not item_bbox or len(item_bbox) < 4:
            return None
        if not bbox_intersects(item_bbox, ID_BBOX):
            return None
        assets = item.get("assets", {})
        primary = assets.get(provider) or assets.get("aws") or assets.get("azure")
        if primary and primary.get("href"):
            return primary["href"]
        return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(check_item, item_urls):
            if res:
                matched_urls.append(res)

    if not matched_urls:
        raise RuntimeError(f"Tidak ada partisi Parquet Overture untuk Indonesia pada rilis {rel}.")

    return rel, sorted(matched_urls)


def parse_release_date(release_tag: str) -> str:
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", release_tag)
    if m:
        return m.group(1)
    return "2026-01-01"


def get_local_metadata(db_url: str) -> tuple[str, str, int]:
    cmd = [
        "psql",
        db_url,
        "-At",
        "-F",
        "|",
        "-c",
        "SELECT COALESCE(release_tag, ''), COALESCE(release_date::text, ''), COALESCE(row_count, 0) "
        "FROM geodata.dataset_metadata WHERE dataset = 'overture_places' LIMIT 1;",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not res.stdout.strip():
        return "", "", 0
    parts = res.stdout.strip().split("|")
    if len(parts) < 3:
        return "", "", 0
    return parts[0], parts[1], int(parts[2] or "0")


def extract_to_csv(parquet_urls: list[str], out_csv: Path, min_confidence: float, bbox: tuple[float, float, float, float]) -> int:
    import duckdb

    min_lng, min_lat, max_lng, max_lat = bbox
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs;")
    con.execute("INSTALL spatial; LOAD spatial;")
    con.execute("SET threads TO 4;")
    con.execute("SET http_retries TO 5;")
    con.execute("SET http_retry_wait_ms TO 1000;")

    urls_sql = ", ".join("'" + u.replace("'", "''") + "'" for u in parquet_urls)

    # Pemetaan kategori Overture v2.1.0 (basic_category + taxonomy.primary) ke 10 grup Bahasa Indonesia
    query = f"""
    COPY (
      WITH raw AS (
        SELECT
          id,
          trim(regexp_replace(COALESCE(names.primary, ''), '[\\r\\n\\t]+', ' ', 'g')) AS name,
          lower(trim(regexp_replace(COALESCE(basic_category, taxonomy.primary, 'place'), '[\\r\\n\\t]+', ' ', 'g'))) AS cat,
          lower(trim(regexp_replace(COALESCE(taxonomy.primary, basic_category, 'place'), '[\\r\\n\\t]+', ' ', 'g'))) AS tax_primary,
          lower(COALESCE(brand.names.primary, '')) AS brand_lower,
          trim(regexp_replace(COALESCE(addresses[1].freeform, ''), '[\\r\\n\\t]+', ' ', 'g')) AS address,
          trim(regexp_replace(COALESCE(addresses[1].locality, ''), '[\\r\\n\\t]+', ' ', 'g')) AS locality,
          trim(regexp_replace(COALESCE(addresses[1].region, ''), '[\\r\\n\\t]+', ' ', 'g')) AS region,
          upper(COALESCE(addresses[1].country, '')) AS country_code,
          ROUND(COALESCE(confidence, 0)::DOUBLE, 4) AS confidence,
          ROUND(ST_X(geometry)::DOUBLE, 7) AS lng,
          ROUND(ST_Y(geometry)::DOUBLE, 7) AS lat
        FROM read_parquet([{urls_sql}])
        WHERE bbox.xmin <= {max_lng} AND bbox.xmax >= {min_lng}
          AND bbox.ymin <= {max_lat} AND bbox.ymax >= {min_lat}
          AND names.primary IS NOT NULL AND trim(names.primary) <> ''
          AND COALESCE(operating_status, 'open') = 'open'
          AND COALESCE(confidence, 0) >= {min_confidence}
          AND (
            addresses IS NULL
            OR len(addresses) = 0
            OR addresses[1].country IS NULL
            OR trim(addresses[1].country) = ''
            OR upper(addresses[1].country) = 'ID'
          )
      ),
      classified AS (
        SELECT
          id,
          name,
          lower(name) AS name_lower,
          cat AS category,
          CASE
            WHEN cat IN ('convenience_store', 'supermarket', 'grocery_store', 'department_store', 'shopping_mall', 'market', 'minimarket')
              OR tax_primary IN ('convenience_store', 'supermarket', 'grocery_store', 'shopping_mall')
              OR lower(name) LIKE '%indomaret%' OR lower(name) LIKE '%alfamart%' OR lower(name) LIKE '%alfamidi%'
              OR lower(name) LIKE '%superindo%' OR lower(name) LIKE '%hypermart%' OR lower(name) LIKE '%lawson%'
              OR brand_lower IN ('indomaret', 'alfamart', 'alfamidi', 'circle k', 'lawson')
              THEN 'minimarket'
            WHEN cat IN ('gas_station', 'fuel', 'charging_station', 'ev_charging_station')
              OR tax_primary IN ('gas_station', 'fuel', 'charging_station')
              OR lower(name) LIKE 'spbu %' OR lower(name) LIKE '%pertamina%'
              THEN 'spbu'
            WHEN cat IN ('hospital', 'medical_center', 'clinic', 'doctor', 'dentist', 'pharmacy', 'drugstore', 'health_and_medical', 'emergency_room', 'urgent_care_clinic', 'laboratory')
              OR tax_primary LIKE '%hospital%' OR tax_primary LIKE '%clinic%' OR tax_primary LIKE '%pharmacy%'
              OR lower(name) LIKE 'rs %' OR lower(name) LIKE 'rsud %' OR lower(name) LIKE 'puskesmas %' OR lower(name) LIKE 'apotek %'
              THEN 'kesehatan'
            WHEN cat IN ('school', 'elementary_school', 'middle_school', 'high_school', 'university', 'college', 'college_university', 'kindergarten', 'preschool', 'library', 'educational_institution', 'driving_school', 'tutoring_center')
              OR tax_primary LIKE '%school%' OR tax_primary LIKE '%university%' OR tax_primary LIKE '%college%'
              OR lower(name) LIKE 'sdn %' OR lower(name) LIKE 'smpn %' OR lower(name) LIKE 'sman %' OR lower(name) LIKE 'smkn %' OR lower(name) LIKE 'universitas %'
              THEN 'pendidikan'
            WHEN cat IN ('mosque', 'church', 'temple', 'hindu_temple', 'buddhist_temple', 'place_of_worship', 'religious_organization', 'synagogue', 'cathedral', 'monastery')
              OR lower(name) LIKE 'masjid %' OR lower(name) LIKE 'mushola %' OR lower(name) LIKE 'musholla %' OR lower(name) LIKE 'gereja %' OR lower(name) LIKE 'pura %' OR lower(name) LIKE 'vihara %'
              THEN 'ibadah'
            WHEN cat IN ('government', 'government_building', 'city_hall', 'town_hall', 'police', 'police_station', 'fire_station', 'post_office', 'embassy', 'courthouse', 'public_service_and_government', 'local_government_office')
              OR lower(name) LIKE 'kantor kelurahan%' OR lower(name) LIKE 'kantor kecamatan%' OR lower(name) LIKE 'kantor desa%' OR lower(name) LIKE 'polsek %' OR lower(name) LIKE 'polres %'
              THEN 'pemerintahan'
            WHEN cat IN ('airport', 'train_station', 'bus_station', 'subway_station', 'ferry_terminal', 'port', 'transit_station', 'toll_booth', 'rest_area', 'parking', 'public_transportation')
              OR lower(name) LIKE 'stasiun %' OR lower(name) LIKE 'terminal %' OR lower(name) LIKE 'gerbang tol%' OR lower(name) LIKE 'bandara %' OR lower(name) LIKE 'pelabuhan %'
              THEN 'transportasi'
            WHEN cat IN ('bank', 'atm', 'credit_union', 'financial_service', 'insurance_agency')
              OR lower(name) LIKE 'bank %' OR lower(name) LIKE 'atm %'
              THEN 'keuangan'
            WHEN cat IN ('restaurant', 'cafe', 'coffee_shop', 'fast_food_restaurant', 'bakery', 'food_stand', 'bar', 'eatery', 'food_and_drink', 'hotel', 'lodging', 'resort', 'hostel', 'motel')
              THEN 'kuliner'
            ELSE 'umum'
          END AS category_group,
          address,
          locality,
          region,
          confidence,
          (country_code = 'ID') AS country_is_id,
          lng,
          lat
        FROM raw
        WHERE lng BETWEEN {min_lng} AND {max_lng}
          AND lat BETWEEN {min_lat} AND {max_lat}
      )
      SELECT
        id,
        name,
        name_lower,
        category,
        category_group,
        CASE category_group
          WHEN 'minimarket' THEN 'Minimarket'
          WHEN 'spbu' THEN 'SPBU'
          WHEN 'kesehatan' THEN 'Kesehatan'
          WHEN 'pendidikan' THEN 'Sekolah / Kampus'
          WHEN 'ibadah' THEN 'Tempat Ibadah'
          WHEN 'pemerintahan' THEN 'Pemerintahan'
          WHEN 'transportasi' THEN 'Transportasi'
          WHEN 'keuangan' THEN 'Bank / ATM'
          WHEN 'kuliner' THEN 'Kuliner / Hotel'
          ELSE 'Toko / Fasilitas'
        END AS category_label,
        CASE
          WHEN category_group IN ('minimarket', 'spbu', 'kesehatan', 'pendidikan', 'ibadah', 'pemerintahan', 'transportasi') THEN 1
          WHEN category_group IN ('keuangan', 'kuliner') THEN 2
          ELSE 3
        END AS priority_rank,
        address,
        locality,
        region,
        confidence,
        country_is_id,
        lng,
        lat
      FROM classified
    ) TO '{str(out_csv).replace("'", "''")}' (FORMAT CSV, HEADER FALSE);
    """
    con.execute(query)
    con.close()

    # Hitung baris CSV hasil ekstraksi
    count = 0
    with out_csv.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            count += chunk.count(b"\n")
    return count


def load_into_postgres(db_url: str, csv_path: Path, release_tag: str, min_confidence: float) -> int:
    rel_date = parse_release_date(release_tag)
    sql = f"""
    \\set ON_ERROR_STOP on
    CREATE SCHEMA IF NOT EXISTS geodata;

    DROP TABLE IF EXISTS geodata.overture_places_raw;
    DROP TABLE IF EXISTS geodata.overture_places_next;

    CREATE TABLE geodata.overture_places_raw (
      id             text,
      name           text,
      name_lower     text,
      category       text,
      category_group text,
      category_label text,
      priority_rank  smallint,
      address        text,
      locality       text,
      region         text,
      confidence     real,
      country_is_id  boolean,
      lng            double precision,
      lat            double precision
    );

    \\copy geodata.overture_places_raw FROM '{csv_path}' WITH (FORMAT csv)

    CREATE TABLE geodata.overture_places_next (
      id             text PRIMARY KEY,
      name           text NOT NULL,
      name_lower     text NOT NULL,
      category       text NOT NULL,
      category_group text NOT NULL,
      category_label text NOT NULL,
      priority_rank  smallint NOT NULL DEFAULT 3,
      address        text NOT NULL DEFAULT '',
      locality       text NOT NULL DEFAULT '',
      region         text NOT NULL DEFAULT '',
      confidence     real NOT NULL DEFAULT 0,
      search_text    text NOT NULL,
      geom           geometry(Point, 4326) NOT NULL
    );

    -- Simpan seluruh POI bertanda ID, dan untuk POI tanpa kode negara saring tepat di dalam poligon 38 provinsi Indonesia
    INSERT INTO geodata.overture_places_next (
      id, name, name_lower, category, category_group, category_label,
      priority_rank, address, locality, region, confidence, search_text, geom
    )
    SELECT
      r.id,
      r.name,
      r.name_lower,
      r.category,
      r.category_group,
      r.category_label,
      r.priority_rank,
      COALESCE(r.address, ''),
      COALESCE(r.locality, ''),
      COALESCE(r.region, ''),
      COALESCE(r.confidence, 0),
      trim(concat_ws(' ', r.name, NULLIF(r.address, ''), NULLIF(r.locality, ''), NULLIF(r.region, ''), r.category_label)),
      ST_SetSRID(ST_MakePoint(r.lng, r.lat), 4326)
    FROM geodata.overture_places_raw r
    WHERE r.country_is_id = true
       OR EXISTS (
         SELECT 1
         FROM wilayah.region_geometries_simplified w
         WHERE w.level = 1
           AND w.geom && ST_SetSRID(ST_MakePoint(r.lng, r.lat), 4326)
           AND ST_Covers(w.geom, ST_SetSRID(ST_MakePoint(r.lng, r.lat), 4326))
       )
    ON CONFLICT (id) DO NOTHING;

    DROP TABLE geodata.overture_places_raw;

    CREATE INDEX idx_overture_places_next_geom ON geodata.overture_places_next USING GIST (geom);
    CREATE INDEX idx_overture_places_next_fts ON geodata.overture_places_next USING GIN (to_tsvector('simple', search_text));
    CREATE INDEX idx_overture_places_next_name_trgm ON geodata.overture_places_next USING GIN (name_lower gin_trgm_ops);
    CREATE INDEX idx_overture_places_next_priority ON geodata.overture_places_next (priority_rank, confidence DESC);

    ANALYZE geodata.overture_places_next;

    BEGIN;
      DROP TABLE IF EXISTS geodata.overture_places_old;
      DO $$
      BEGIN
        IF to_regclass('geodata.overture_places') IS NOT NULL THEN
          ALTER TABLE geodata.overture_places RENAME TO overture_places_old;
        END IF;
      END $$;
      DROP TABLE IF EXISTS geodata.overture_places_old;
      ALTER TABLE geodata.overture_places_next RENAME TO overture_places;
      ALTER INDEX geodata.overture_places_next_pkey RENAME TO overture_places_pkey;
      ALTER INDEX geodata.idx_overture_places_next_geom RENAME TO idx_overture_places_geom;
      ALTER INDEX geodata.idx_overture_places_next_fts RENAME TO idx_overture_places_fts;
      ALTER INDEX geodata.idx_overture_places_next_name_trgm RENAME TO idx_overture_places_name_trgm;
      ALTER INDEX geodata.idx_overture_places_next_priority RENAME TO idx_overture_places_priority;

      INSERT INTO geodata.dataset_metadata (dataset, release_tag, release_date, row_count, min_confidence, source, updated_at)
      SELECT 'overture_places', '{release_tag}', '{rel_date}'::date, count(*), {min_confidence},
             'Overture Maps Foundation (Places v2.1.0)', now()
      FROM geodata.overture_places
      ON CONFLICT (dataset) DO UPDATE SET
        release_tag = EXCLUDED.release_tag,
        release_date = EXCLUDED.release_date,
        row_count = EXCLUDED.row_count,
        min_confidence = EXCLUDED.min_confidence,
        source = EXCLUDED.source,
        updated_at = now();
    COMMIT;
    """
    proc = subprocess.run(["psql", db_url], input=sql, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"psql load gagal dengan exit code {proc.returncode}")

    _, _, final_count = get_local_metadata(db_url)
    return final_count


def main() -> int:
    parser = argparse.ArgumentParser(description="Import Overture Maps Places Indonesia ke PostgreSQL")
    parser.add_argument("--check", action="store_true", help="Hanya cek rilis terbaru vs lokal di PostgreSQL")
    parser.add_argument("--force", action="store_true", help="Paksa impor ulang walau rilis lokal sudah sama")
    parser.add_argument("--release", default=os.environ.get("OVERTURE_RELEASE", ""), help="Pin tag rilis (default: latest STAC)")
    parser.add_argument("--min-confidence", type=float, default=float(os.environ.get("OVERTURE_MIN_CONFIDENCE", "0.55")))
    parser.add_argument("--bbox", default=os.environ.get("OVERTURE_BBOX", ""), help="Opsional override bbox min_lng,min_lat,max_lng,max_lat")
    args = parser.parse_args()

    db_url = os.environ.get("DATABASE_URL", "").strip()
    if not db_url:
        print("ERROR: DATABASE_URL tidak ditemukan di environment.", file=sys.stderr)
        return 1

    bbox = ID_BBOX
    if args.bbox:
        parts = [float(x.strip()) for x in args.bbox.split(",")]
        if len(parts) != 4:
            print("ERROR: format --bbox harus min_lng,min_lat,max_lng,max_lat", file=sys.stderr)
            return 1
        bbox = (parts[0], parts[1], parts[2], parts[3])

    if not args.check:
        ping = subprocess.run(["psql", db_url, "-At", "-c", "SELECT 1;"], capture_output=True, text=True)
        if ping.returncode != 0:
            print(f"ERROR: Tidak dapat terhubung ke PostgreSQL: {ping.stderr.strip()}", file=sys.stderr)
            return 1

    print("==> [Overture] Memeriksa katalog STAC resmi Overture Maps...")
    release_tag, parquet_urls = discover_indonesia_parquet_urls(args.release or None, provider="aws")
    local_tag, local_date, local_rows = get_local_metadata(db_url)

    if args.check:
        print(f"    Lokal  : {local_tag or 'belum diimpor'} ({local_rows:,} POI, tanggal {local_date or '-'})")
        print(f"    Terbaru: {release_tag} ({len(parquet_urls)} partisi Parquet Indonesia)")
        return 0

    if not args.force and local_tag == release_tag and local_rows > 0:
        print(f"    Overture Places sudah terbaru ({release_tag}, {local_rows:,} POI). Lewati.")
        return 0

    print(f"==> [Overture] Mengekstrak rilis {release_tag} (min_confidence={args.min_confidence}) dari {len(parquet_urls)} partisi:")
    for u in parquet_urls:
        print(f"    - {u}")

    with tempfile.TemporaryDirectory(prefix="overture_id_") as tmpdir:
        csv_path = Path(tmpdir) / "overture_indonesia.csv"
        try:
            raw_count = extract_to_csv(parquet_urls, csv_path, args.min_confidence, bbox)
        except Exception as exc:
            print(f"    WARN: Ekstraksi AWS S3 gagal ({exc}), mencoba mirror Azure Blob...", file=sys.stderr)
            _, azure_urls = discover_indonesia_parquet_urls(release_tag, provider="azure")
            raw_count = extract_to_csv(azure_urls, csv_path, args.min_confidence, bbox)

        print(f"==> [Overture] Ekstraksi selesai: {raw_count:,} kandidat baris ({csv_path.stat().st_size / (1024*1024):.1f} MB CSV). Memuat ke PostgreSQL (atomic swap)...")
        final_count = load_into_postgres(db_url, csv_path, release_tag, args.min_confidence)

    print(f"==> [Overture] Selesai! {final_count:,} POI aktif Indonesia (rilis {release_tag}) siap di geodata.overture_places.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
