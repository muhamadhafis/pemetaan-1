-- =============================================================================
-- Read-only schema reference for sqlc static analysis ONLY.
-- DO NOT run this file against PostgreSQL; actual schema comes from
-- wilayah_indonesia_lite.sql.gz restored via scripts/bootstrap-wilayah.sh.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS wilayah;

CREATE TABLE wilayah.dataset_metadata (
    version       varchar(32) PRIMARY KEY,
    source        text NOT NULL,
    release_date  date NOT NULL,
    stats         jsonb NOT NULL,
    built_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wilayah.regions (
    code               varchar(13) PRIMARY KEY,
    code_compact       varchar(10) NOT NULL,
    parent_code        varchar(13),
    level              smallint NOT NULL,
    admin_type         varchar(16) NOT NULL,
    name               varchar(120) NOT NULL,
    name_lower         varchar(120) NOT NULL,
    full_name          text NOT NULL,
    search_text        text NOT NULL,
    province_code      varchar(2) NOT NULL,
    regency_code       varchar(5),
    district_code      varchar(8),
    center_lng         double precision NOT NULL,
    center_lat         double precision NOT NULL,
    bbox_min_lng       double precision NOT NULL,
    bbox_min_lat       double precision NOT NULL,
    bbox_max_lng       double precision NOT NULL,
    bbox_max_lat       double precision NOT NULL,
    area_km2           double precision NOT NULL,
    official_area_km2  double precision,
    boundary_status    varchar(32),
    regulation_ref     text,
    remark             text
);

CREATE TABLE wilayah.region_geometries_simplified (
    region_code   varchar(13) PRIMARY KEY,
    level         smallint NOT NULL,
    geom          geometry(MultiPolygon, 4326) NOT NULL,
    vertex_count  integer NOT NULL
);

CREATE TABLE wilayah.region_geom_subdivided (
    id              bigserial PRIMARY KEY,
    region_code     varchar(13),
    unallocated_id  integer,
    level           smallint NOT NULL,
    priority        smallint NOT NULL,
    province_code   varchar(2) NOT NULL,
    regency_code    varchar(5),
    district_code   varchar(8),
    geom            geometry(Geometry, 4326) NOT NULL
);

CREATE TABLE wilayah.search_region_row (
    code           varchar(13) NOT NULL,
    code_compact   varchar(10) NOT NULL,
    level          smallint NOT NULL,
    admin_type     varchar(16) NOT NULL,
    name           varchar(120) NOT NULL,
    full_name      text NOT NULL,
    province_code  varchar(2) NOT NULL,
    regency_code   varchar(5),
    district_code  varchar(8),
    center_lng     double precision NOT NULL,
    center_lat     double precision NOT NULL,
    score          real NOT NULL
);

CREATE OR REPLACE FUNCTION wilayah.search_regions(
    p_query          text,
    p_level          smallint,
    p_province_code  varchar,
    p_limit          integer
)
RETURNS SETOF wilayah.search_region_row
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM wilayah.search_region_row LIMIT 0;
$$;

CREATE TABLE wilayah.reverse_geocode_row (
    is_defined       boolean NOT NULL,
    match_level      smallint NOT NULL,
    distance_meters  double precision NOT NULL,
    region_code      varchar(13),
    unallocated_id   integer,
    province_code    varchar(2) NOT NULL,
    province_name    varchar(120) NOT NULL,
    regency_code     varchar(5),
    regency_name     varchar(120),
    district_code    varchar(8),
    district_name    varchar(120),
    village_code     varchar(13),
    village_name     varchar(120),
    admin_type       varchar(16),
    full_name        text NOT NULL,
    remark           text
);

CREATE OR REPLACE FUNCTION wilayah.reverse_geocode(
    p_lng                      double precision,
    p_lat                      double precision,
    p_nearest_fallback_meters  double precision
)
RETURNS SETOF wilayah.reverse_geocode_row
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM wilayah.reverse_geocode_row LIMIT 0;
$$;

CREATE OR REPLACE FUNCTION wilayah.get_region_geojson(
    p_code        varchar,
    p_simplified  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
    SELECT '{}'::jsonb;
$$;

CREATE OR REPLACE FUNCTION wilayah.get_children_geojson(
    p_parent_code  varchar DEFAULT NULL,
    p_simplified   boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
    SELECT '{}'::jsonb;
$$;

CREATE OR REPLACE FUNCTION wilayah.get_mvt_tile(
    z        integer,
    x        integer,
    y        integer,
    p_level  smallint DEFAULT NULL
)
RETURNS bytea
LANGUAGE sql
STABLE
AS $$
    SELECT ''::bytea;
$$;
