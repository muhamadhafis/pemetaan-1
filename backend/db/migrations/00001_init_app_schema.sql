-- +goose Up
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS app;

-- Sequences untuk nomor referensi laporan & pemetaan yang ramah manusia
CREATE SEQUENCE IF NOT EXISTS app.report_code_seq START 1;
CREATE SEQUENCE IF NOT EXISTS app.area_code_seq START 1;

-- 1. Pengguna Internal (2 Role: verifikator & pelapor)
CREATE TABLE app.users (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username              varchar(64) NOT NULL UNIQUE,
    email                 varchar(160) NOT NULL UNIQUE,
    full_name             varchar(160) NOT NULL,
    password_hash         text NOT NULL,
    role                  varchar(16) NOT NULL CHECK (role IN ('verifikator', 'pelapor')),
    assigned_region_code  varchar(13),
    assigned_region_level smallint CHECK (assigned_region_level BETWEEN 1 AND 4),
    is_active             boolean NOT NULL DEFAULT true,
    last_login_at         timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_user_region_scope CHECK (
        (role = 'verifikator' AND assigned_region_code IS NULL AND assigned_region_level IS NULL) OR
        (role = 'pelapor' AND assigned_region_code IS NOT NULL AND assigned_region_level IS NOT NULL)
    )
);

CREATE INDEX idx_users_role_active ON app.users (role, is_active);
CREATE INDEX idx_users_region ON app.users (assigned_region_code) WHERE assigned_region_code IS NOT NULL;

-- 2. Sesi Login Server-Side (Opaque Token SHA-256)
CREATE TABLE app.sessions (
    token_hash  bytea PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
    expires_at  timestamptz NOT NULL,
    ip_address  inet,
    user_agent  text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    revoked_at  timestamptz
);

CREATE INDEX idx_sessions_user_active ON app.sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_sessions_expires ON app.sessions (expires_at);

-- 3. Master Kategori Dinamis (untuk Pelaporan & Pemetaan Tanah/Wilayah)
CREATE TABLE app.categories (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    domain      varchar(16) NOT NULL CHECK (domain IN ('report', 'mapped_area')),
    name        varchar(100) NOT NULL,
    slug        varchar(100) NOT NULL,
    color_hex   varchar(7) NOT NULL DEFAULT '#2563eb' CHECK (color_hex ~ '^#[0-9a-fA-F]{6}$'),
    icon        varchar(48) NOT NULL DEFAULT 'map-pin',
    is_active   boolean NOT NULL DEFAULT true,
    sort_order  integer NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (domain, slug)
);

CREATE INDEX idx_categories_domain_active ON app.categories (domain, is_active, sort_order);

-- 4. Pemetaan Wilayah / Tanah (Polygon/MultiPolygon + GPS Calibration Metadata)
CREATE TABLE app.mapped_areas (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    area_code       varchar(32) NOT NULL UNIQUE,
    mapper_id       uuid NOT NULL REFERENCES app.users(id),
    category_id     uuid NOT NULL REFERENCES app.categories(id),
    name            varchar(180) NOT NULL,
    owner_name      varchar(160) NOT NULL DEFAULT '',
    description     text NOT NULL DEFAULT '',
    status          varchar(16) NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'diajukan', 'terverifikasi', 'revisi')),
    geom            geometry(MultiPolygon, 4326) NOT NULL
                    CHECK (ST_IsValid(geom) AND NOT ST_IsEmpty(geom)),
    centroid        geometry(Point, 4326) GENERATED ALWAYS AS (ST_PointOnSurface(geom)) STORED,
    area_m2         double precision NOT NULL CHECK (area_m2 > 0),
    perimeter_m     double precision NOT NULL CHECK (perimeter_m > 0),
    capture_method  varchar(24) NOT NULL
                    CHECK (capture_method IN ('gps_walk', 'gps_patok', 'manual_draw', 'hybrid', 'import_file')),
    gps_meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
    province_code   varchar(2) NOT NULL,
    regency_code    varchar(5),
    district_code   varchar(8),
    village_code    varchar(13),
    address_text    text NOT NULL DEFAULT '',
    verifier_id     uuid REFERENCES app.users(id),
    verifier_note   text NOT NULL DEFAULT '',
    verified_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_mapped_areas_geom ON app.mapped_areas USING gist (geom);
CREATE INDEX idx_mapped_areas_centroid ON app.mapped_areas USING gist (centroid);
CREATE INDEX idx_mapped_areas_scope ON app.mapped_areas (province_code, regency_code, district_code, village_code);
CREATE INDEX idx_mapped_areas_status_cat ON app.mapped_areas (status, category_id, created_at DESC);
CREATE INDEX idx_mapped_areas_mapper ON app.mapped_areas (mapper_id, created_at DESC);

-- 5. Pelaporan Berbasis Lokasi (Point + Relasi Opsional ke Mapped Area)
CREATE TABLE app.reports (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_code     varchar(32) NOT NULL UNIQUE,
    reporter_id     uuid NOT NULL REFERENCES app.users(id),
    category_id     uuid NOT NULL REFERENCES app.categories(id),
    mapped_area_id  uuid REFERENCES app.mapped_areas(id) ON DELETE SET NULL,
    title           varchar(180) NOT NULL,
    description     text NOT NULL,
    urgency         varchar(16) NOT NULL DEFAULT 'medium'
                    CHECK (urgency IN ('low', 'medium', 'high', 'critical')),
    status          varchar(16) NOT NULL DEFAULT 'baru'
                    CHECK (status IN ('baru', 'diverifikasi', 'diproses', 'selesai', 'ditolak')),
    geom            geometry(Point, 4326) NOT NULL
                    CHECK (ST_X(geom) BETWEEN 94.0 AND 142.0 AND ST_Y(geom) BETWEEN -12.0 AND 7.0),
    accuracy_m      double precision,
    province_code   varchar(2) NOT NULL,
    regency_code    varchar(5),
    district_code   varchar(8),
    village_code    varchar(13),
    address_text    text NOT NULL DEFAULT '',
    verifier_id     uuid REFERENCES app.users(id),
    verifier_note   text NOT NULL DEFAULT '',
    verified_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_reports_geom ON app.reports USING gist (geom);
CREATE INDEX idx_reports_scope ON app.reports (province_code, regency_code, district_code, village_code);
CREATE INDEX idx_reports_status_cat ON app.reports (status, category_id, urgency, created_at DESC);
CREATE INDEX idx_reports_reporter ON app.reports (reporter_id, created_at DESC);

-- 6. Lampiran Media Foto (SeaweedFS Privat)
CREATE TABLE app.media_files (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_type varchar(16) NOT NULL CHECK (entity_type IN ('report', 'mapped_area')),
    entity_id   uuid NOT NULL,
    object_key  text NOT NULL UNIQUE,
    mime_type   varchar(64) NOT NULL,
    size_bytes  integer NOT NULL CHECK (size_bytes > 0),
    width       integer,
    height      integer,
    exif_lat    double precision,
    exif_lng    double precision,
    caption     varchar(240) NOT NULL DEFAULT '',
    uploaded_by uuid NOT NULL REFERENCES app.users(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_media_entity ON app.media_files (entity_type, entity_id, created_at ASC);

-- 7. Audit Log Riwayat Perubahan Status & Aksi
CREATE TABLE app.audit_logs (
    id          bigserial PRIMARY KEY,
    entity_type varchar(16) NOT NULL CHECK (entity_type IN ('report', 'mapped_area', 'user', 'category')),
    entity_id   uuid NOT NULL,
    actor_id    uuid REFERENCES app.users(id),
    action      varchar(48) NOT NULL,
    from_status varchar(24),
    to_status   varchar(24),
    note        text NOT NULL DEFAULT '',
    diff_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_entity ON app.audit_logs (entity_type, entity_id, created_at DESC);

-- +goose Down
DROP SCHEMA IF EXISTS app CASCADE;
