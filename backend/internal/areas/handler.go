package areas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

var validCaptureMethods = map[string]bool{
	"gps_walk": true, "gps_patok": true, "manual_draw": true, "hybrid": true, "import_file": true,
}

var validAreaStatuses = map[string]bool{
	"draft": true, "diajukan": true, "terverifikasi": true, "revisi": true,
}

type Handler struct {
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
}

func NewHandler(pool *pgxpool.Pool, queries *sqlcdb.Queries) *Handler {
	return &Handler{pool: pool, queries: queries}
}

type OverlapWarning struct {
	ID        uuid.UUID `json:"id"`
	AreaCode  string    `json:"area_code"`
	Name      string    `json:"name"`
	Status    string    `json:"status"`
	OverlapM2 float64   `json:"overlap_m2"`
}

type GeometryValidationResult struct {
	Valid             bool                          `json:"valid"`
	Reason            string                        `json:"reason,omitempty"`
	AreaM2            float64                       `json:"area_m2"`
	AreaHa            float64                       `json:"area_ha"`
	PerimeterM        float64                       `json:"perimeter_m"`
	CentroidLng       float64                       `json:"centroid_lng"`
	CentroidLat       float64                       `json:"centroid_lat"`
	NormalizedGeoJSON json.RawMessage               `json:"normalized_geojson,omitempty"`
	Region            *sqlcdb.WilayahReverseGeocodeRow `json:"region,omitempty"`
	InScope           bool                          `json:"in_scope"`
	Overlaps          []OverlapWarning              `json:"overlaps"`
}

type MappedAreaDTO struct {
	ID            uuid.UUID       `json:"id"`
	AreaCode      string          `json:"area_code"`
	MapperID      uuid.UUID       `json:"mapper_id"`
	MapperName    string          `json:"mapper_name"`
	CategoryID    uuid.UUID       `json:"category_id"`
	CategoryName  string          `json:"category_name"`
	CategoryColor string          `json:"category_color"`
	Name          string          `json:"name"`
	OwnerName     string          `json:"owner_name"`
	Description   string          `json:"description"`
	Status        string          `json:"status"`
	Geometry      json.RawMessage `json:"geometry,omitempty"`
	CentroidLng   float64         `json:"centroid_lng"`
	CentroidLat   float64         `json:"centroid_lat"`
	AreaM2        float64         `json:"area_m2"`
	AreaHa        float64         `json:"area_ha"`
	PerimeterM    float64         `json:"perimeter_m"`
	CaptureMethod string          `json:"capture_method"`
	GPSMeta       json.RawMessage `json:"gps_meta"`
	ProvinceCode  string          `json:"province_code"`
	RegencyCode   *string         `json:"regency_code"`
	DistrictCode  *string         `json:"district_code"`
	VillageCode   *string         `json:"village_code"`
	RegionName    string          `json:"region_name"`
	AddressText   string          `json:"address_text"`
	VerifierID    *uuid.UUID      `json:"verifier_id"`
	VerifierName  *string         `json:"verifier_name"`
	VerifierNote  string          `json:"verifier_note"`
	VerifiedAt    *time.Time      `json:"verified_at"`
	MediaCount    int32           `json:"media_count"`
	ReportCount   int32           `json:"report_count"`
	CreatedAt     time.Time       `json:"created_at"`
	UpdatedAt     time.Time       `json:"updated_at"`
}

type validateRequest struct {
	Geometry  json.RawMessage `json:"geometry"`
	ExcludeID *uuid.UUID      `json:"exclude_id"`
}

func (h *Handler) ValidateGeometry(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	var req validateRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	res, err := h.validatePolygon(r.Context(), req.Geometry, req.ExcludeID, p)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	page := httpx.QueryInt(r, "page", 1, 1, 10000)
	pageSize := httpx.QueryInt(r, "page_size", 25, 1, 100)
	offset := (page - 1) * pageSize

	where := []string{"1=1"}
	args := []any{}
	argIdx := 1

	if cond, sArgs, next := p.ScopeSQL("ma", argIdx); cond != "" {
		where = append(where, cond)
		args = append(args, sArgs...)
		argIdx = next
	}
	if status := strings.TrimSpace(r.URL.Query().Get("status")); status != "" && validAreaStatuses[status] {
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
	if prov := strings.TrimSpace(r.URL.Query().Get("province_code")); prov != "" {
		where = append(where, fmt.Sprintf("ma.province_code = $%d", argIdx))
		args = append(args, prov)
		argIdx++
	}
	if reg := strings.TrimSpace(r.URL.Query().Get("regency_code")); reg != "" {
		where = append(where, fmt.Sprintf("ma.regency_code = $%d", argIdx))
		args = append(args, reg)
		argIdx++
	}
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		where = append(where, fmt.Sprintf("(ma.name ILIKE $%d OR ma.area_code ILIKE $%d OR ma.owner_name ILIKE $%d OR ma.address_text ILIKE $%d)", argIdx, argIdx, argIdx, argIdx))
		args = append(args, "%"+q+"%")
		argIdx++
	}

	whereClause := strings.Join(where, " AND ")

	var total int64
	if err := h.pool.QueryRow(r.Context(), "SELECT count(*) FROM app.mapped_areas ma WHERE "+whereClause, args...).Scan(&total); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menghitung total bidang tanah")
		return
	}

	query := fmt.Sprintf(`
		SELECT ma.id, ma.area_code, ma.mapper_id, u.full_name,
		       ma.category_id, c.name, c.color_hex,
		       ma.name, ma.owner_name, ma.description, ma.status,
		       ST_X(ma.centroid), ST_Y(ma.centroid), ma.area_m2, ma.perimeter_m,
		       ma.capture_method, ma.gps_meta,
		       ma.province_code, ma.regency_code, ma.district_code, ma.village_code,
		       COALESCE(wr.full_name, ma.province_code), ma.address_text,
		       ma.verifier_id, uv.full_name, ma.verifier_note, ma.verified_at,
		       (SELECT count(*)::int FROM app.media_files mf WHERE mf.entity_type = 'mapped_area' AND mf.entity_id = ma.id),
		       (SELECT count(*)::int FROM app.reports rp WHERE rp.mapped_area_id = ma.id),
		       ma.created_at, ma.updated_at
		FROM app.mapped_areas ma
		JOIN app.users u ON u.id = ma.mapper_id
		JOIN app.categories c ON c.id = ma.category_id
		LEFT JOIN app.users uv ON uv.id = ma.verifier_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(ma.village_code, ma.district_code, ma.regency_code, ma.province_code)
		WHERE %s
		ORDER BY ma.created_at DESC
		LIMIT $%d OFFSET $%d
	`, whereClause, argIdx, argIdx+1)

	args = append(args, pageSize, offset)
	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil daftar pemetaan")
		return
	}
	defer rows.Close()

	items := make([]MappedAreaDTO, 0)
	for rows.Next() {
		var d MappedAreaDTO
		if err := rows.Scan(
			&d.ID, &d.AreaCode, &d.MapperID, &d.MapperName,
			&d.CategoryID, &d.CategoryName, &d.CategoryColor,
			&d.Name, &d.OwnerName, &d.Description, &d.Status,
			&d.CentroidLng, &d.CentroidLat, &d.AreaM2, &d.PerimeterM,
			&d.CaptureMethod, &d.GPSMeta,
			&d.ProvinceCode, &d.RegencyCode, &d.DistrictCode, &d.VillageCode,
			&d.RegionName, &d.AddressText,
			&d.VerifierID, &d.VerifierName, &d.VerifierNote, &d.VerifiedAt,
			&d.MediaCount, &d.ReportCount, &d.CreatedAt, &d.UpdatedAt,
		); err != nil {
			httpx.Error(w, http.StatusInternalServerError, "gagal membaca data pemetaan")
			return
		}
		d.AreaHa = round4(d.AreaM2 / 10000.0)
		items = append(items, d)
	}

	httpx.JSON(w, http.StatusOK, map[string]any{
		"items":     items,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

type createAreaRequest struct {
	CategoryID    uuid.UUID       `json:"category_id"`
	Name          string          `json:"name"`
	OwnerName     string          `json:"owner_name"`
	Description   string          `json:"description"`
	Status        string          `json:"status"` // draft atau diajukan
	Geometry      json.RawMessage `json:"geometry"`
	CaptureMethod string          `json:"capture_method"`
	GPSMeta       json.RawMessage `json:"gps_meta"`
	AddressText   string          `json:"address_text"`
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())

	var req createAreaRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	req.Name = strings.TrimSpace(req.Name)
	req.OwnerName = strings.TrimSpace(req.OwnerName)
	req.Description = strings.TrimSpace(req.Description)
	req.AddressText = strings.TrimSpace(req.AddressText)
	if req.Status == "" {
		req.Status = "diajukan"
	}
	if req.Status != "draft" && req.Status != "diajukan" {
		httpx.Error(w, http.StatusBadRequest, "status awal harus 'draft' atau 'diajukan'")
		return
	}
	if len(req.Name) < 2 || len(req.Name) > 180 {
		httpx.Error(w, http.StatusBadRequest, "nama bidang/wilayah 2-180 karakter")
		return
	}
	if !validCaptureMethods[req.CaptureMethod] {
		httpx.Error(w, http.StatusBadRequest, "capture_method tidak valid")
		return
	}

	cat, err := h.queries.GetCategoryByID(r.Context(), req.CategoryID)
	if err != nil || cat.Domain != "mapped_area" || !cat.IsActive {
		httpx.Error(w, http.StatusBadRequest, "kategori pemetaan tidak valid atau nonaktif")
		return
	}

	val, err := h.validatePolygon(r.Context(), req.Geometry, nil, p)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if !val.Valid {
		httpx.Error(w, http.StatusBadRequest, "geometri tidak valid: "+val.Reason)
		return
	}
	if val.Region == nil {
		httpx.Error(w, http.StatusBadRequest, "poligon tidak berada di dalam batas wilayah Indonesia")
		return
	}
	if !val.InScope {
		httpx.Error(w, http.StatusForbidden, "bidang tanah berada di luar wilayah tugas Anda")
		return
	}

	gpsMeta := normalizeJSONObject(req.GPSMeta)

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memulai transaksi")
		return
	}
	defer tx.Rollback(r.Context())

	var seq int64
	if err := tx.QueryRow(r.Context(), "SELECT nextval('app.area_code_seq')").Scan(&seq); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat kode bidang")
		return
	}
	id := httpx.NewID()
	areaCode := fmt.Sprintf("MAP-%d-%06d", time.Now().Year(), seq)
	address := req.AddressText
	if address == "" {
		address = val.Region.FullName
	}

	_, err = tx.Exec(r.Context(), `
		INSERT INTO app.mapped_areas (
			id, area_code, mapper_id, category_id, name, owner_name, description, status,
			geom, area_m2, perimeter_m, capture_method, gps_meta,
			province_code, regency_code, district_code, village_code, address_text
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8,
			ST_Force2D(ST_SetSRID(ST_Multi(ST_GeomFromGeoJSON($9)), 4326)), $10, $11, $12, $13,
			$14, $15, $16, $17, $18
		)
	`, id, areaCode, p.UserID, req.CategoryID, req.Name, req.OwnerName, req.Description, req.Status,
		string(val.NormalizedGeoJSON), val.AreaM2, val.PerimeterM, req.CaptureMethod, gpsMeta,
		val.Region.ProvinceCode, val.Region.RegencyCode, val.Region.DistrictCode, val.Region.VillageCode, address,
	)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menyimpan bidang tanah")
		return
	}

	diff, _ := json.Marshal(map[string]any{
		"area_code":      areaCode,
		"area_m2":        val.AreaM2,
		"perimeter_m":    val.PerimeterM,
		"capture_method": req.CaptureMethod,
		"overlap_count":  len(val.Overlaps),
	})
	toStatus := req.Status
	if err := h.queries.WithTx(tx).InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "mapped_area",
		EntityID:   id,
		ActorID:    &p.UserID,
		Action:     "create",
		ToStatus:   &toStatus,
		Note:       "Pemetaan wilayah/tanah dibuat",
		DiffJson:   diff,
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menulis audit log")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal commit pemetaan")
		return
	}

	dto, err := h.fetchByID(r.Context(), id)
	if err != nil {
		httpx.JSON(w, http.StatusCreated, map[string]any{"id": id, "area_code": areaCode, "overlaps": val.Overlaps})
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{
		"area":     dto,
		"overlaps": val.Overlaps,
	})
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "mapped area id tidak valid")
		return
	}

	dto, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "bidang tanah tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil detail pemetaan")
		return
	}
	if !p.AllowsRegion(dto.ProvinceCode, dto.RegencyCode, dto.DistrictCode, dto.VillageCode) {
		httpx.Error(w, http.StatusForbidden, "bidang tanah berada di luar wilayah tugas Anda")
		return
	}

	overlaps, _ := h.findOverlaps(r.Context(), string(dto.Geometry), &id)
	media, _ := h.queries.ListMediaByEntity(r.Context(), sqlcdb.ListMediaByEntityParams{
		EntityType: "mapped_area",
		EntityID:   id,
	})
	audits, _ := h.queries.ListAuditLogsByEntity(r.Context(), sqlcdb.ListAuditLogsByEntityParams{
		EntityType: "mapped_area",
		EntityID:   id,
	})

	httpx.JSON(w, http.StatusOK, map[string]any{
		"area":       dto,
		"overlaps":   overlaps,
		"media":      media,
		"audit_logs": audits,
	})
}

type updateAreaRequest struct {
	CategoryID    *uuid.UUID      `json:"category_id"`
	Name          *string         `json:"name"`
	OwnerName     *string         `json:"owner_name"`
	Description   *string         `json:"description"`
	Status        *string         `json:"status"` // pelapor boleh draft -> diajukan / revisi -> diajukan
	Geometry      json.RawMessage `json:"geometry"`
	CaptureMethod *string         `json:"capture_method"`
	GPSMeta       json.RawMessage `json:"gps_meta"`
	AddressText   *string         `json:"address_text"`
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "mapped area id tidak valid")
		return
	}

	existing, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "bidang tanah tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil pemetaan")
		return
	}
	if !p.AllowsRegion(existing.ProvinceCode, existing.RegencyCode, existing.DistrictCode, existing.VillageCode) {
		httpx.Error(w, http.StatusForbidden, "bidang tanah di luar wilayah tugas Anda")
		return
	}
	if !p.IsVerifikator() {
		if existing.MapperID != p.UserID || (existing.Status != "draft" && existing.Status != "revisi") {
			httpx.Error(w, http.StatusForbidden, "pelapor hanya dapat mengedit pemetaan miliknya yang berstatus draft/revisi")
			return
		}
	}

	var req updateAreaRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	name := existing.Name
	if req.Name != nil {
		name = strings.TrimSpace(*req.Name)
		if len(name) < 2 || len(name) > 180 {
			httpx.Error(w, http.StatusBadRequest, "nama bidang 2-180 karakter")
			return
		}
	}
	ownerName := existing.OwnerName
	if req.OwnerName != nil {
		ownerName = strings.TrimSpace(*req.OwnerName)
	}
	desc := existing.Description
	if req.Description != nil {
		desc = strings.TrimSpace(*req.Description)
	}
	addr := existing.AddressText
	if req.AddressText != nil {
		addr = strings.TrimSpace(*req.AddressText)
	}
	catID := existing.CategoryID
	if req.CategoryID != nil {
		cat, err := h.queries.GetCategoryByID(r.Context(), *req.CategoryID)
		if err != nil || cat.Domain != "mapped_area" || !cat.IsActive {
			httpx.Error(w, http.StatusBadRequest, "kategori pemetaan tidak valid")
			return
		}
		catID = *req.CategoryID
	}
	captureMethod := existing.CaptureMethod
	if req.CaptureMethod != nil {
		if !validCaptureMethods[*req.CaptureMethod] {
			httpx.Error(w, http.StatusBadRequest, "capture_method tidak valid")
			return
		}
		captureMethod = *req.CaptureMethod
	}

	status := existing.Status
	if req.Status != nil {
		next := strings.TrimSpace(*req.Status)
		if !p.IsVerifikator() && next != "draft" && next != "diajukan" {
			httpx.Error(w, http.StatusForbidden, "pelapor hanya dapat mengatur status ke draft atau diajukan")
			return
		}
		if !validAreaStatuses[next] {
			httpx.Error(w, http.StatusBadRequest, "status tidak valid")
			return
		}
		status = next
	}

	geomJSON := string(existing.Geometry)
	areaM2, perimM := existing.AreaM2, existing.PerimeterM
	prov, reg, dist, vill := existing.ProvinceCode, existing.RegencyCode, existing.DistrictCode, existing.VillageCode
	var overlaps []OverlapWarning

	if len(req.Geometry) > 0 && string(req.Geometry) != "null" {
		val, err := h.validatePolygon(r.Context(), req.Geometry, &id, p)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		if !val.Valid || val.Region == nil {
			httpx.Error(w, http.StatusBadRequest, "geometri baru tidak valid: "+val.Reason)
			return
		}
		if !val.InScope {
			httpx.Error(w, http.StatusForbidden, "geometri baru berada di luar wilayah tugas Anda")
			return
		}
		geomJSON = string(val.NormalizedGeoJSON)
		areaM2, perimM = val.AreaM2, val.PerimeterM
		prov, reg, dist, vill = val.Region.ProvinceCode, val.Region.RegencyCode, val.Region.DistrictCode, val.Region.VillageCode
		overlaps = val.Overlaps
	}

	gpsMeta := existing.GPSMeta
	if len(req.GPSMeta) > 0 && string(req.GPSMeta) != "null" {
		gpsMeta = normalizeJSONObject(req.GPSMeta)
	}

	_, err = h.pool.Exec(r.Context(), `
		UPDATE app.mapped_areas
		SET category_id = $2, name = $3, owner_name = $4, description = $5, status = $6,
		    geom = ST_Force2D(ST_SetSRID(ST_Multi(ST_GeomFromGeoJSON($7)), 4326)),
		    area_m2 = $8, perimeter_m = $9, capture_method = $10, gps_meta = $11,
		    province_code = $12, regency_code = $13, district_code = $14, village_code = $15,
		    address_text = $16
		WHERE id = $1
	`, id, catID, name, ownerName, desc, status, geomJSON, areaM2, perimM, captureMethod, gpsMeta, prov, reg, dist, vill, addr)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui bidang tanah")
		return
	}

	fromStatus := existing.Status
	toStatus := status
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "mapped_area",
		EntityID:   id,
		ActorID:    &p.UserID,
		Action:     "update",
		FromStatus: &fromStatus,
		ToStatus:   &toStatus,
		Note:       "Pemetaan bidang diperbarui",
		DiffJson:   json.RawMessage(`{}`),
	})

	updated, _ := h.fetchByID(r.Context(), id)
	if overlaps == nil {
		overlaps, _ = h.findOverlaps(r.Context(), string(updated.Geometry), &id)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"area":     updated,
		"overlaps": overlaps,
	})
}

type verifyAreaRequest struct {
	Status string `json:"status"` // terverifikasi atau revisi
	Note   string `json:"note"`
}

func (h *Handler) Verify(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "mapped area id tidak valid")
		return
	}

	var req verifyAreaRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}
	req.Status = strings.TrimSpace(req.Status)
	req.Note = strings.TrimSpace(req.Note)
	if req.Status != "terverifikasi" && req.Status != "revisi" {
		httpx.Error(w, http.StatusBadRequest, "status verifikasi harus 'terverifikasi' atau 'revisi'")
		return
	}
	if req.Status == "revisi" && req.Note == "" {
		httpx.Error(w, http.StatusBadRequest, "catatan revisi wajib diisi")
		return
	}

	existing, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "bidang tanah tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil pemetaan")
		return
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memulai transaksi")
		return
	}
	defer tx.Rollback(r.Context())

	_, err = tx.Exec(r.Context(), `
		UPDATE app.mapped_areas
		SET status = $2, verifier_id = $3, verifier_note = $4, verified_at = now()
		WHERE id = $1
	`, id, req.Status, p.UserID, req.Note)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui status verifikasi")
		return
	}

	fromStatus := existing.Status
	toStatus := req.Status
	if err := h.queries.WithTx(tx).InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "mapped_area",
		EntityID:   id,
		ActorID:    &p.UserID,
		Action:     "verify",
		FromStatus: &fromStatus,
		ToStatus:   &toStatus,
		Note:       req.Note,
		DiffJson:   json.RawMessage(`{}`),
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menulis audit log")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal commit verifikasi")
		return
	}

	updated, _ := h.fetchByID(r.Context(), id)
	httpx.JSON(w, http.StatusOK, updated)
}

func (h *Handler) validatePolygon(ctx context.Context, raw json.RawMessage, excludeID *uuid.UUID, p auth.Principal) (GeometryValidationResult, error) {
	geomRaw, err := unwrapGeoJSONGeometry(raw)
	if err != nil {
		return GeometryValidationResult{}, err
	}

	var (
		isValid     bool
		reason      string
		geomType    string
		isEmpty     bool
		minX, minY  float64
		maxX, maxY  float64
		areaM2      float64
		perimM      float64
		centLng     float64
		centLat     float64
		normGeoJSON string
	)

	err = h.pool.QueryRow(ctx, `
		WITH raw AS (
			SELECT ST_Force2D(ST_SetSRID(ST_Multi(ST_GeomFromGeoJSON($1)), 4326)) AS g
		)
		SELECT
			ST_IsValid(g),
			COALESCE(ST_IsValidReason(g), ''),
			ST_GeometryType(g),
			ST_IsEmpty(g),
			COALESCE(ST_XMin(g), 0), COALESCE(ST_YMin(g), 0),
			COALESCE(ST_XMax(g), 0), COALESCE(ST_YMax(g), 0),
			CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_Area(g::geography) ELSE 0 END,
			CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_Perimeter(g::geography) ELSE 0 END,
			CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_X(ST_PointOnSurface(g)) ELSE 0 END,
			CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_Y(ST_PointOnSurface(g)) ELSE 0 END,
			CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_AsGeoJSON(g, 7) ELSE '' END
		FROM raw
	`, string(geomRaw)).Scan(
		&isValid, &reason, &geomType, &isEmpty,
		&minX, &minY, &maxX, &maxY,
		&areaM2, &perimM, &centLng, &centLat, &normGeoJSON,
	)
	if err != nil {
		return GeometryValidationResult{}, fmt.Errorf("GeoJSON geometri tidak dapat diparsing: %w", err)
	}

	res := GeometryValidationResult{
		Overlaps: []OverlapWarning{},
	}
	if isEmpty || geomType != "ST_MultiPolygon" {
		res.Valid = false
		res.Reason = "geometri harus berupa Polygon atau MultiPolygon tidak kosong"
		return res, nil
	}
	if !isValid {
		res.Valid = false
		res.Reason = reason
		return res, nil
	}
	if minX < 94.0 || maxX > 142.0 || minY < -12.0 || maxY > 7.0 {
		res.Valid = false
		res.Reason = "batas poligon berada di luar koordinat Indonesia"
		return res, nil
	}
	if areaM2 < 1.0 {
		res.Valid = false
		res.Reason = "luas poligon terlalu kecil (< 1 m²)"
		return res, nil
	}

	res.Valid = true
	res.AreaM2 = round2(areaM2)
	res.AreaHa = round4(areaM2 / 10000.0)
	res.PerimeterM = round2(perimM)
	res.CentroidLng = centLng
	res.CentroidLat = centLat
	res.NormalizedGeoJSON = json.RawMessage(normGeoJSON)

	rev, err := h.queries.ReverseGeocode(ctx, sqlcdb.ReverseGeocodeParams{
		Lng:            centLng,
		Lat:            centLat,
		FallbackMeters: 250,
	})
	if err == nil {
		res.Region = &rev
		res.InScope = p.AllowsRegion(rev.ProvinceCode, rev.RegencyCode, rev.DistrictCode, rev.VillageCode)
	}

	overlaps, err := h.findOverlaps(ctx, normGeoJSON, excludeID)
	if err == nil {
		res.Overlaps = overlaps
	}
	return res, nil
}

func (h *Handler) findOverlaps(ctx context.Context, normGeoJSON string, excludeID *uuid.UUID) ([]OverlapWarning, error) {
	rows, err := h.pool.Query(ctx, `
		WITH cand AS (
			SELECT ST_Force2D(ST_SetSRID(ST_Multi(ST_GeomFromGeoJSON($1)), 4326)) AS g
		)
		SELECT ma.id, ma.area_code, ma.name, ma.status,
		       ST_Area(ST_Intersection(ma.geom, cand.g)::geography) AS overlap_m2
		FROM app.mapped_areas ma, cand
		WHERE ($2::uuid IS NULL OR ma.id <> $2::uuid)
		  AND ma.status <> 'revisi'
		  AND ST_Intersects(ma.geom, cand.g)
		  AND ST_Area(ST_Intersection(ma.geom, cand.g)::geography) > 0.5
		ORDER BY overlap_m2 DESC
		LIMIT 20
	`, normGeoJSON, excludeID)
	if err != nil {
		return []OverlapWarning{}, err
	}
	defer rows.Close()

	out := make([]OverlapWarning, 0)
	for rows.Next() {
		var w OverlapWarning
		if err := rows.Scan(&w.ID, &w.AreaCode, &w.Name, &w.Status, &w.OverlapM2); err == nil {
			w.OverlapM2 = round2(w.OverlapM2)
			out = append(out, w)
		}
	}
	return out, nil
}

func (h *Handler) fetchByID(ctx context.Context, id uuid.UUID) (MappedAreaDTO, error) {
	var d MappedAreaDTO
	var geomStr string
	err := h.pool.QueryRow(ctx, `
		SELECT ma.id, ma.area_code, ma.mapper_id, u.full_name,
		       ma.category_id, c.name, c.color_hex,
		       ma.name, ma.owner_name, ma.description, ma.status,
		       ST_AsGeoJSON(ma.geom, 7),
		       ST_X(ma.centroid), ST_Y(ma.centroid), ma.area_m2, ma.perimeter_m,
		       ma.capture_method, ma.gps_meta,
		       ma.province_code, ma.regency_code, ma.district_code, ma.village_code,
		       COALESCE(wr.full_name, ma.province_code), ma.address_text,
		       ma.verifier_id, uv.full_name, ma.verifier_note, ma.verified_at,
		       (SELECT count(*)::int FROM app.media_files mf WHERE mf.entity_type = 'mapped_area' AND mf.entity_id = ma.id),
		       (SELECT count(*)::int FROM app.reports rp WHERE rp.mapped_area_id = ma.id),
		       ma.created_at, ma.updated_at
		FROM app.mapped_areas ma
		JOIN app.users u ON u.id = ma.mapper_id
		JOIN app.categories c ON c.id = ma.category_id
		LEFT JOIN app.users uv ON uv.id = ma.verifier_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(ma.village_code, ma.district_code, ma.regency_code, ma.province_code)
		WHERE ma.id = $1
	`, id).Scan(
		&d.ID, &d.AreaCode, &d.MapperID, &d.MapperName,
		&d.CategoryID, &d.CategoryName, &d.CategoryColor,
		&d.Name, &d.OwnerName, &d.Description, &d.Status,
		&geomStr,
		&d.CentroidLng, &d.CentroidLat, &d.AreaM2, &d.PerimeterM,
		&d.CaptureMethod, &d.GPSMeta,
		&d.ProvinceCode, &d.RegencyCode, &d.DistrictCode, &d.VillageCode,
		&d.RegionName, &d.AddressText,
		&d.VerifierID, &d.VerifierName, &d.VerifierNote, &d.VerifiedAt,
		&d.MediaCount, &d.ReportCount, &d.CreatedAt, &d.UpdatedAt,
	)
	if err == nil {
		d.Geometry = json.RawMessage(geomStr)
		d.AreaHa = round4(d.AreaM2 / 10000.0)
	}
	return d, err
}

func unwrapGeoJSONGeometry(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 {
		return nil, errors.New("geometry wajib diisi")
	}
	var probe struct {
		Type     string          `json:"type"`
		Geometry json.RawMessage `json:"geometry"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil, errors.New("format GeoJSON tidak valid")
	}
	if probe.Type == "Feature" && len(probe.Geometry) > 0 {
		return probe.Geometry, nil
	}
	if probe.Type == "Polygon" || probe.Type == "MultiPolygon" {
		return raw, nil
	}
	return nil, errors.New("tipe GeoJSON harus Polygon, MultiPolygon, atau Feature")
}

func normalizeJSONObject(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 {
		return json.RawMessage(`{}`)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return json.RawMessage(`{}`)
	}
	return raw
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}
