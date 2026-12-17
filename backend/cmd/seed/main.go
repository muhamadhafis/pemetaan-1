package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/httpx"
)

func main() {
	ctx := context.Background()
	dbURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dbURL == "" {
		log.Fatal("DATABASE_URL is required")
	}

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		log.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	username := envOr("SEED_ADMIN_USERNAME", "verifikator")
	email := strings.ToLower(envOr("SEED_ADMIN_EMAIL", "verifikator@monitoring.local"))
	password := envOr("SEED_ADMIN_PASSWORD", "ChangeMe123!")
	fullName := envOr("SEED_ADMIN_NAME", "Verifikator Nasional")

	hash, err := auth.HashPassword(password)
	if err != nil {
		log.Fatalf("hash admin password: %v", err)
	}

	tag, err := pool.Exec(ctx, `
		INSERT INTO app.users (id, username, email, full_name, password_hash, role, is_active)
		VALUES ($1, $2, $3, $4, $5, 'verifikator', true)
		ON CONFLICT (username) DO NOTHING
	`, httpx.NewID(), username, email, fullName, hash)
	if err != nil {
		log.Fatalf("seed verifikator: %v", err)
	}
	if tag.RowsAffected() > 0 {
		fmt.Printf("Created verifikator account: username=%s email=%s\n", username, email)
	} else {
		fmt.Printf("Verifikator account '%s' already exists, skipped.\n", username)
	}

	type seedCat struct {
		domain, name, slug, color, icon string
		order                           int
	}
	defaults := []seedCat{
		// Kategori Pelaporan
		{"report", "Infrastruktur & Jalan", "infrastruktur-jalan", "#ea580c", "construction", 1},
		{"report", "Bencana & Lingkungan", "bencana-lingkungan", "#dc2626", "alert-triangle", 2},
		{"report", "Fasilitas Umum", "fasilitas-umum", "#2563eb", "building", 3},
		{"report", "Batas & Sengketa Lahan", "batas-sengketa-lahan", "#9333ea", "landmark", 4},
		{"report", "Laporan Lainnya", "laporan-lainnya", "#475569", "map-pin", 5},
		// Kategori Pemetaan Tanah / Wilayah
		{"mapped_area", "Lahan Pertanian / Sawah", "lahan-pertanian", "#16a34a", "sprout", 1},
		{"mapped_area", "Permukiman / Bangunan", "permukiman-bangunan", "#d97706", "home", 2},
		{"mapped_area", "Perkebunan / Kehutanan", "perkebunan-kehutanan", "#15803d", "trees", 3},
		{"mapped_area", "Aset & Fasilitas Publik", "aset-fasilitas-publik", "#0284c7", "landmark", 4},
		{"mapped_area", "Zona Pemetaan Khusus", "zona-pemetaan-khusus", "#7c3aed", "layers", 5},
	}

	insertedCats := 0
	for _, c := range defaults {
		res, err := pool.Exec(ctx, `
			INSERT INTO app.categories (id, domain, name, slug, color_hex, icon, is_active, sort_order)
			VALUES ($1, $2, $3, $4, $5, $6, true, $7)
			ON CONFLICT (domain, slug) DO NOTHING
		`, httpx.NewID(), c.domain, c.name, c.slug, c.color, c.icon, c.order)
		if err != nil {
			log.Fatalf("seed category %s: %v", c.slug, err)
		}
		insertedCats += int(res.RowsAffected())
	}
	fmt.Printf("Seeded %d default categories (existing skipped).\n", insertedCats)
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
