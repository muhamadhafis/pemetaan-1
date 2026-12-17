-- +goose Up
CREATE SCHEMA IF NOT EXISTS geodata;

CREATE TABLE IF NOT EXISTS geodata.dataset_metadata (
    dataset        text PRIMARY KEY,
    release_tag    text NOT NULL,
    release_date   date NOT NULL,
    row_count      bigint NOT NULL DEFAULT 0,
    min_confidence real NOT NULL DEFAULT 0.55,
    source         text NOT NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS geodata.overture_places (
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

CREATE INDEX IF NOT EXISTS idx_overture_places_geom ON geodata.overture_places USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_overture_places_fts ON geodata.overture_places USING GIN (to_tsvector('simple', search_text));
CREATE INDEX IF NOT EXISTS idx_overture_places_name_trgm ON geodata.overture_places USING GIN (name_lower gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_overture_places_priority ON geodata.overture_places (priority_rank, confidence DESC);

-- +goose Down
DROP TABLE IF EXISTS geodata.overture_places;
DROP TABLE IF EXISTS geodata.dataset_metadata;
DROP SCHEMA IF EXISTS geodata;
