# Panduan Deployment Produksi (1 VPS Linux · Docker / Podman Compose)

Target rekomendasi: **1 VPS Linux 4 vCPU / 8 GB RAM / ≥ 80 GB NVMe** (Ubuntu 24.04 / Debian 12 / Rocky / Fedora) + 1 domain/subdomain (mis. `monitoring.organisasi.id`) diarahkan ke IP publik VPS (`A` record).

> **Penting:** Browser mobile (Android Chrome & iOS Safari) **mewajibkan HTTPS** untuk mengakses GPS (`navigator.geolocation`) dan *Screen Wake Lock*. Caddy otomatis menerbitkan & memperbarui sertifikat TLS Let's Encrypt begitu `APP_DOMAIN` diisi domain asli yang mengarah ke VPS.

---

## 1. Persiapan Environment & Rotasi Kredensial

```bash
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
```

Ubah **seluruh** nilai sensitif berikut di `deploy/.env`:
- `APP_DOMAIN=monitoring.organisasi.id`
- `APP_ENV=production`
- `COOKIE_SECURE=true`
- `ALLOWED_ORIGINS=https://monitoring.organisasi.id`
- `POSTGRES_PASSWORD=<password-acak-kuat-32-karakter>`
- `DATABASE_URL=postgres://monitoring:<POSTGRES_PASSWORD>@postgres:5432/monitoring?sslmode=disable`
- `S3_ACCESS_KEY` & `S3_SECRET_KEY` (wajib cocok dengan `deploy/seaweedfs/s3.json`!)
- `SEED_ADMIN_USERNAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`
- *(Opsional Citra Satelit)* `SATELLITE_TILE_URL` & `SATELLITE_ATTRIBUTION` (mis. ArcGIS/MapTiler free tier dengan API key resmi, atau EOxCloudless untuk non-komersial).

Perbarui pula kredensial yang sama pada `deploy/seaweedfs/s3.json` dan pastikan file tetap terbaca oleh container:
```bash
chmod 644 deploy/seaweedfs/s3.json deploy/Caddyfile
```

---

## 2. Build Frontend & Bootstrap Aset Spasial Indonesia (Sekali Jalan)

```bash
# 1. Build static frontend dist untuk dilayani Caddy
cd frontend && npm ci && npm run build && cd ..

# 2. Unduh basemap OSM Indonesia (.pmtiles ~1.5 GB) + font glyphs & sprites (~15 MB) — 0 API key
./scripts/bootstrap-pmtiles.sh

# 3. Unduh dump mingguan Photon jalan/POI Indonesia (~178 MB) — 0 API key
./scripts/bootstrap-photon.sh

# 4. (Opsional, direkomendasikan) Impor jutaan POI Overture Maps Indonesia ke schema geodata — 0 API key
./scripts/bootstrap-overture-pois.sh
```

---

## 3. Jalankan Stack Produksi, Restore Wilayah, Migrasi, & Seed

```bash
# Jalankan database & storage terlebih dahulu
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d postgres seaweedfs

# Restore 91.363 wilayah Indonesia (BIG/Kemendagri)
./scripts/bootstrap-wilayah.sh

# Jalankan migrasi schema app (Goose)
make migrate-up

# Jalankan seluruh stack (API Go + Photon Indonesia + Caddy HTTPS)
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d --build

# Seed akun Verifikator pertama & 10 kategori default
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec api /app/seed
```

Verifikasi kesehatan layanan:
```bash
curl -sS https://monitoring.organisasi.id/healthz
docker stats --no-stream
```

---

## 4. Cron Backup Harian & Pembaruan Data Berkala

Tambahkan ke `crontab -e` pada host VPS:
```cron
# Backup harian jam 02:30 WIB (schema app PostgreSQL + volume SeaweedFS, retensi 14 hari)
30 2 * * * /opt/monitoring/scripts/backup.sh >> /var/log/monitoring-backup.log 2>&1

# Auto-update peta PMTiles + index Photon Indonesia setiap Minggu jam 03:30 WIB (flock + cek disk + rollback otomatis)
30 3 * * 0 /opt/monitoring/scripts/update-geodata.sh >> /var/log/monitoring-geodata.log 2>&1
```

---

## 5. Panduan Uji & Penggunaan GPS Presisi Tinggi di Lapangan (Mobile)

1. **GPS HP Standar (Akurasi ~3–8m):**
   - Buka modul **Pemetaan → Ukur & Petakan Tanah** di tempat terbuka (hindari bawah atap/pohon lebat).
   - Pilih preset **Presisi Tanah (≤ 5m)** lalu klik **Aktifkan GPS**. Tunggu 15–30 detik hingga indikator berubah **Hijau (Terkalibrasi)**.
   - Gunakan **Mode Patok Sudut (8–12 detik/patok)** di setiap pojok lahan untuk meredam *multipath drift*.
   - Opsional: gunakan **Kalibrasi Offset Patok** jika berdiri di titik sudut yang terlihat jelas pada citra satelit.
2. **Receiver GNSS / RTK Eksternal (Akurasi Sub-Meter / Sentimeter — Android):**
   - Hubungkan receiver GNSS/RTK Bluetooth (u-blox ZED-F9P, Emlid Reach, Bad Elf, Trimble, dll.) ke HP Android melalui aplikasi **NTRIP / Bluetooth GNSS** dan aktifkan **Select mock location app** di Developer Options Android.
   - Buka aplikasi di Chrome Android, pilih preset **Ultra / RTK (≤ 2m)** — HUD kalibrasi otomatis mendeteksi **`GNSS Eksternal / RTK Terdeteksi`** saat akurasi `< 1.5m`.
3. **Catatan iOS Safari:** Biarkan layar tetap menyala saat berjalan keliling batas; seluruh vertex otomatis tersimpan ke **IndexedDB** lokal sehingga aman bila sinyal seluler terputus.
