package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	AppEnv               string
	APIPort              string
	DatabaseURL          string
	S3Endpoint           string
	S3Bucket             string
	S3AccessKey          string
	S3SecretKey          string
	S3Region             string
	PhotonURL             string
	DataDir               string
	CookieSecure          bool
	SessionTTL           time.Duration
	AllowedOrigins       []string
	SatelliteTileURL      string
	SatelliteAttribution  string
	BasemapOnlineFallback bool
	SearchOnlineFallback  bool
}

func Load() (Config, error) {
	ttlHours := envInt("SESSION_TTL_HOURS", 168)
	if ttlHours < 1 {
		ttlHours = 24
	}

	cfg := Config{
		AppEnv:               envStr("APP_ENV", "development"),
		APIPort:              envStr("API_PORT", "8080"),
		DatabaseURL:          strings.TrimSpace(os.Getenv("DATABASE_URL")),
		S3Endpoint:           envStr("S3_ENDPOINT", "http://127.0.0.1:8333"),
		S3Bucket:             envStr("S3_BUCKET", "monitoring-media"),
		S3AccessKey:          strings.TrimSpace(os.Getenv("S3_ACCESS_KEY")),
		S3SecretKey:          strings.TrimSpace(os.Getenv("S3_SECRET_KEY")),
		S3Region:             envStr("S3_REGION", "id-local"),
		PhotonURL:             strings.TrimRight(envStr("PHOTON_URL", "http://127.0.0.1:2322"), "/"),
		DataDir:               envStr("DATA_DIR", "../data"),
		CookieSecure:          envBool("COOKIE_SECURE", false),
		SessionTTL:           time.Duration(ttlHours) * time.Hour,
		AllowedOrigins:       splitCSV(envStr("ALLOWED_ORIGINS", "https://localhost,http://localhost:5173,http://127.0.0.1:5173")),
		SatelliteTileURL:      strings.TrimSpace(os.Getenv("SATELLITE_TILE_URL")),
		SatelliteAttribution:  strings.TrimSpace(os.Getenv("SATELLITE_ATTRIBUTION")),
		BasemapOnlineFallback: envBool("BASEMAP_ONLINE_FALLBACK", true),
		SearchOnlineFallback:  envBool("SEARCH_ONLINE_FALLBACK", true),
	}

	if cfg.DatabaseURL == "" {
		return cfg, fmt.Errorf("DATABASE_URL is required")
	}
	if cfg.S3AccessKey == "" || cfg.S3SecretKey == "" {
		return cfg, fmt.Errorf("S3_ACCESS_KEY and S3_SECRET_KEY are required")
	}
	return cfg, nil
}

// BasemapVersion returns the current build_key of local indonesia.pmtiles (used for ?v= cache busting).
func (c Config) BasemapVersion() string {
	pmPath := filepath.Join(c.DataDir, "basemap", "indonesia.pmtiles")
	info, err := os.Stat(pmPath)
	if err != nil || info.IsDir() {
		return ""
	}
	raw, err := os.ReadFile(filepath.Join(c.DataDir, "basemap", "version.json"))
	if err == nil {
		var meta struct {
			BuildKey string `json:"build_key"`
		}
		if json.Unmarshal(raw, &meta) == nil && strings.TrimSpace(meta.BuildKey) != "" {
			return strings.TrimSpace(meta.BuildKey)
		}
	}
	return info.ModTime().UTC().Format("20060102")
}

func envStr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			return b
		}
	}
	return fallback
}

func splitCSV(v string) []string {
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if s := strings.TrimRight(strings.TrimSpace(p), "/"); s != "" {
			out = append(out, s)
		}
	}
	return out
}
