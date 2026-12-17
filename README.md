# PetaPantau Indonesia — Web Monitoring, Pelaporan Lokasi, & Pemetaan Tanah Presisi

Platform internal (wajib login) untuk monitoring wilayah, pelaporan berbasis lokasi, dan pemetaan bidang wilayah/tanah berkalibrasi GPS realtime khusus **seluruh Indonesia** (38 Provinsi, 514 Kab/Kota, 7.282 Kecamatan, 83.529 Desa/Kelurahan).

100% open-source, self-hosted, **nol API key wajib**, selalu terbarui hingga 2026–2036, dan efisien berjalan di **1 VPS Linux 4 vCPU / 8 GB RAM**.

> **Untuk AI Agent / Developer Lanjutan:** baca **[AGENTS.md](AGENTS.md)** untuk peta arsitektur lengkap, pemisahan 3 schema DB (`wilayah`/`app`/`geodata`), *invariants/gotchas*, dan checklist verifikasi.

## Fitur & Arsitektur
- **Frontend:** Vite 6 + React 19 + TypeScript + Tailwind CSS v4 (Light & Dark Mode) + **MapLibre GL JS** + **4 Mode Peta** (*Terang*, *Gelap*, *Satelit Hybrid* dengan overlay jalan/tol/sungai/POI, & *Batas Wilayah*) + **Terra Draw** + **ECharts** + **TanStack Query** + **IndexedDB Draft Store**.
- **Backend:** **Go 1.25+** + **Chi v5** + **pgx/v5** + **sqlc** + **Goose** + **Argon2id** (`HttpOnly` cookie session) + **CSRFGuard** + **AWS S3 SDK v2** + **SSE (`LISTEN/NOTIFY`)**.
- **Database & Spasial:** **PostgreSQL 17 + PostGIS 3.5** dengan 3 schema terpisah:
  - `wilayah` (BIG/Kemendagri, 91.363 wilayah, `reverse_geocode` <2 ms),
  - `app` (transaksi laporan, bidang tanah, media, audit — di-backup harian),
  - `geodata` (**1,5+ juta POI Overture Maps Places Indonesia**, MVT zoom-berjenjang `z >= 14` & search `<10 ms`, *atomic swap* bulanan).
- **Search Jalan, Tol, Sungai, & POI:** Wilayah-Assisted Hybrid Search menggabungkan **Kemendagri**, **Overture Maps Places**, **komoot/photon 1.3.0** lokal, dan fallback opsional **Photon/Nominatim OSM** real-time.
- **Media & Proxy:** **SeaweedFS** (`weed server -s3`, Apache 2.0, akses privat via backend Go) + **Caddy v2** (Auto-HTTPS TLS wajib GPS mobile + HTTP Range Requests `.pmtiles` via `forward_auth`).
- **Auto-Update Geodata (2026–2036):** `scripts/update-geodata.sh` dilengkapi `flock`, cek disk `df`, validasi `pmtiles show`, staging import + rollback otomatis Photon, cache-busting PMTiles (`?v=<build_key>`), serta kartu **Kesegaran Sumber Data** di Dashboard.

## Quickstart Development Lokal

```bash
# 1. Inisialisasi env & nyalakan Postgres 17 + PostGIS 3.5 + SeaweedFS
make infra-up

# 2. Restore 91.363 batas wilayah Indonesia, jalankan migrasi (v1-v3), & seed akun Verifikator
make bootstrap-wilayah
make migrate-up
make seed

# 3. (Direkomendasikan) Impor 1,5+ juta POI Overture Maps Indonesia ke schema geodata (0 API key)
make bootstrap-overture

# 4. (Opsional untuk full self-hosted offline peta jalan & search lokal)
make bootstrap-pmtiles
make bootstrap-photon && make infra-photon

# 5. Jalankan backend Go (:8080) dan frontend Vite (:5173) di 2 terminal
make dev-api
make dev-web

# 6. (Opsional tes GPS HP lewat HTTPS) Buka Cloudflare Quick Tunnel
make dev-tunnel
```

Login dev default (dari `deploy/.env.example`):
- Username: `verifikator` · Password: `ChangeMe123!`

## Cek & Perbarui Sumber Data Geodata

```bash
# Cek versi terbaru Protomaps, Photon Indonesia, & Overture Maps vs lokal
make check-geodata

# Perbarui aset lokal secara aman (atomic swap + rollback otomatis)
make update-geodata
```

## Menjalankan Pengujian

```bash
# Backend: sqlc + unit/race + live PostGIS/SeaweedFS integration tests
set -a && . ./deploy/.env && set +a
cd backend && sqlc vet && go test -v -race ./...

# Frontend: typecheck + Vitest (GPS, Kalman, Geodesy, Parsers) + build
cd frontend && npm run typecheck && npm test && npm run build
```

Lihat [deploy/README.md](deploy/README.md) untuk panduan deployment VPS produksi, rotasi kredensial, cron backup & auto-update, serta kalibrasi GPS/RTK lapangan.
