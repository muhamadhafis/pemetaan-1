# AGENTS.md — Handoff & Engineering Guide (PetaPantau Indonesia)

Panduan teknis padat untuk AI coding agent dan developer yang melanjutkan proyek **PetaPantau Indonesia** (`/home/der/dev/monitoring` · repo `pemetaan-1`).

---

## 1. Gambaran Sistem & Prinsip Arsitektur

- **Tujuan:** Platform internal (**wajib login**) untuk monitoring wilayah, pelaporan lokasi, dan pemetaan bidang tanah berkalibrasi GPS realtime khusus **seluruh Indonesia** (38 Provinsi, 514 Kab/Kota, 7.282 Kecamatan, 83.529 Desa/Kelurahan = **91.363 wilayah**).
- **Target Operasional:** 100% open-source, self-hosted, **0 API key wajib**, awet 10 tahun (2026–2036), ringan di **1 VPS Linux 4 vCPU / 8 GB RAM / ≥ 80 GB NVMe**.
- **2 Role Internal (RBAC Ketat):**
  - `verifikator`: akses nasional + verifikasi laporan/bidang + admin user & kategori.
  - `pelapor`: terisolasi ketat pada `assigned_region_code` & `assigned_region_level` (1=Provinsi, 2=Kab/Kota, 3=Kecamatan, 4=Desa/Kelurahan).

### Stack Utama
| Lapisan | Teknologi |
| :--- | :--- |
| **Frontend** | Vite 6.4 + React 19 + TypeScript + Tailwind CSS v4 + **MapLibre GL JS** + **Protomaps PMTiles** / **OpenFreeMap** + **Esri Satellite Hybrid** + **Terra Draw** + **ECharts** + **TanStack Query** + **IndexedDB Draft Store** |
| **Backend** | **Go 1.25+** + **Chi v5** + **pgx/v5** + **sqlc** + **Goose** + **Argon2id** (`HttpOnly` cookie session) + **AWS S3 SDK v2** + **SSE (`LISTEN/NOTIFY`)** |
| **Database** | **PostgreSQL 17 + PostGIS 3.5** (3 schema terpisah: `wilayah`, `app`, `geodata`) |
| **Search & POI** | **Wilayah Kemendagri** + **Overture Maps Places v2.1.0** (`geodata.overture_places`, 1,5 jt POI ID) + **komoot/photon 1.3.0** lokal + fallback opsional **Photon/Nominatim OSM** |
| **Media & Proxy** | **SeaweedFS** (`weed server -s3`, Apache 2.0, akses privat lewat Go API) + **Caddy v2** (auto-HTTPS TLS wajib GPS mobile + HTTP Range Requests `.pmtiles` via `forward_auth`) |

---

## 2. Pemisahan 3 Schema Database (WAJIB DIPERTAHANKAN)

| Schema | Sumber & Pengelola | Aturan Penting |
| :--- | :--- | :--- |
| **`wilayah`** | Restore dari `wilayah_indonesia_lite.sql.gz` (BIG/Kemendagri `2026-06-01`, 91.363 wilayah) via `scripts/bootstrap-wilayah.sh` | **Read-only.** Jangan diubah lewat migrasi Goose. Fungsi kunci: `wilayah.search_regions`, `wilayah.reverse_geocode` (<2 ms), `wilayah.dataset_metadata`. |
| **`app`** | Migrasi Goose `00001_init_app_schema.sql` & `00002_notify_triggers.sql` (`users`, `sessions`, `categories`, `reports`, `mapped_areas`, `media_files`, `audit_logs`) | **Hanya data transaksi pengguna.** Di-backup harian oleh `scripts/backup.sh --schema=app`. **Jangan pernah** memasukkan dataset publik besar ke schema ini. |
| **`geodata`** | Migrasi Goose `00003_overture_pois.sql` + ETL `scripts/bootstrap-overture-pois.py` (`overture_places`, `dataset_metadata`) | Data publik Overture Maps Places Indonesia (~1,5 jt baris, ~797 MB dgn 4 indeks). Di-refresh bulanan via **atomic table swap** (0 detik downtime) dan sengaja tidak ikut backup harian `app`. |

---

## 3. Peta File Kunci

### Infrastruktur & Geodata Scripts
- `Makefile` — seluruh shortcut dev, migrasi, seed, `dev-tunnel`, `bootstrap-overture`, `check-geodata`, `update-geodata`.
- `deploy/docker-compose.yml` & `deploy/docker-compose.dev.yml` — Postgres/PostGIS, SeaweedFS, `photon` (`./photon`), `api`, `caddy`.
- `deploy/Caddyfile` — auto-HTTPS, unbuffered SSE `/api/v1/events`, `/basemap/*` via `forward_auth /api/v1/auth/check`.
- `deploy/photon/{Dockerfile,entrypoint.sh}` — build resmi `komoot/photon` 1.3.0 (`eclipse-temurin:21-jre-noble`, `glibc`) untuk dump mingguan Indonesia (`178 MB`).
- `scripts/bootstrap-wilayah.sh`, `scripts/bootstrap-pmtiles.sh`, `scripts/bootstrap-photon.sh`, `scripts/bootstrap-overture-pois.{sh,py}`, `scripts/update-geodata.sh`, `scripts/backup.sh`.

### Backend (`backend/`)
- `cmd/api/main.go` & `cmd/api/integration_test.go` — router Chi, middleware (`CORSMiddleware`, `CSRFGuard`, `RequireAuth`, `RequireVerifikator`), & test integrasi end-to-end live PostGIS+SeaweedFS.
- `cmd/seed/main.go` — seed akun Verifikator awal + 10 kategori default.
- `db/migrations/00001..00003_*.sql`, `db/queries/*.sql`, `db/schema_wilayah_ref.sql`, `sqlc.yaml` — SQL & codegen ke `internal/db/sqlcdb/`.
- `internal/config/config.go` — loader env + `BasemapVersion()` (membaca `data/basemap/version.json` untuk cache-busting `?v=`).
- `internal/auth/` — Argon2id, sesi opaque `HttpOnly`, rate limiter, regional RBAC (`Principal.ScopeSQL`, `AllowsRegion`), `CSRFGuard` (`auth_test.go`).
- `internal/search/handler.go` — Wilayah-Assisted Hybrid Search: normalisasi singkatan ID (`jl.`, `gg.`, `kec.`), ekstraksi bbox anchor dari `wilayah.regions`, query paralel `geodata.overture_places` (`<5.2 ms`) + Photon lokal + fallback opsional Photon/Nominatim OSM, deduplikasi & ranking.
- `internal/tiles/handler.go` — 4 endpoint MVT (`RegionsTile`, `ReportsTile`, `AreasTile`, `POIsTile` zoom-tiered `z>=14` `<0.3 ms`).
- `internal/reports/handler.go`, `internal/areas/handler.go` (validasi PostGIS, luas geodesik `ST_Area(geography)`, deteksi overlap `ST_Intersects`), `internal/media/handler.go` (SeaweedFS S3 + validasi magic bytes), `internal/dashboard/handler.go` (+ `BuildDataFreshness` & stale > 45 hari), `internal/sse/hub.go` (LISTEN/NOTIFY terfilter RBAC), `internal/export/handler.go` (CSV anti-formula-injection & GeoJSON), `internal/admin/handler.go`.

### Frontend (`frontend/src/`)
- `theme/ThemeContext.tsx` & `index.css` — Light/Dark theme eksplisit via `:root[data-theme="light"|"dark"]` + CSS custom properties.
- `api/{types,client,useSSE}.ts` & `auth/{AuthContext,LoginPage}.tsx`.
- `map/mapStyles.ts` — 4 mode peta (`light`, `dark`, `satellite` hybrid overlay jalan/tol/sungai/POI, `admin`), `?v=<basemap_version>` cache-busting PMTiles.
- `map/MonitoringMap.tsx` — peta full-bleed, 4 layer MVT (termasuk `mvt-pois` berwarna per kategori + klik Inspector + tombol `+ Buat Laporan di Lokasi Ini`), kontrol layer, & mempertahankan posisi kamera saat ganti mode.
- `features/search/UnifiedSearchBar.tsx`, `features/reports/ReportsView.tsx`, `features/areas/{AreasView,LandSurveyWorkspace}.tsx`, `features/dashboard/DashboardView.tsx` (ECharts + kartu 5-tile **Kesegaran Sumber Data**), `features/admin/AdminView.tsx`.
- `gps/{geodesy,kalman,calibration,parsers,wakeLock,draftStore,photoCompress,gps.test}.ts` — mesin GPS presisi (warm-up cold-start, 4 preset hingga RTK ≤ 2m, Kalman 2D + anti-lonjakan >15 m/s, weighted patok averaging + outlier rejection, benchmark offset ≤ 15m, auto-save IndexedDB, kompresi foto WebP + EXIF).

---

## 4. Invariants & Gotchas Krusial (JANGAN DILANGGAR)

1. **Vite Proxy WAJIB `changeOrigin: false` (`frontend/vite.config.ts`):**
   - `CSRFGuard` di `backend/internal/auth/middleware.go` membandingkan `Origin` vs `r.Host`. Jika `changeOrigin: true`, Vite menimpa `Host` menjadi `127.0.0.1:8080` sehingga login via Cloudflare Quick Tunnel (`*.trycloudflare.com`) atau LAN IP langsung gagal **`403 origin tidak diizinkan`**.
   - Pertahankan `allowedHosts: [".trycloudflare.com"]` dan `make dev-tunnel` menarget `http://127.0.0.1:5173` (bukan IP Wi-Fi LAN).
2. **Tailwind v4 Theme via `data-theme`, BUKAN class `.dark`:**
   - Selalu gunakan CSS variables (`var(--bg-surface)`, `var(--fg-primary)`, `var(--signal-ok)`, `var(--signal-warn)`, dll.) dari `frontend/src/index.css`. Class `dark:*` tidak aktif saat toggle `data-theme="dark"`.
3. **MapLibre `symbol` Layer WAJIB Guard `glyphs`:**
   - Mode `Batas Wilayah` (`admin`) dan satelit murni tidak punya `glyphs`. Selalu cek `Boolean(map.getStyle()?.glyphs)` sebelum `addLayer` bertipe `symbol` dengan `text-field`, dan gunakan font `"Noto Sans Regular"` (terverifikasi tersedia di OpenFreeMap Liberty, OpenFreeMap Dark, & Protomaps).
4. **RBAC Fail-Closed:**
   - Setiap query baru untuk `reports`, `mapped_areas`, `tiles`, `dashboard`, `export`, dan `sse` wajib memakai `p.ScopeSQL(...)` / `p.AllowsRegion(...)`. Jika kolom wilayah `NULL` pada pelapor level 2–4, harus `false`.
5. **Photon Container WAJIB `glibc` (Ubuntu Noble):**
   - Jangan ganti `deploy/photon/Dockerfile` ke Alpine (`musl`) karena embedded OpenSearch 3.x / Lucene / JNA butuh `glibc`. Jangan kembali ke `rtuszik/photon-docker` (v1+ tidak mendukung region Indonesia).
6. **Overture ETL Schema `v2.1.0` & Urutan Swap:**
   - Gunakan `basic_category` & `taxonomy.primary` (bukan `categories.primary`).
   - Dalam transaksi atomic swap PostgreSQL (`scripts/bootstrap-overture-pois.py`), `DROP TABLE IF EXISTS geodata.overture_places_old` **WAJIB** dijalankan **sebelum** `ALTER INDEX ... RENAME` agar tidak bentrok nama indeks.
7. **`sqlc` Dummy Reference Schema:**
   - `backend/db/schema_wilayah_ref.sql` hanya dipakai oleh `sqlc` (pakai dummy table + `RETURNS SETOF` karena `sqlc` tidak mengurai `RETURNS TABLE`). **Jangan pernah** dieksekusi ke PostgreSQL.
8. **SELinux (Fedora) & Podman:**
   - Host pengembangan memakai Fedora SELinux Enforcing + Podman. Semua bind mount di `deploy/docker-compose.yml` wajib memakai label `:z` atau `:ro,z` dan permission file readable (`chmod 644 deploy/seaweedfs/s3.json deploy/Caddyfile`).
9. **Keamanan Wajib:**
   - ECharts tooltip wajib `renderMode: "richText"` (mitigasi XSS).
   - Upload media wajib validasi magic bytes (`http.DetectContentType`), bukan header `Content-Type`.
   - Jangan pernah commit `deploy/.env`, `wilayah_indonesia_lite.sql.gz`, atau folder `data/`. Sebelum produksi, wajib set `COOKIE_SECURE=true` dan rotasi seluruh password & kunci S3 (`deploy/seaweedfs/s3.json`).

---

## 5. Perintah Verifikasi Wajib Sebelum Selesai

```bash
# 1. Validasi script shell & Python
bash -n scripts/*.sh deploy/photon/entrypoint.sh
python3 -m py_compile scripts/bootstrap-overture-pois.py

# 2. Backend: sqlc + unit/race + live PostGIS/SeaweedFS integration test
cd backend && sqlc vet
set -a && . ./deploy/.env && set +a
DATABASE_URL="$DATABASE_URL" go test -C backend -v -race -count=1 ./...
# (Opsional uji live search jalan Cikunir + Overture)
DATABASE_URL="$DATABASE_URL" RUN_ONLINE_SEARCH_TEST=1 go test -C backend -v -race ./internal/search/...

# 3. Frontend: typecheck + Vitest (GPS/Geodesy/Kalman/Parsers) + production build
npm --prefix frontend run typecheck && npm --prefix frontend test && npm --prefix frontend run build

# 4. Cek kesegaran & konektivitas sumber geodata (Protomaps, Photon, Overture STAC)
make check-geodata
```

---

## 6. Status Terkini (Desember 2026) & Catatan Lanjutan

### Sudah Selesai & Terverifikasi Live
- Seluruh 5 fase inti aplikasi + 13 langkah `TestEndToEndAPIWorkflow` (PG17 + PostGIS 3.5 + SeaweedFS) + 9/9 Vitest GPS/Geodesi + uji Chromium desktop & mobile (`390×844`).
- 4 mode peta (`Terang`, `Gelap`, `Satelit Hybrid`, `Batas Wilayah`) + toggle tema Light/Dark + Wilayah-Assisted Hybrid Search (`jalan jakarta cikunir bekasi selatan`, `indomaret cikunir`, `klinik nadya bekasi`).
- Akses HTTPS dev HP via Cloudflare Quick Tunnel (`make dev-tunnel`, login & proteksi CSRF terverifikasi live).
- Auto-update geodata anti-rusak (`scripts/update-geodata.sh`: `flock`, cek disk `df`, `pmtiles show`, staging import + rollback otomatis Photon) + kartu **Kesegaran Sumber Data** (peringatan stale > 45 hari).
- Impor penuh **1.504.748 POI aktif Overture Maps Indonesia (`2026-12-16.0`)** di `geodata.overture_places` (`5,17 ms` search Bekasi Selatan, `0,27 ms` MVT tile `z=15`).

### Belum Dijalankan di Mesin Dev (Siap Dijalankan Saat Deploy VPS)
- Ekstraksi lokal penuh `make bootstrap-pmtiles` (~1,5 GB `data/basemap/indonesia.pmtiles`) — saat ini dev memakai OpenFreeMap live fallback (mingguan).
- Uji build & import penuh container `deploy/photon/Dockerfile` (butuh ≥ 2 GB RAM & ~1–3 menit import 178 MB dump) — saat ini dev memakai fallback live Photon/Nominatim OSM + 1,5 jt POI Overture lokal.
- Rotasi kredensial produksi (`deploy/.env` & `deploy/seaweedfs/s3.json`) dan aktivasi cron mingguan di VPS sesuai `deploy/README.md`.
