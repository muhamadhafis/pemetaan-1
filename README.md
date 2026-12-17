# PetaPantau Indonesia — Web Monitoring, Pelaporan Lokasi, & Pemetaan Tanah Presisi

Platform internal (wajib login) untuk monitoring, pelaporan berbasis lokasi, dan pemetaan bidang wilayah/tanah berkalibrasi GPS realtime khusus **seluruh Indonesia** (38 Provinsi, 514 Kab/Kota, 7.282 Kecamatan, 83.529 Desa/Kelurahan).

100% open-source, self-hosted, **nol API key wajib**, efisien berjalan di **1 VPS Linux 4 vCPU / 8 GB RAM**.

## Arsitektur & Stack
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + **MapLibre GL JS** + **Protomaps PMTiles** + **Terra Draw** + **ECharts** + **TanStack Query** + **IndexedDB Draft Store**.
- **Backend:** **Go 1.25+** + **Chi v5** + **pgx/v5** + **sqlc** + **Goose** + **Argon2id** (`HttpOnly` cookie session) + **AWS S3 SDK v2** + **SSE (`LISTEN/NOTIFY`)**.
- **Database & Spasial:** **PostgreSQL 17 + PostGIS 3.5** (schema `wilayah` dari BIG/Kemendagri + schema `app` terpisah, `ST_AsMVT`, `ST_Area(geography)`, `ST_Intersects` overlap detection).
- **Search Jalan/POI:** **Photon Indonesia** (self-hosted, graceful fallback ke pencarian wilayah resmi PostGIS bila offline).
- **Media Storage:** **SeaweedFS** (`weed server -s3`, Apache 2.0, akses privat via backend Go).
- **Reverse Proxy:** **Caddy v2** (Auto-HTTPS TLS wajib GPS mobile + HTTP Range Requests untuk `.pmtiles` dilindungi `forward_auth`).

## Quickstart Development Lokal

```bash
# 1. Inisialisasi env & nyalakan Postgres 17 + PostGIS 3.5 + SeaweedFS
make infra-up

# 2. Restore 91.363 batas wilayah Indonesia & jalankan migrasi + seed akun Verifikator
make bootstrap-wilayah
make migrate-up
make seed

# 3. (Opsional untuk peta jalan OSM & search nama jalan lokal)
make bootstrap-pmtiles
make bootstrap-photon && make infra-photon

# 4. Jalankan backend Go (:8080) dan frontend Vite (:5173) di 2 terminal
make dev-api
make dev-web
```

Login dev default (dari `deploy/.env.example`):
- Username: `verifikator` · Password: `ChangeMe123!`

## Menjalankan Pengujian

```bash
# Backend unit + live PostGIS/SeaweedFS integration tests
set -a && . ./deploy/.env && set +a
cd backend && sqlc vet && go test -v -race ./...

# Frontend unit tests (GPS, Kalman, Geodesy, Parsers) + build
cd frontend && npm test && npm run build
```

Lihat [deploy/README.md](deploy/README.md) untuk panduan deployment VPS produksi, rotasi kredensial, backup harian, dan kalibrasi GPS/RTK lapangan.
