package search

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/db/sqlcdb"
)

func TestNormalizeIndonesianQuery(t *testing.T) {
	cases := map[string]string{
		"Jl. Jakarta, Cikunir, Kec. Bekasi Selatan": "jalan jakarta cikunir kecamatan bekasi selatan",
		"Jln Sudirman":                              "jalan sudirman",
		"Gg. Melati Kab. Bandung":                   "gang melati kabupaten bandung",
	}
	for in, want := range cases {
		if got := normalizeIndonesianQuery(in); got != want {
			t.Errorf("normalize(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestClassifyIndonesianCategory(t *testing.T) {
	if got := classifyIndonesianCategory("shop", "convenience", "Indomaret Cikunir"); got != "Minimarket" {
		t.Fatalf("expected Minimarket, got %q", got)
	}
	if got := classifyIndonesianCategory("highway", "motorway_junction", "Cikunir"); got != "Gerbang Tol" {
		t.Fatalf("expected Gerbang Tol, got %q", got)
	}
	if got := classifyIndonesianCategory("amenity", "school", "SDN 01"); got != "Sekolah / Kampus" {
		t.Fatalf("expected Sekolah / Kampus, got %q", got)
	}
	if got := classifyIndonesianCategory("highway", "residential", "Jalan Jakarta"); got != "Jalan" {
		t.Fatalf("expected Jalan, got %q", got)
	}
}

func TestLiveWilayahAssistedSearchCikunir(t *testing.T) {
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" || os.Getenv("RUN_ONLINE_SEARCH_TEST") != "1" {
		t.Skip("set DATABASE_URL and RUN_ONLINE_SEARCH_TEST=1 to run live Cikunir geocoder check")
	}

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	h := NewHandler(pool, sqlcdb.New(pool), "http://127.0.0.1:19999", true)
	places, avail := h.searchPlacesHybrid(ctx, normalizeIndonesianQuery("jalan jakarta cikunir bekasi selatan"), 8, nil, nil, nil)
	if !avail {
		t.Fatal("expected online fallback to be available")
	}
	if len(places) == 0 {
		t.Fatal("expected results for 'jalan jakarta cikunir bekasi selatan'")
	}

	top := places[0]
	low := strings.ToLower(top.DisplayName)
	if !strings.Contains(low, "jakarta") || !strings.Contains(low, "cikunir") {
		t.Fatalf("expected top hit to contain 'jakarta' and 'cikunir', got: %+v", top)
	}
	t.Logf("TOP HIT: %s (%s) [%.6f, %.6f] via %s", top.DisplayName, top.CategoryLabel, top.Lat, top.Lng, top.Source)
}
