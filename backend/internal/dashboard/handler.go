package dashboard

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/config"
	"monitoring/backend/internal/httpx"
)

type Handler struct {
	pool *pgxpool.Pool
	cfg  config.Config
}

func NewHandler(pool *pgxpool.Pool, cfg config.Config) *Handler {
	return &Handler{pool: pool, cfg: cfg}
}

type countKV struct {
	Key   string `json:"key"`
	Count int64  `json:"count"`
}

type trendPoint struct {
	Date         string `json:"date"`
	ReportsCount int64  `json:"reports_count"`
	AreasCount   int64  `json:"areas_count"`
}

type topRegionItem struct {
	Code        string  `json:"code"`
	Name        string  `json:"name"`
	Reports     int64   `json:"reports"`
	Areas       int64   `json:"areas"`
	TotalAreaHa float64 `json:"total_area_ha"`
}

type categoryStat struct {
	ID       string `json:"id"`
	Domain   string `json:"domain"`
	Name     string `json:"name"`
	ColorHex string `json:"color_hex"`
	Count    int64  `json:"count"`
}

func (h *Handler) Summary(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, _ := auth.FromContext(ctx)

	rCond, rArgs, _ := p.ScopeSQL("rp", 1)
	rWhere := "TRUE"
	if rCond != "" {
		rWhere = rCond
	}

	aCond, aArgs, _ := p.ScopeSQL("ma", 1)
	aWhere := "TRUE"
	if aCond != "" {
		aWhere = aCond
	}

	var totalReports, pendingReports, totalAreas, pendingAreas int64
	var totalAreaHa float64

	_ = h.pool.QueryRow(ctx, fmt.Sprintf(`
		SELECT count(*), count(*) FILTER (WHERE rp.status = 'baru')
		FROM app.reports rp WHERE %s
	`, rWhere), rArgs...).Scan(&totalReports, &pendingReports)

	_ = h.pool.QueryRow(ctx, fmt.Sprintf(`
		SELECT count(*),
		       count(*) FILTER (WHERE ma.status = 'diajukan'),
		       ROUND((COALESCE(SUM(ma.area_m2), 0) / 10000.0)::numeric, 2)::double precision
		FROM app.mapped_areas ma WHERE %s
	`, aWhere), aArgs...).Scan(&totalAreas, &pendingAreas, &totalAreaHa)

	// Reports by status
	reportsByStatus := make([]countKV, 0)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		SELECT rp.status, count(*) FROM app.reports rp WHERE %s GROUP BY rp.status ORDER BY count(*) DESC
	`, rWhere), rArgs...); err == nil {
		for rows.Next() {
			var kv countKV
			if rows.Scan(&kv.Key, &kv.Count) == nil {
				reportsByStatus = append(reportsByStatus, kv)
			}
		}
		rows.Close()
	}

	// Reports by urgency
	reportsByUrgency := make([]countKV, 0)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		SELECT rp.urgency, count(*) FROM app.reports rp WHERE %s GROUP BY rp.urgency ORDER BY count(*) DESC
	`, rWhere), rArgs...); err == nil {
		for rows.Next() {
			var kv countKV
			if rows.Scan(&kv.Key, &kv.Count) == nil {
				reportsByUrgency = append(reportsByUrgency, kv)
			}
		}
		rows.Close()
	}

	// Mapped areas by status
	areasByStatus := make([]countKV, 0)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		SELECT ma.status, count(*) FROM app.mapped_areas ma WHERE %s GROUP BY ma.status ORDER BY count(*) DESC
	`, aWhere), aArgs...); err == nil {
		for rows.Next() {
			var kv countKV
			if rows.Scan(&kv.Key, &kv.Count) == nil {
				areasByStatus = append(areasByStatus, kv)
			}
		}
		rows.Close()
	}

	// 30-day daily trend
	trend := make([]trendPoint, 0, 30)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		WITH days AS (
			SELECT generate_series(current_date - interval '29 days', current_date, interval '1 day')::date AS d
		),
		r_agg AS (
			SELECT rp.created_at::date AS d, count(*) AS cnt
			FROM app.reports rp
			WHERE rp.created_at >= current_date - interval '29 days' AND %s
			GROUP BY 1
		),
		a_agg AS (
			SELECT ma.created_at::date AS d, count(*) AS cnt
			FROM app.mapped_areas ma
			WHERE ma.created_at >= current_date - interval '29 days' AND %s
			GROUP BY 1
		)
		SELECT days.d, COALESCE(r_agg.cnt, 0), COALESCE(a_agg.cnt, 0)
		FROM days
		LEFT JOIN r_agg ON r_agg.d = days.d
		LEFT JOIN a_agg ON a_agg.d = days.d
		ORDER BY days.d ASC
	`, rWhere, aWhere), rArgs...); err == nil {
		for rows.Next() {
			var d time.Time
			var tp trendPoint
			if rows.Scan(&d, &tp.ReportsCount, &tp.AreasCount) == nil {
				tp.Date = d.Format("2006-01-02")
				trend = append(trend, tp)
			}
		}
		rows.Close()
	}

	// Top regions: provinsi untuk verifikator, kabupaten/kecamatan untuk pelapor
	groupCol := "province_code"
	if !p.IsVerifikator() && p.AssignedRegionLevel != nil {
		switch *p.AssignedRegionLevel {
		case 1:
			groupCol = "regency_code"
		case 2:
			groupCol = "district_code"
		default:
			groupCol = "village_code"
		}
	}

	topRegions := make([]topRegionItem, 0)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		WITH r_cnt AS (
			SELECT rp.%s AS code, count(*) AS cnt FROM app.reports rp WHERE %s AND rp.%s IS NOT NULL GROUP BY 1
		),
		a_cnt AS (
			SELECT ma.%s AS code, count(*) AS cnt, COALESCE(SUM(ma.area_m2), 0)/10000.0 AS ha
			FROM app.mapped_areas ma WHERE %s AND ma.%s IS NOT NULL GROUP BY 1
		),
		all_codes AS (
			SELECT code FROM r_cnt UNION SELECT code FROM a_cnt
		)
		SELECT ac.code, COALESCE(wr.name, ac.code),
		       COALESCE(r_cnt.cnt, 0), COALESCE(a_cnt.cnt, 0),
		       ROUND(COALESCE(a_cnt.ha, 0)::numeric, 2)::double precision
		FROM all_codes ac
		LEFT JOIN wilayah.regions wr ON wr.code = ac.code
		LEFT JOIN r_cnt ON r_cnt.code = ac.code
		LEFT JOIN a_cnt ON a_cnt.code = ac.code
		ORDER BY (COALESCE(r_cnt.cnt, 0) + COALESCE(a_cnt.cnt, 0)) DESC
		LIMIT 10
	`, groupCol, rWhere, groupCol, groupCol, aWhere, groupCol), rArgs...); err == nil {
		for rows.Next() {
			var it topRegionItem
			if rows.Scan(&it.Code, &it.Name, &it.Reports, &it.Areas, &it.TotalAreaHa) == nil {
				topRegions = append(topRegions, it)
			}
		}
		rows.Close()
	}

	// Category breakdown
	catStats := make([]categoryStat, 0)
	if rows, err := h.pool.Query(ctx, fmt.Sprintf(`
		SELECT c.id::text, c.domain, c.name, c.color_hex,
		       CASE
		           WHEN c.domain = 'report' THEN (SELECT count(*) FROM app.reports rp WHERE rp.category_id = c.id AND %s)
		           ELSE (SELECT count(*) FROM app.mapped_areas ma WHERE ma.category_id = c.id AND %s)
		       END AS cnt
		FROM app.categories c
		WHERE c.is_active = true
		ORDER BY c.domain ASC, cnt DESC, c.sort_order ASC
	`, rWhere, aWhere), rArgs...); err == nil {
		for rows.Next() {
			var cs categoryStat
			if rows.Scan(&cs.ID, &cs.Domain, &cs.Name, &cs.ColorHex, &cs.Count) == nil {
				catStats = append(catStats, cs)
			}
		}
		rows.Close()
	}

	httpx.JSON(w, http.StatusOK, map[string]any{
		"kpi": map[string]any{
			"total_reports":   totalReports,
			"pending_reports": pendingReports,
			"total_areas":     totalAreas,
			"pending_areas":   pendingAreas,
			"total_area_ha":   totalAreaHa,
		},
		"reports_by_status":  reportsByStatus,
		"reports_by_urgency": reportsByUrgency,
		"areas_by_status":    areasByStatus,
		"trend_30d":          trend,
		"top_regions":        topRegions,
		"categories":         catStats,
		"data_freshness":     h.BuildDataFreshness(ctx, time.Now().UTC()),
	})
}

const staleThreshold = 45 * 24 * time.Hour

type WilayahFreshness struct {
	Version     string `json:"version"`
	ReleaseDate string `json:"release_date"`
	Source      string `json:"source"`
}

type LayerFreshness struct {
	Mode      string `json:"mode"` // "self_hosted" | "online_live" | "admin_only" | "disabled"
	Label     string `json:"label"`
	Date      string `json:"date"`
	UpdatedAt string `json:"updated_at"`
	Stale     bool   `json:"stale"`
	Note      string `json:"note"`
}

type SatelliteFreshness struct {
	Enabled  bool   `json:"enabled"`
	Provider string `json:"provider"`
	Note     string `json:"note"`
}

type OvertureFreshness struct {
	Enabled     bool   `json:"enabled"`
	ReleaseTag  string `json:"release_tag"`
	ReleaseDate string `json:"release_date"`
	RowCount    int64  `json:"row_count"`
	Stale       bool   `json:"stale"`
	Note        string `json:"note"`
}

type DataFreshness struct {
	Wilayah   WilayahFreshness   `json:"wilayah"`
	Basemap   LayerFreshness     `json:"basemap"`
	Geocoder  LayerFreshness     `json:"geocoder"`
	Overture  OvertureFreshness  `json:"overture"`
	Satellite SatelliteFreshness `json:"satellite"`
}

func (h *Handler) BuildDataFreshness(ctx context.Context, now time.Time) DataFreshness {
	out := DataFreshness{
		Wilayah: WilayahFreshness{
			Source: "BIG / Kemendagri",
		},
	}

	if h.pool != nil {
		var ver, relDate, src string
		if err := h.pool.QueryRow(ctx, `
			SELECT version, release_date::text, source
			FROM wilayah.dataset_metadata
			ORDER BY release_date DESC
			LIMIT 1
		`).Scan(&ver, &relDate, &src); err == nil {
			out.Wilayah = WilayahFreshness{
				Version:     ver,
				ReleaseDate: relDate,
				Source:      src,
			}
		}
	}

	// Basemap freshness
	pmPath := filepath.Join(h.cfg.DataDir, "basemap", "indonesia.pmtiles")
	if info, err := os.Stat(pmPath); err == nil && !info.IsDir() {
		dateStr, updatedAt := readVersionDates(
			filepath.Join(h.cfg.DataDir, "basemap", "version.json"),
			"build_date",
			info.ModTime().UTC(),
		)
		out.Basemap = LayerFreshness{
			Mode:      "self_hosted",
			Label:     "Protomaps PMTiles (Lokal)",
			Date:      dateStr,
			UpdatedAt: updatedAt,
			Stale:     isOlderThan(dateStr, now, staleThreshold),
			Note:      "Perbarui berkala lewat make update-geodata / cron",
		}
	} else if h.cfg.BasemapOnlineFallback {
		out.Basemap = LayerFreshness{
			Mode:  "online_live",
			Label: "OpenFreeMap (OSM Live)",
			Note:  "Otomatis diperbarui mingguan dari OpenStreetMap",
		}
	} else {
		out.Basemap = LayerFreshness{
			Mode:  "admin_only",
			Label: "Batas Wilayah Lokal (PostGIS)",
			Note:  "Jalankan make bootstrap-pmtiles untuk peta vektor jalan lengkap",
		}
	}

	// Geocoder (Photon / Nominatim) freshness
	photonIndex := filepath.Join(h.cfg.DataDir, "photon", "photon_data", "node_1")
	if info, err := os.Stat(photonIndex); err == nil && info.IsDir() {
		dateStr, updatedAt := readVersionDates(
			filepath.Join(h.cfg.DataDir, "photon", "version.json"),
			"dump_date",
			info.ModTime().UTC(),
		)
		note := "Index lokal Indonesia (make update-geodata untuk refresh mingguan)"
		if h.cfg.SearchOnlineFallback {
			note = "Index lokal Indonesia + fallback real-time OSM aktif"
		}
		out.Geocoder = LayerFreshness{
			Mode:      "self_hosted",
			Label:     "Photon Indonesia (Lokal)",
			Date:      dateStr,
			UpdatedAt: updatedAt,
			Stale:     isOlderThan(dateStr, now, staleThreshold),
			Note:      note,
		}
	} else if h.cfg.SearchOnlineFallback {
		out.Geocoder = LayerFreshness{
			Mode:  "online_live",
			Label: "Photon & Nominatim OSM (Live)",
			Note:  "Sinkronisasi real-time / mingguan OpenStreetMap Indonesia",
		}
	} else {
		out.Geocoder = LayerFreshness{
			Mode:  "disabled",
			Label: "Hanya Wilayah Kemendagri",
			Note:  "Jalankan make bootstrap-photon & make infra-photon untuk cari jalan/POI",
		}
	}

	// Satellite imagery
	satEnabled := strings.TrimSpace(h.cfg.SatelliteTileURL) != "" || h.cfg.BasemapOnlineFallback
	if satEnabled {
		provider := strings.TrimSpace(h.cfg.SatelliteAttribution)
		if provider == "" {
			provider = "Esri World Imagery (0,5m)"
		}
		out.Satellite = SatelliteFreshness{
			Enabled:  true,
			Provider: provider,
			Note:     "Citra resolusi tinggi (update berkala 6–18 bulan per wilayah)",
		}
	} else {
		out.Satellite = SatelliteFreshness{
			Enabled:  false,
			Provider: "Nonaktif",
			Note:     "Set SATELLITE_TILE_URL di deploy/.env untuk mengaktifkan",
		}
	}

	// Overture Maps Places POI dataset (geodata.dataset_metadata)
	out.Overture = OvertureFreshness{
		Enabled: false,
		Note:    "Jalankan make bootstrap-overture untuk 1+ juta POI Indonesia gratis",
	}
	if h.pool != nil {
		var tag, relDate string
		var rowCount int64
		if err := h.pool.QueryRow(ctx, `
			SELECT release_tag, release_date::text, row_count
			FROM geodata.dataset_metadata
			WHERE dataset = 'overture_places'
			LIMIT 1
		`).Scan(&tag, &relDate, &rowCount); err == nil && rowCount > 0 {
			out.Overture = OvertureFreshness{
				Enabled:     true,
				ReleaseTag:  tag,
				ReleaseDate: relDate,
				RowCount:    rowCount,
				Stale:       isOlderThan(relDate, now, staleThreshold),
				Note:        "Overture Maps Places v2.1.0 (Meta, Microsoft, Amazon, TomTom, Foursquare)",
			}
		}
	}

	return out
}

func readVersionDates(versionPath, dateField string, fallbackMod time.Time) (string, string) {
	dateStr := fallbackMod.Format("2006-01-02")
	updatedAt := fallbackMod.Format(time.RFC3339)

	raw, err := os.ReadFile(versionPath)
	if err != nil {
		return dateStr, updatedAt
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return dateStr, updatedAt
	}
	if v, ok := m[dateField].(string); ok && strings.TrimSpace(v) != "" {
		dateStr = strings.TrimSpace(v)
	}
	if v, ok := m["updated_at"].(string); ok && strings.TrimSpace(v) != "" {
		updatedAt = strings.TrimSpace(v)
	}
	return dateStr, updatedAt
}

func isOlderThan(dateStr string, now time.Time, maxAge time.Duration) bool {
	t, err := time.Parse("2006-01-02", dateStr)
	if err != nil {
		return false
	}
	return now.Sub(t) > maxAge
}
