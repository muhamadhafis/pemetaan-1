package tiles

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/httpx"
)

type Handler struct {
	pool *pgxpool.Pool
}

func NewHandler(pool *pgxpool.Pool) *Handler {
	return &Handler{pool: pool}
}

func parseZXY(r *http.Request) (int, int, int, bool) {
	z, err1 := strconv.Atoi(chi.URLParam(r, "z"))
	x, err2 := strconv.Atoi(chi.URLParam(r, "x"))
	rawY := strings.TrimSuffix(chi.URLParam(r, "y"), ".mvt")
	y, err3 := strconv.Atoi(rawY)
	if err1 != nil || err2 != nil || err3 != nil || z < 0 || z > 22 {
		return 0, 0, 0, false
	}
	maxCoord := 1 << z
	if x < 0 || x >= maxCoord || y < 0 || y >= maxCoord {
		return 0, 0, 0, false
	}
	return z, x, y, true
}

func writeMVT(w http.ResponseWriter, r *http.Request, mvt []byte, maxAge int) {
	if len(mvt) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	sum := sha1.Sum(mvt)
	etag := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.mapbox-vector-tile")
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", fmt.Sprintf("private, max-age=%d", maxAge))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(mvt)
}

// RegionsTile returns administrative boundaries joined with live report/area counts for choropleth rendering.
func (h *Handler) RegionsTile(w http.ResponseWriter, r *http.Request) {
	z, x, y, ok := parseZXY(r)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "koordinat tile z/x/y tidak valid")
		return
	}
	p, _ := auth.FromContext(r.Context())

	level := 4
	switch {
	case z <= 6:
		level = 1
	case z <= 9:
		level = 2
	case z <= 12:
		level = 3
	}
	if rawLevel := strings.TrimSpace(r.URL.Query().Get("level")); rawLevel != "" {
		if n, err := strconv.Atoi(rawLevel); err == nil && n >= 1 && n <= 4 {
			level = n
		}
	}

	groupCol := map[int]string{
		1: "province_code",
		2: "regency_code",
		3: "district_code",
		4: "village_code",
	}[level]

	metric := strings.TrimSpace(r.URL.Query().Get("metric"))
	if metric != "areas" {
		metric = "reports"
	}

	args := []any{z, x, y, level}
	argIdx := 5

	// Filter wilayah untuk pelapor agar choropleth hanya menampilkan & menghitung wilayah tugasnya pada semua level zoom
	regionScopeSQL := ""
	if !p.IsVerifikator() && p.AssignedRegionCode != nil && p.AssignedRegionLevel != nil {
		switch *p.AssignedRegionLevel {
		case 1:
			regionScopeSQL = fmt.Sprintf(" AND r.province_code = $%d", argIdx)
		case 2:
			regionScopeSQL = fmt.Sprintf(" AND ((r.level = 1 AND r.code = left($%d, 2)) OR r.regency_code = $%d)", argIdx, argIdx)
		case 3:
			regionScopeSQL = fmt.Sprintf(" AND ((r.level = 1 AND r.code = left($%d, 2)) OR (r.level = 2 AND r.code = left($%d, 5)) OR r.district_code = $%d)", argIdx, argIdx, argIdx)
		case 4:
			regionScopeSQL = fmt.Sprintf(" AND ((r.level = 1 AND r.code = left($%d, 2)) OR (r.level = 2 AND r.code = left($%d, 5)) OR (r.level = 3 AND r.code = left($%d, 8)) OR r.code = $%d)", argIdx, argIdx, argIdx, argIdx)
		}
		args = append(args, *p.AssignedRegionCode)
		argIdx++
	}

	dataWhere := []string{fmt.Sprintf("d.%s IN (SELECT code FROM tile_regions)", groupCol)}
	if cond, sArgs, next := p.ScopeSQL("d", argIdx); cond != "" {
		dataWhere = append(dataWhere, cond)
		args = append(args, sArgs...)
		argIdx = next
	}
	if status := strings.TrimSpace(r.URL.Query().Get("status")); status != "" {
		dataWhere = append(dataWhere, fmt.Sprintf("d.status = $%d", argIdx))
		args = append(args, status)
		argIdx++
	}
	if rawCat := strings.TrimSpace(r.URL.Query().Get("category_id")); rawCat != "" {
		if catID, err := httpx.ParseUUID(rawCat); err == nil {
			dataWhere = append(dataWhere, fmt.Sprintf("d.category_id = $%d", argIdx))
			args = append(args, catID)
			argIdx++
		}
	}

	dataTable := "app.reports"
	extraMetricSQL := "0::double precision AS total_area_ha"
	if metric == "areas" {
		dataTable = "app.mapped_areas"
		extraMetricSQL = "ROUND((COALESCE(SUM(d.area_m2), 0) / 10000.0)::numeric, 2)::double precision AS total_area_ha"
	}

	query := fmt.Sprintf(`
		WITH env AS (
			SELECT ST_TileEnvelope($1, $2, $3) AS e3857,
			       ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS e4326
		),
		tile_regions AS (
			SELECT r.code, r.name, r.full_name, r.level, r.admin_type, g.geom
			FROM wilayah.region_geometries_simplified g
			JOIN wilayah.regions r ON r.code = g.region_code
			CROSS JOIN env
			WHERE g.level = $4
			  AND g.geom && env.e4326
			  %s
		),
		counts AS (
			SELECT d.%s AS region_code,
			       COUNT(*)::int AS item_count,
			       %s
			FROM %s d
			WHERE %s
			GROUP BY d.%s
		),
		mvt_rows AS (
			SELECT tr.code,
			       tr.name,
			       tr.full_name,
			       tr.level,
			       tr.admin_type,
			       COALESCE(c.item_count, 0) AS item_count,
			       COALESCE(c.total_area_ha, 0) AS total_area_ha,
			       ST_AsMVTGeom(ST_Transform(tr.geom, 3857), env.e3857, 4096, 64, true) AS geom
			FROM tile_regions tr
			CROSS JOIN env
			LEFT JOIN counts c ON c.region_code = tr.code
		)
		SELECT COALESCE(ST_AsMVT(mvt_rows, 'regions', 4096, 'geom'), ''::bytea)
		FROM mvt_rows
		WHERE geom IS NOT NULL
	`, regionScopeSQL, groupCol, extraMetricSQL, dataTable, strings.Join(dataWhere, " AND "), groupCol)

	var mvt []byte
	if err := h.pool.QueryRow(r.Context(), query, args...).Scan(&mvt); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat vector tile wilayah")
		return
	}
	writeMVT(w, r, mvt, 30)
}

func (h *Handler) ReportsTile(w http.ResponseWriter, r *http.Request) {
	z, x, y, ok := parseZXY(r)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "koordinat tile tidak valid")
		return
	}
	p, _ := auth.FromContext(r.Context())

	where := []string{"rp.geom && env.e4326"}
	args := []any{z, x, y}
	argIdx := 4

	if cond, sArgs, next := p.ScopeSQL("rp", argIdx); cond != "" {
		where = append(where, cond)
		args = append(args, sArgs...)
		argIdx = next
	}
	if status := strings.TrimSpace(r.URL.Query().Get("status")); status != "" {
		where = append(where, fmt.Sprintf("rp.status = $%d", argIdx))
		args = append(args, status)
		argIdx++
	}
	if urgency := strings.TrimSpace(r.URL.Query().Get("urgency")); urgency != "" {
		where = append(where, fmt.Sprintf("rp.urgency = $%d", argIdx))
		args = append(args, urgency)
		argIdx++
	}
	if rawCat := strings.TrimSpace(r.URL.Query().Get("category_id")); rawCat != "" {
		if catID, err := httpx.ParseUUID(rawCat); err == nil {
			where = append(where, fmt.Sprintf("rp.category_id = $%d", argIdx))
			args = append(args, catID)
			argIdx++
		}
	}

	query := fmt.Sprintf(`
		WITH env AS (
			SELECT ST_TileEnvelope($1, $2, $3) AS e3857,
			       ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS e4326
		),
		mvt_rows AS (
			SELECT rp.id::text AS id,
			       rp.report_code,
			       rp.title,
			       rp.status,
			       rp.urgency,
			       c.name AS category_name,
			       c.color_hex,
			       ST_AsMVTGeom(ST_Transform(rp.geom, 3857), env.e3857, 4096, 64, true) AS geom
			FROM app.reports rp
			JOIN app.categories c ON c.id = rp.category_id
			CROSS JOIN env
			WHERE %s
		)
		SELECT COALESCE(ST_AsMVT(mvt_rows, 'reports', 4096, 'geom'), ''::bytea)
		FROM mvt_rows
		WHERE geom IS NOT NULL
	`, strings.Join(where, " AND "))

	var mvt []byte
	if err := h.pool.QueryRow(r.Context(), query, args...).Scan(&mvt); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat vector tile laporan")
		return
	}
	writeMVT(w, r, mvt, 10)
}

func (h *Handler) AreasTile(w http.ResponseWriter, r *http.Request) {
	z, x, y, ok := parseZXY(r)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "koordinat tile tidak valid")
		return
	}
	p, _ := auth.FromContext(r.Context())

	where := []string{"ma.geom && env.e4326"}
	args := []any{z, x, y}
	argIdx := 4

	if cond, sArgs, next := p.ScopeSQL("ma", argIdx); cond != "" {
		where = append(where, cond)
		args = append(args, sArgs...)
		argIdx = next
	}
	if status := strings.TrimSpace(r.URL.Query().Get("status")); status != "" {
		where = append(where, fmt.Sprintf("ma.status = $%d", argIdx))
		args = append(args, status)
		argIdx++
	}
	if rawCat := strings.TrimSpace(r.URL.Query().Get("category_id")); rawCat != "" {
		if catID, err := httpx.ParseUUID(rawCat); err == nil {
			where = append(where, fmt.Sprintf("ma.category_id = $%d", argIdx))
			args = append(args, catID)
			argIdx++
		}
	}

	query := fmt.Sprintf(`
		WITH env AS (
			SELECT ST_TileEnvelope($1, $2, $3) AS e3857,
			       ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS e4326
		),
		mvt_rows AS (
			SELECT ma.id::text AS id,
			       ma.area_code,
			       ma.name,
			       ma.status,
			       ROUND(ma.area_m2::numeric, 2)::double precision AS area_m2,
			       ma.capture_method,
			       c.name AS category_name,
			       c.color_hex,
			       ST_AsMVTGeom(ST_Transform(ma.geom, 3857), env.e3857, 4096, 64, true) AS geom
			FROM app.mapped_areas ma
			JOIN app.categories c ON c.id = ma.category_id
			CROSS JOIN env
			WHERE %s
		)
		SELECT COALESCE(ST_AsMVT(mvt_rows, 'areas', 4096, 'geom'), ''::bytea)
		FROM mvt_rows
		WHERE geom IS NOT NULL
	`, strings.Join(where, " AND "))

	var mvt []byte
	if err := h.pool.QueryRow(r.Context(), query, args...).Scan(&mvt); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat vector tile pemetaan")
		return
	}
	writeMVT(w, r, mvt, 10)
}

// POIsTile serves dense Overture Maps Places POIs as zoom-tiered MVT vector tiles (z >= 14).
func (h *Handler) POIsTile(w http.ResponseWriter, r *http.Request) {
	z, x, y, ok := parseZXY(r)
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "koordinat tile POI tidak valid")
		return
	}
	if z < 14 {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	maxRank := 3
	maxRows := 450
	switch z {
	case 14:
		maxRank = 1
		maxRows = 120
	case 15:
		maxRank = 2
		maxRows = 220
	}

	const query = `
		WITH env AS (
			SELECT ST_TileEnvelope($1, $2, $3) AS e3857,
			       ST_Transform(ST_TileEnvelope($1, $2, $3), 4326) AS e4326
		),
		picked AS (
			SELECT p.id,
			       p.name,
			       p.category,
			       p.category_group,
			       p.category_label,
			       p.address,
			       p.locality,
			       ROUND(p.confidence::numeric, 2)::double precision AS confidence,
			       (p.priority_rank * 100 - ROUND(p.confidence * 100))::int AS sort_key,
			       p.geom
			FROM geodata.overture_places p
			CROSS JOIN env
			WHERE p.geom && env.e4326
			  AND p.priority_rank <= $4
			ORDER BY p.priority_rank ASC, p.confidence DESC
			LIMIT $5
		),
		mvt_rows AS (
			SELECT id, name, category, category_group, category_label, address, locality, confidence, sort_key,
			       ST_AsMVTGeom(ST_Transform(geom, 3857), env.e3857, 4096, 64, true) AS geom
			FROM picked
			CROSS JOIN env
		)
		SELECT COALESCE(ST_AsMVT(mvt_rows, 'pois', 4096, 'geom'), ''::bytea)
		FROM mvt_rows
		WHERE geom IS NOT NULL
	`

	var mvt []byte
	if err := h.pool.QueryRow(r.Context(), query, z, x, y, maxRank, maxRows).Scan(&mvt); err != nil {
		// Graceful empty tile jika migrasi/import Overture belum dijalankan
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeMVT(w, r, mvt, 3600)
}
