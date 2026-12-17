package dashboard

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"monitoring/backend/internal/config"
)

func TestBuildDataFreshness(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)

	t.Run("online live fallback when local assets missing", func(t *testing.T) {
		tmp := t.TempDir()
		cfg := config.Config{
			DataDir:               tmp,
			BasemapOnlineFallback: true,
			SearchOnlineFallback:  true,
			SatelliteAttribution:  "© Esri, Maxar",
		}
		if got := cfg.BasemapVersion(); got != "" {
			t.Fatalf("expected empty basemap version, got %q", got)
		}

		h := NewHandler(nil, cfg)
		f := h.BuildDataFreshness(context.Background(), now)
		if f.Basemap.Mode != "online_live" || f.Basemap.Stale {
			t.Fatalf("unexpected basemap freshness: %+v", f.Basemap)
		}
		if f.Geocoder.Mode != "online_live" || f.Geocoder.Stale {
			t.Fatalf("unexpected geocoder freshness: %+v", f.Geocoder)
		}
		if !f.Satellite.Enabled || f.Satellite.Provider != "© Esri, Maxar" {
			t.Fatalf("unexpected satellite freshness: %+v", f.Satellite)
		}
	})

	t.Run("self hosted fresh assets and basemap cache busting version", func(t *testing.T) {
		tmp := t.TempDir()
		basemapDir := filepath.Join(tmp, "basemap")
		photonNode := filepath.Join(tmp, "photon", "photon_data", "node_1")
		if err := os.MkdirAll(basemapDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(photonNode, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(basemapDir, "indonesia.pmtiles"), []byte("PM"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(basemapDir, "version.json"), []byte(`{"build_key":"20261215","build_date":"2026-12-15","updated_at":"2026-12-15T03:00:00Z"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(tmp, "photon", "version.json"), []byte(`{"dump_date":"2026-12-14","updated_at":"2026-12-14T07:00:00Z"}`), 0o644); err != nil {
			t.Fatal(err)
		}

		cfg := config.Config{
			DataDir:              tmp,
			SearchOnlineFallback: true,
		}
		if got := cfg.BasemapVersion(); got != "20261215" {
			t.Fatalf("expected basemap version 20261215, got %q", got)
		}

		h := NewHandler(nil, cfg)
		f := h.BuildDataFreshness(context.Background(), now)
		if f.Basemap.Mode != "self_hosted" || f.Basemap.Date != "2026-12-15" || f.Basemap.Stale {
			t.Fatalf("expected fresh self_hosted basemap, got %+v", f.Basemap)
		}
		if f.Geocoder.Mode != "self_hosted" || f.Geocoder.Date != "2026-12-14" || f.Geocoder.Stale {
			t.Fatalf("expected fresh self_hosted geocoder, got %+v", f.Geocoder)
		}
	})

	t.Run("flags self hosted assets older than 45 days as stale", func(t *testing.T) {
		tmp := t.TempDir()
		basemapDir := filepath.Join(tmp, "basemap")
		photonNode := filepath.Join(tmp, "photon", "photon_data", "node_1")
		_ = os.MkdirAll(basemapDir, 0o755)
		_ = os.MkdirAll(photonNode, 0o755)
		_ = os.WriteFile(filepath.Join(basemapDir, "indonesia.pmtiles"), []byte("PM"), 0o644)
		_ = os.WriteFile(filepath.Join(basemapDir, "version.json"), []byte(`{"build_key":"20261001","build_date":"2026-10-01"}`), 0o644)
		_ = os.WriteFile(filepath.Join(tmp, "photon", "version.json"), []byte(`{"dump_date":"2026-10-15"}`), 0o644)

		h := NewHandler(nil, config.Config{DataDir: tmp})
		f := h.BuildDataFreshness(context.Background(), now)
		if !f.Basemap.Stale {
			t.Fatalf("expected basemap from 2026-10-01 to be stale, got %+v", f.Basemap)
		}
		if !f.Geocoder.Stale {
			t.Fatalf("expected geocoder from 2026-10-15 to be stale, got %+v", f.Geocoder)
		}
	})
}
