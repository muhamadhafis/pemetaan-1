-- name: SearchRegions :many
SELECT
    code,
    code_compact,
    level,
    admin_type,
    name,
    full_name,
    province_code,
    regency_code,
    district_code,
    center_lng,
    center_lat,
    score
FROM wilayah.search_regions(
    sqlc.arg(query)::text,
    sqlc.narg(level)::smallint,
    sqlc.narg(province_code)::varchar,
    sqlc.arg(result_limit)::integer
);

-- name: ReverseGeocode :one
SELECT
    is_defined,
    match_level,
    distance_meters,
    region_code,
    unallocated_id,
    province_code,
    province_name,
    regency_code,
    regency_name,
    district_code,
    district_name,
    village_code,
    village_name,
    admin_type,
    full_name,
    remark
FROM wilayah.reverse_geocode(
    sqlc.arg(lng)::double precision,
    sqlc.arg(lat)::double precision,
    sqlc.arg(fallback_meters)::double precision
)
LIMIT 1;

-- name: GetRegionByCode :one
SELECT
    code,
    code_compact,
    parent_code,
    level,
    admin_type,
    name,
    full_name,
    province_code,
    regency_code,
    district_code,
    center_lng,
    center_lat,
    bbox_min_lng,
    bbox_min_lat,
    bbox_max_lng,
    bbox_max_lat,
    area_km2
FROM wilayah.regions
WHERE code = $1;

-- name: ListChildRegions :many
SELECT
    code,
    code_compact,
    parent_code,
    level,
    admin_type,
    name,
    full_name,
    province_code,
    regency_code,
    district_code,
    center_lng,
    center_lat,
    bbox_min_lng,
    bbox_min_lat,
    bbox_max_lng,
    bbox_max_lat,
    area_km2
FROM wilayah.regions
WHERE (sqlc.narg(parent_code)::varchar IS NULL AND level = 1)
   OR (sqlc.narg(parent_code)::varchar IS NOT NULL AND parent_code = sqlc.narg(parent_code)::varchar)
ORDER BY name ASC;

-- name: GetRegionGeoJSON :one
SELECT wilayah.get_region_geojson(sqlc.arg(code)::varchar, true) AS geojson;
