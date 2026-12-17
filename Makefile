.PHONY: help env-init infra-up infra-down infra-logs bootstrap-wilayah bootstrap-pmtiles bootstrap-photon bootstrap-overture check-geodata update-geodata migrate-up migrate-down migrate-status sqlc seed dev-api dev-web dev-tunnel test

CONTAINER_CLI ?= $(shell docker info >/dev/null 2>&1 && echo docker || echo podman)
COMPOSE_DEV := $(CONTAINER_CLI) compose --env-file deploy/.env -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml
COMPOSE_PROD := $(CONTAINER_CLI) compose --env-file deploy/.env -f deploy/docker-compose.yml

help:
	@echo "Target utama:"
	@echo "  make env-init           - Salin deploy/.env.example -> deploy/.env (jika belum ada)"
	@echo "  make infra-up           - Jalankan Postgres/PostGIS + SeaweedFS (dev)"
	@echo "  make infra-photon       - Jalankan juga Photon geocoder Indonesia (dev)"
	@echo "  make infra-down         - Hentikan container dev"
	@echo "  make bootstrap-wilayah  - Restore wilayah_indonesia_lite.sql.gz ke Postgres"
	@echo "  make bootstrap-pmtiles  - Ekstrak indonesia.pmtiles + fonts/sprites Protomaps"
	@echo "  make bootstrap-photon   - Unduh dump mingguan Photon Indonesia"
	@echo "  make bootstrap-overture - Impor POI Overture Maps Indonesia ke Postgres (geodata)"
	@echo "  make check-geodata      - Cek versi terbaru Protomaps, Photon, & Overture vs lokal"
	@echo "  make update-geodata     - Perbarui PMTiles & index Photon secara aman"
	@echo "  make migrate-up         - Jalankan migrasi Goose schema app"
	@echo "  make migrate-status     - Cek status migrasi Goose"
	@echo "  make sqlc               - Generate kode Go type-safe dari SQL via sqlc"
	@echo "  make seed               - Seed akun Verifikator awal & kategori default"
	@echo "  make dev-api            - Jalankan backend Go secara lokal"
	@echo "  make dev-web            - Jalankan frontend Vite secara lokal"
	@echo "  make dev-tunnel         - Ekspos dev web HTTPS via Cloudflare Quick Tunnel"

env-init:
	@if [ ! -f deploy/.env ]; then cp deploy/.env.example deploy/.env && echo "Created deploy/.env (edit credentials before production!)"; else echo "deploy/.env already exists"; fi

infra-up: env-init
	$(COMPOSE_DEV) up -d postgres seaweedfs

infra-photon: env-init
	$(COMPOSE_DEV) up -d postgres seaweedfs photon

infra-down:
	$(COMPOSE_DEV) down

infra-logs:
	$(COMPOSE_DEV) logs -f

bootstrap-wilayah: env-init
	./scripts/bootstrap-wilayah.sh

bootstrap-pmtiles:
	./scripts/bootstrap-pmtiles.sh

bootstrap-photon:
	./scripts/bootstrap-photon.sh

bootstrap-overture: env-init
	./scripts/bootstrap-overture-pois.sh

check-geodata:
	./scripts/update-geodata.sh --check

update-geodata:
	./scripts/update-geodata.sh

migrate-up: env-init
	@set -a && . ./deploy/.env && set +a && \
	goose -dir backend/db/migrations postgres "postgres://$${POSTGRES_USER}:$${POSTGRES_PASSWORD}@127.0.0.1:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB}?sslmode=disable" up

migrate-down: env-init
	@set -a && . ./deploy/.env && set +a && \
	goose -dir backend/db/migrations postgres "postgres://$${POSTGRES_USER}:$${POSTGRES_PASSWORD}@127.0.0.1:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB}?sslmode=disable" down

migrate-status: env-init
	@set -a && . ./deploy/.env && set +a && \
	goose -dir backend/db/migrations postgres "postgres://$${POSTGRES_USER}:$${POSTGRES_PASSWORD}@127.0.0.1:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB}?sslmode=disable" status

sqlc:
	cd backend && sqlc vet && sqlc generate

seed: env-init
	@set -a && . ./deploy/.env && set +a && \
	cd backend && go run ./cmd/seed

dev-api: env-init
	@set -a && . ./deploy/.env && set +a && \
	cd backend && go run ./cmd/api

dev-web:
	cd frontend && npm run dev

dev-tunnel:
	cloudflared tunnel --url http://127.0.0.1:5173

test:
	cd backend && go test -v -race ./...
	cd frontend && npm run typecheck && npm test
