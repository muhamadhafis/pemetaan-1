package export

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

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

func (h *Handler) Reports(w http.ResponseWriter, r *http.Request) {
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format != "geojson" {
		format = "csv"
	}
	p, _ := auth.FromContext(r.Context())

	where := []string{"1=1"}
	args := []any{}
	argIdx := 1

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
	if rawCat := strings.TrimSpace(r.URL.Query().Get("category_id")); rawCat != "" {
		if catID, err := httpx.ParseUUID(rawCat); err == nil {
			where = append(where, fmt.Sprintf("rp.category_id = $%d", argIdx))
			args = append(args, catID)
			argIdx++
		}
	}

	query := fmt.Sprintf(`
		SELECT rp.report_code, rp.title, rp.description, c.name, rp.urgency, rp.status,
		       ST_X(rp.geom), ST_Y(rp.geom), COALESCE(rp.accuracy_m, 0),
		       rp.province_code, COALESCE(rp.regency_code, ''), COALESCE(rp.district_code, ''), COALESCE(rp.village_code, ''),
		       COALESCE(wr.full_name, rp.province_code), rp.address_text,
		       u.full_name, rp.verifier_note, rp.created_at
		FROM app.reports rp
		JOIN app.categories c ON c.id = rp.category_id
		JOIN app.users u ON u.id = rp.reporter_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(rp.village_code, rp.district_code, rp.regency_code, rp.province_code)
		WHERE %s
		ORDER BY rp.created_at DESC
		LIMIT 10000
	`, strings.Join(where, " AND "))

	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengekspor laporan")
		return
	}
	defer rows.Close()

	stamp := time.Now().Format("20060102_1504")
	if format == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="laporan_%s.csv"`, stamp))
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{
			"kode_laporan", "judul", "deskripsi", "kategori", "urgensi", "status",
			"longitude", "latitude", "akurasi_m",
			"kode_provinsi", "kode_kabupaten", "kode_kecamatan", "kode_desa",
			"wilayah", "alamat", "pelapor", "catatan_verifikator", "dibuat_pada",
		})
		for rows.Next() {
			var code, title, desc, cat, urg, status, prov, reg, dist, vill, regionName, addr, reporter, note string
			var lng, lat, acc float64
			var createdAt time.Time
			if rows.Scan(&code, &title, &desc, &cat, &urg, &status, &lng, &lat, &acc, &prov, &reg, &dist, &vill, &regionName, &addr, &reporter, &note, &createdAt) != nil {
				continue
			}
			_ = cw.Write([]string{
				safeCSV(code), safeCSV(title), safeCSV(desc), safeCSV(cat), urg, status,
				strconv.FormatFloat(lng, 'f', 6, 64), strconv.FormatFloat(lat, 'f', 6, 64), strconv.FormatFloat(acc, 'f', 2, 64),
				prov, reg, dist, vill, safeCSV(regionName), safeCSV(addr), safeCSV(reporter), safeCSV(note), createdAt.Format(time.RFC3339),
			})
		}
		cw.Flush()
		return
	}

	features := make([]map[string]any, 0)
	for rows.Next() {
		var code, title, desc, cat, urg, status, prov, reg, dist, vill, regionName, addr, reporter, note string
		var lng, lat, acc float64
		var createdAt time.Time
		if rows.Scan(&code, &title, &desc, &cat, &urg, &status, &lng, &lat, &acc, &prov, &reg, &dist, &vill, &regionName, &addr, &reporter, &note, &createdAt) != nil {
			continue
		}
		features = append(features, map[string]any{
			"type": "Feature",
			"geometry": map[string]any{
				"type":        "Point",
				"coordinates": []float64{lng, lat},
			},
			"properties": map[string]any{
				"report_code":   code,
				"title":         title,
				"description":   desc,
				"category":      cat,
				"urgency":       urg,
				"status":        status,
				"accuracy_m":    acc,
				"province_code": prov,
				"regency_code":  reg,
				"district_code": dist,
				"village_code":  vill,
				"region_name":   regionName,
				"address":       addr,
				"reporter":      reporter,
				"verifier_note": note,
				"created_at":    createdAt.Format(time.RFC3339),
			},
		})
	}
	w.Header().Set("Content-Type", "application/geo+json; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="laporan_%s.geojson"`, stamp))
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type":     "FeatureCollection",
		"features": features,
	})
}

func (h *Handler) Areas(w http.ResponseWriter, r *http.Request) {
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format != "geojson" {
		format = "csv"
	}
	p, _ := auth.FromContext(r.Context())

	where := []string{"1=1"}
	args := []any{}
	argIdx := 1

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
		SELECT ma.area_code, ma.name, ma.owner_name, ma.description, c.name, ma.status,
		       ma.area_m2, ma.perimeter_m, ma.capture_method,
		       ST_X(ma.centroid), ST_Y(ma.centroid), ST_AsGeoJSON(ma.geom, 7),
		       ma.province_code, COALESCE(ma.regency_code, ''), COALESCE(ma.district_code, ''), COALESCE(ma.village_code, ''),
		       COALESCE(wr.full_name, ma.province_code), ma.address_text,
		       u.full_name, ma.verifier_note, ma.created_at
		FROM app.mapped_areas ma
		JOIN app.categories c ON c.id = ma.category_id
		JOIN app.users u ON u.id = ma.mapper_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(ma.village_code, ma.district_code, ma.regency_code, ma.province_code)
		WHERE %s
		ORDER BY ma.created_at DESC
		LIMIT 5000
	`, strings.Join(where, " AND "))

	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengekspor pemetaan wilayah")
		return
	}
	defer rows.Close()

	stamp := time.Now().Format("20060102_1504")
	if format == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="pemetaan_tanah_%s.csv"`, stamp))
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{
			"kode_bidang", "nama", "pemilik", "deskripsi", "kategori", "status",
			"luas_m2", "luas_ha", "keliling_m", "metode_ukur",
			"centroid_lng", "centroid_lat",
			"kode_provinsi", "kode_kabupaten", "kode_kecamatan", "kode_desa",
			"wilayah", "alamat", "petugas", "catatan_verifikator", "dibuat_pada",
		})
		for rows.Next() {
			var code, name, owner, desc, cat, status, method, geomStr, prov, reg, dist, vill, regionName, addr, mapper, note string
			var areaM2, perimM, clng, clat float64
			var createdAt time.Time
			if rows.Scan(&code, &name, &owner, &desc, &cat, &status, &areaM2, &perimM, &method, &clng, &clat, &geomStr, &prov, &reg, &dist, &vill, &regionName, &addr, &mapper, &note, &createdAt) != nil {
				continue
			}
			_ = cw.Write([]string{
				safeCSV(code), safeCSV(name), safeCSV(owner), safeCSV(desc), safeCSV(cat), status,
				strconv.FormatFloat(areaM2, 'f', 2, 64), strconv.FormatFloat(areaM2/10000.0, 'f', 4, 64),
				strconv.FormatFloat(perimM, 'f', 2, 64), method,
				strconv.FormatFloat(clng, 'f', 6, 64), strconv.FormatFloat(clat, 'f', 6, 64),
				prov, reg, dist, vill, safeCSV(regionName), safeCSV(addr), safeCSV(mapper), safeCSV(note), createdAt.Format(time.RFC3339),
			})
		}
		cw.Flush()
		return
	}

	features := make([]map[string]any, 0)
	for rows.Next() {
		var code, name, owner, desc, cat, status, method, geomStr, prov, reg, dist, vill, regionName, addr, mapper, note string
		var areaM2, perimM, clng, clat float64
		var createdAt time.Time
		if rows.Scan(&code, &name, &owner, &desc, &cat, &status, &areaM2, &perimM, &method, &clng, &clat, &geomStr, &prov, &reg, &dist, &vill, &regionName, &addr, &mapper, &note, &createdAt) != nil {
			continue
		}
		features = append(features, map[string]any{
			"type":     "Feature",
			"geometry": json.RawMessage(geomStr),
			"properties": map[string]any{
				"area_code":      code,
				"name":           name,
				"owner_name":     owner,
				"description":    desc,
				"category":       cat,
				"status":         status,
				"area_m2":        areaM2,
				"area_ha":        areaM2 / 10000.0,
				"perimeter_m":    perimM,
				"capture_method": method,
				"province_code":  prov,
				"regency_code":   reg,
				"district_code":  dist,
				"village_code":   vill,
				"region_name":    regionName,
				"address":        addr,
				"mapper":         mapper,
				"verifier_note":  note,
				"created_at":     createdAt.Format(time.RFC3339),
			},
		})
	}
	w.Header().Set("Content-Type", "application/geo+json; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="pemetaan_tanah_%s.geojson"`, stamp))
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type":     "FeatureCollection",
		"features": features,
	})
}

// Prevent spreadsheet CSV formula injection when opened in Excel/LibreOffice.
func safeCSV(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	}
	return s
}
