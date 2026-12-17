package reports

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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

var validUrgencies = map[string]bool{
	"low": true, "medium": true, "high": true, "critical": true,
}

var validStatuses = map[string]bool{
	"baru": true, "diverifikasi": true, "diproses": true, "selesai": true, "ditolak": true,
}

type Handler struct {
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
}

func NewHandler(pool *pgxpool.Pool, queries *sqlcdb.Queries) *Handler {
	return &Handler{pool: pool, queries: queries}
}

type ReportDTO struct {
	ID            uuid.UUID  `json:"id"`
	ReportCode    string     `json:"report_code"`
	ReporterID    uuid.UUID  `json:"reporter_id"`
	ReporterName  string     `json:"reporter_name"`
	CategoryID    uuid.UUID  `json:"category_id"`
	CategoryName  string     `json:"category_name"`
	CategoryColor string     `json:"category_color"`
	MappedAreaID  *uuid.UUID `json:"mapped_area_id"`
	Title         string     `json:"title"`
	Description   string     `json:"description"`
	Urgency       string     `json:"urgency"`
	Status        string     `json:"status"`
	Lng           float64    `json:"lng"`
	Lat           float64    `json:"lat"`
	AccuracyM     *float64   `json:"accuracy_m"`
	ProvinceCode  string     `json:"province_code"`
	RegencyCode   *string    `json:"regency_code"`
	DistrictCode  *string    `json:"district_code"`
	VillageCode   *string    `json:"village_code"`
	RegionName    string     `json:"region_name"`
	AddressText   string     `json:"address_text"`
	VerifierID    *uuid.UUID `json:"verifier_id"`
	VerifierName  *string    `json:"verifier_name"`
	VerifierNote  string     `json:"verifier_note"`
	VerifiedAt    *time.Time `json:"verified_at"`
	MediaCount    int32      `json:"media_count"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	page := httpx.QueryInt(r, "page", 1, 1, 10000)
	pageSize := httpx.QueryInt(r, "page_size", 25, 1, 100)
	offset := (page - 1) * pageSize

	where := []string{"1=1"}
	args := []any{}
	argIdx := 1

	if cond, sArgs, next := p.ScopeSQL("rp", argIdx); cond != "" {
		where = append(where, cond)
		args = append(args, sArgs...)
		argIdx = next
	}

	if status := strings.TrimSpace(r.URL.Query().Get("status")); status != "" && validStatuses[status] {
		where = append(where, fmt.Sprintf("rp.status = $%d", argIdx))
		args = append(args, status)
		argIdx++
	}
	if urgency := strings.TrimSpace(r.URL.Query().Get("urgency")); urgency != "" && validUrgencies[urgency] {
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
	if prov := strings.TrimSpace(r.URL.Query().Get("province_code")); prov != "" {
		where = append(where, fmt.Sprintf("rp.province_code = $%d", argIdx))
		args = append(args, prov)
		argIdx++
	}
	if reg := strings.TrimSpace(r.URL.Query().Get("regency_code")); reg != "" {
		where = append(where, fmt.Sprintf("rp.regency_code = $%d", argIdx))
		args = append(args, reg)
		argIdx++
	}
	if q := strings.TrimSpace(r.URL.Query().Get("q")); q != "" {
		where = append(where, fmt.Sprintf("(rp.title ILIKE $%d OR rp.report_code ILIKE $%d OR rp.address_text ILIKE $%d)", argIdx, argIdx, argIdx))
		args = append(args, "%"+q+"%")
		argIdx++
	}
	if from := strings.TrimSpace(r.URL.Query().Get("from")); from != "" {
		if ts, err := time.Parse("2006-01-02", from); err == nil {
			where = append(where, fmt.Sprintf("rp.created_at >= $%d", argIdx))
			args = append(args, ts)
			argIdx++
		}
	}
	if to := strings.TrimSpace(r.URL.Query().Get("to")); to != "" {
		if ts, err := time.Parse("2006-01-02", to); err == nil {
			where = append(where, fmt.Sprintf("rp.created_at < $%d", argIdx))
			args = append(args, ts.Add(24*time.Hour))
			argIdx++
		}
	}

	whereClause := strings.Join(where, " AND ")

	var total int64
	if err := h.pool.QueryRow(r.Context(), "SELECT count(*) FROM app.reports rp WHERE "+whereClause, args...).Scan(&total); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menghitung total laporan")
		return
	}

	query := fmt.Sprintf(`
		SELECT rp.id, rp.report_code, rp.reporter_id, u.full_name,
		       rp.category_id, c.name, c.color_hex, rp.mapped_area_id,
		       rp.title, rp.description, rp.urgency, rp.status,
		       ST_X(rp.geom), ST_Y(rp.geom), rp.accuracy_m,
		       rp.province_code, rp.regency_code, rp.district_code, rp.village_code,
		       COALESCE(wr.full_name, rp.province_code), rp.address_text,
		       rp.verifier_id, uv.full_name, rp.verifier_note, rp.verified_at,
		       (SELECT count(*)::int FROM app.media_files mf WHERE mf.entity_type = 'report' AND mf.entity_id = rp.id),
		       rp.created_at, rp.updated_at
		FROM app.reports rp
		JOIN app.users u ON u.id = rp.reporter_id
		JOIN app.categories c ON c.id = rp.category_id
		LEFT JOIN app.users uv ON uv.id = rp.verifier_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(rp.village_code, rp.district_code, rp.regency_code, rp.province_code)
		WHERE %s
		ORDER BY rp.created_at DESC
		LIMIT $%d OFFSET $%d
	`, whereClause, argIdx, argIdx+1)

	args = append(args, pageSize, offset)
	rows, err := h.pool.Query(r.Context(), query, args...)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil daftar laporan")
		return
	}
	defer rows.Close()

	items := make([]ReportDTO, 0)
	for rows.Next() {
		var d ReportDTO
		if err := rows.Scan(
			&d.ID, &d.ReportCode, &d.ReporterID, &d.ReporterName,
			&d.CategoryID, &d.CategoryName, &d.CategoryColor, &d.MappedAreaID,
			&d.Title, &d.Description, &d.Urgency, &d.Status,
			&d.Lng, &d.Lat, &d.AccuracyM,
			&d.ProvinceCode, &d.RegencyCode, &d.DistrictCode, &d.VillageCode,
			&d.RegionName, &d.AddressText,
			&d.VerifierID, &d.VerifierName, &d.VerifierNote, &d.VerifiedAt,
			&d.MediaCount, &d.CreatedAt, &d.UpdatedAt,
		); err != nil {
			httpx.Error(w, http.StatusInternalServerError, "gagal membaca data laporan")
			return
		}
		items = append(items, d)
	}

	httpx.JSON(w, http.StatusOK, map[string]any{
		"items":     items,
		"total":     total,
		"page":      page,
		"page_size": pageSize,
	})
}

type createReportRequest struct {
	CategoryID   uuid.UUID  `json:"category_id"`
	MappedAreaID *uuid.UUID `json:"mapped_area_id"`
	Title        string     `json:"title"`
	Description  string     `json:"description"`
	Urgency      string     `json:"urgency"`
	Lng          float64    `json:"lng"`
	Lat          float64    `json:"lat"`
	AccuracyM    *float64   `json:"accuracy_m"`
	AddressText  string     `json:"address_text"`
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())

	var req createReportRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	req.Title = strings.TrimSpace(req.Title)
	req.Description = strings.TrimSpace(req.Description)
	req.AddressText = strings.TrimSpace(req.AddressText)
	if req.Urgency == "" {
		req.Urgency = "medium"
	}

	if len(req.Title) < 3 || len(req.Title) > 180 {
		httpx.Error(w, http.StatusBadRequest, "judul laporan 3-180 karakter")
		return
	}
	if len(req.Description) < 3 {
		httpx.Error(w, http.StatusBadRequest, "deskripsi laporan wajib diisi")
		return
	}
	if !validUrgencies[req.Urgency] {
		httpx.Error(w, http.StatusBadRequest, "urgensi harus low, medium, high, atau critical")
		return
	}
	if req.Lng < 94.0 || req.Lng > 142.0 || req.Lat < -12.0 || req.Lat > 7.0 {
		httpx.Error(w, http.StatusBadRequest, "koordinat di luar wilayah Indonesia")
		return
	}

	cat, err := h.queries.GetCategoryByID(r.Context(), req.CategoryID)
	if err != nil || cat.Domain != "report" || !cat.IsActive {
		httpx.Error(w, http.StatusBadRequest, "kategori laporan tidak valid atau nonaktif")
		return
	}

	rev, err := h.queries.ReverseGeocode(r.Context(), sqlcdb.ReverseGeocodeParams{
		Lng:            req.Lng,
		Lat:            req.Lat,
		FallbackMeters: 250,
	})
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "titik koordinat tidak berada dalam batas administratif Indonesia")
		return
	}
	if !p.AllowsRegion(rev.ProvinceCode, rev.RegencyCode, rev.DistrictCode, rev.VillageCode) {
		httpx.Error(w, http.StatusForbidden, "lokasi laporan berada di luar wilayah tugas Anda")
		return
	}

	if req.MappedAreaID != nil {
		var prov string
		var reg, dist, vill *string
		err := h.pool.QueryRow(r.Context(), `
			SELECT province_code, regency_code, district_code, village_code
			FROM app.mapped_areas WHERE id = $1
		`, *req.MappedAreaID).Scan(&prov, &reg, &dist, &vill)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "bidang tanah tertaut tidak ditemukan")
			return
		}
		if !p.AllowsRegion(prov, reg, dist, vill) {
			httpx.Error(w, http.StatusForbidden, "bidang tanah tertaut berada di luar wilayah tugas Anda")
			return
		}
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memulai transaksi")
		return
	}
	defer tx.Rollback(r.Context())

	var seq int64
	if err := tx.QueryRow(r.Context(), "SELECT nextval('app.report_code_seq')").Scan(&seq); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat nomor laporan")
		return
	}
	id := httpx.NewID()
	reportCode := fmt.Sprintf("LAP-%d-%06d", time.Now().Year(), seq)
	address := req.AddressText
	if address == "" {
		address = rev.FullName
	}

	_, err = tx.Exec(r.Context(), `
		INSERT INTO app.reports (
			id, report_code, reporter_id, category_id, mapped_area_id,
			title, description, urgency, status,
			geom, accuracy_m, province_code, regency_code, district_code, village_code, address_text
		) VALUES (
			$1, $2, $3, $4, $5,
			$6, $7, $8, 'baru',
			ST_SetSRID(ST_MakePoint($9, $10), 4326), $11, $12, $13, $14, $15, $16
		)
	`, id, reportCode, p.UserID, req.CategoryID, req.MappedAreaID,
		req.Title, req.Description, req.Urgency,
		req.Lng, req.Lat, req.AccuracyM,
		rev.ProvinceCode, rev.RegencyCode, rev.DistrictCode, rev.VillageCode, address,
	)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menyimpan laporan")
		return
	}

	diff, _ := json.Marshal(map[string]any{
		"report_code": reportCode,
		"region":      rev.FullName,
		"urgency":     req.Urgency,
	})
	toStatus := "baru"
	if err := h.queries.WithTx(tx).InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "report",
		EntityID:   id,
		ActorID:    &p.UserID,
		Action:     "create",
		ToStatus:   &toStatus,
		Note:       "Laporan dibuat",
		DiffJson:   diff,
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menulis audit log")
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal commit transaksi")
		return
	}

	dto, err := h.fetchByID(r.Context(), id)
	if err != nil {
		httpx.JSON(w, http.StatusCreated, map[string]any{"id": id, "report_code": reportCode})
		return
	}
	httpx.JSON(w, http.StatusCreated, dto)
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "report id tidak valid")
		return
	}

	dto, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "laporan tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil detail laporan")
		return
	}
	if !p.AllowsRegion(dto.ProvinceCode, dto.RegencyCode, dto.DistrictCode, dto.VillageCode) {
		httpx.Error(w, http.StatusForbidden, "laporan di luar wilayah tugas Anda")
		return
	}

	media, _ := h.queries.ListMediaByEntity(r.Context(), sqlcdb.ListMediaByEntityParams{
		EntityType: "report",
		EntityID:   id,
	})
	audits, _ := h.queries.ListAuditLogsByEntity(r.Context(), sqlcdb.ListAuditLogsByEntityParams{
		EntityType: "report",
		EntityID:   id,
	})

	httpx.JSON(w, http.StatusOK, map[string]any{
		"report":     dto,
		"media":      media,
		"audit_logs": audits,
	})
}

type updateReportRequest struct {
	CategoryID   *uuid.UUID `json:"category_id"`
	MappedAreaID *uuid.UUID `json:"mapped_area_id"`
	Title        *string    `json:"title"`
	Description  *string    `json:"description"`
	Urgency      *string    `json:"urgency"`
	Lng          *float64   `json:"lng"`
	Lat          *float64   `json:"lat"`
	AddressText  *string    `json:"address_text"`
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "report id tidak valid")
		return
	}

	existing, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "laporan tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil laporan")
		return
	}
	if !p.AllowsRegion(existing.ProvinceCode, existing.RegencyCode, existing.DistrictCode, existing.VillageCode) {
		httpx.Error(w, http.StatusForbidden, "laporan di luar wilayah tugas Anda")
		return
	}
	if !p.IsVerifikator() && (existing.ReporterID != p.UserID || existing.Status != "baru") {
		httpx.Error(w, http.StatusForbidden, "pelapor hanya dapat mengedit laporan miliknya yang masih berstatus 'baru'")
		return
	}

	var req updateReportRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	title := existing.Title
	if req.Title != nil {
		title = strings.TrimSpace(*req.Title)
		if len(title) < 3 || len(title) > 180 {
			httpx.Error(w, http.StatusBadRequest, "judul 3-180 karakter")
			return
		}
	}
	desc := existing.Description
	if req.Description != nil {
		desc = strings.TrimSpace(*req.Description)
		if len(desc) < 3 {
			httpx.Error(w, http.StatusBadRequest, "deskripsi wajib diisi")
			return
		}
	}
	urgency := existing.Urgency
	if req.Urgency != nil {
		if !validUrgencies[*req.Urgency] {
			httpx.Error(w, http.StatusBadRequest, "urgensi tidak valid")
			return
		}
		urgency = *req.Urgency
	}
	catID := existing.CategoryID
	if req.CategoryID != nil {
		cat, err := h.queries.GetCategoryByID(r.Context(), *req.CategoryID)
		if err != nil || cat.Domain != "report" || !cat.IsActive {
			httpx.Error(w, http.StatusBadRequest, "kategori laporan tidak valid")
			return
		}
		catID = *req.CategoryID
	}

	lng, lat := existing.Lng, existing.Lat
	prov, reg, dist, vill := existing.ProvinceCode, existing.RegencyCode, existing.DistrictCode, existing.VillageCode
	if req.Lng != nil && req.Lat != nil {
		lng, lat = *req.Lng, *req.Lat
		if lng < 94.0 || lng > 142.0 || lat < -12.0 || lat > 7.0 {
			httpx.Error(w, http.StatusBadRequest, "koordinat di luar wilayah Indonesia")
			return
		}
		rev, err := h.queries.ReverseGeocode(r.Context(), sqlcdb.ReverseGeocodeParams{
			Lng: lng, Lat: lat, FallbackMeters: 250,
		})
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "titik koordinat tidak masuk wilayah administratif Indonesia")
			return
		}
		if !p.AllowsRegion(rev.ProvinceCode, rev.RegencyCode, rev.DistrictCode, rev.VillageCode) {
			httpx.Error(w, http.StatusForbidden, "koordinat baru di luar wilayah tugas Anda")
			return
		}
		prov, reg, dist, vill = rev.ProvinceCode, rev.RegencyCode, rev.DistrictCode, rev.VillageCode
	}

	addr := existing.AddressText
	if req.AddressText != nil {
		addr = strings.TrimSpace(*req.AddressText)
	}
	mappedAreaID := existing.MappedAreaID
	if req.MappedAreaID != nil {
		mappedAreaID = req.MappedAreaID
	}

	_, err = h.pool.Exec(r.Context(), `
		UPDATE app.reports
		SET category_id = $2, mapped_area_id = $3, title = $4, description = $5,
		    urgency = $6, geom = ST_SetSRID(ST_MakePoint($7, $8), 4326),
		    province_code = $9, regency_code = $10, district_code = $11, village_code = $12,
		    address_text = $13
		WHERE id = $1
	`, id, catID, mappedAreaID, title, desc, urgency, lng, lat, prov, reg, dist, vill, addr)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui laporan")
		return
	}

	diff, _ := json.Marshal(req)
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "report",
		EntityID:   id,
		ActorID:    &p.UserID,
		Action:     "update",
		Note:       "Laporan diperbarui",
		DiffJson:   diff,
	})

	updated, _ := h.fetchByID(r.Context(), id)
	httpx.JSON(w, http.StatusOK, updated)
}

type verifyReportRequest struct {
	Status string `json:"status"`
	Note   string `json:"note"`
}

func (h *Handler) Verify(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "report id tidak valid")
		return
	}

	var req verifyReportRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}
	req.Status = strings.TrimSpace(req.Status)
	req.Note = strings.TrimSpace(req.Note)
	if !validStatuses[req.Status] {
		httpx.Error(w, http.StatusBadRequest, "status harus baru, diverifikasi, diproses, selesai, atau ditolak")
		return
	}
	if req.Status == "ditolak" && req.Note == "" {
		httpx.Error(w, http.StatusBadRequest, "catatan wajib diisi saat menolak laporan")
		return
	}

	existing, err := h.fetchByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "laporan tidak ditemukan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil laporan")
		return
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memulai transaksi")
		return
	}
	defer tx.Rollback(r.Context())

	_, err = tx.Exec(r.Context(), `
		UPDATE app.reports
		SET status = $2, verifier_id = $3, verifier_note = $4, verified_at = now()
		WHERE id = $1
	`, id, req.Status, p.UserID, req.Note)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui status laporan")
		return
	}

	fromStatus := existing.Status
	toStatus := req.Status
	if err := h.queries.WithTx(tx).InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "report",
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

func (h *Handler) fetchByID(ctx context.Context, id uuid.UUID) (ReportDTO, error) {
	var d ReportDTO
	err := h.pool.QueryRow(ctx, `
		SELECT rp.id, rp.report_code, rp.reporter_id, u.full_name,
		       rp.category_id, c.name, c.color_hex, rp.mapped_area_id,
		       rp.title, rp.description, rp.urgency, rp.status,
		       ST_X(rp.geom), ST_Y(rp.geom), rp.accuracy_m,
		       rp.province_code, rp.regency_code, rp.district_code, rp.village_code,
		       COALESCE(wr.full_name, rp.province_code), rp.address_text,
		       rp.verifier_id, uv.full_name, rp.verifier_note, rp.verified_at,
		       (SELECT count(*)::int FROM app.media_files mf WHERE mf.entity_type = 'report' AND mf.entity_id = rp.id),
		       rp.created_at, rp.updated_at
		FROM app.reports rp
		JOIN app.users u ON u.id = rp.reporter_id
		JOIN app.categories c ON c.id = rp.category_id
		LEFT JOIN app.users uv ON uv.id = rp.verifier_id
		LEFT JOIN wilayah.regions wr ON wr.code = COALESCE(rp.village_code, rp.district_code, rp.regency_code, rp.province_code)
		WHERE rp.id = $1
	`, id).Scan(
		&d.ID, &d.ReportCode, &d.ReporterID, &d.ReporterName,
		&d.CategoryID, &d.CategoryName, &d.CategoryColor, &d.MappedAreaID,
		&d.Title, &d.Description, &d.Urgency, &d.Status,
		&d.Lng, &d.Lat, &d.AccuracyM,
		&d.ProvinceCode, &d.RegencyCode, &d.DistrictCode, &d.VillageCode,
		&d.RegionName, &d.AddressText,
		&d.VerifierID, &d.VerifierName, &d.VerifierNote, &d.VerifiedAt,
		&d.MediaCount, &d.CreatedAt, &d.UpdatedAt,
	)
	return d, err
}
