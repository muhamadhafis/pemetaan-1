package admin

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

var (
	usernameRe = regexp.MustCompile(`^[a-zA-Z0-9._-]{3,64}$`)
	slugRe     = regexp.MustCompile(`^[a-z0-9-]{2,100}$`)
	hexColorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
)

type Handler struct {
	queries *sqlcdb.Queries
}

func NewHandler(queries *sqlcdb.Queries) *Handler {
	return &Handler{queries: queries}
}

func (h *Handler) ListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := h.queries.ListUsers(r.Context())
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil daftar pengguna")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": users})
}

type createUserRequest struct {
	Username           string  `json:"username"`
	Email              string  `json:"email"`
	FullName           string  `json:"full_name"`
	Password           string  `json:"password"`
	Role               string  `json:"role"`
	AssignedRegionCode *string `json:"assigned_region_code"`
}

func (h *Handler) CreateUser(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.FromContext(r.Context())

	var req createUserRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	req.Username = strings.TrimSpace(req.Username)
	req.Email = strings.TrimSpace(strings.ToLower(req.Email))
	req.FullName = strings.TrimSpace(req.FullName)
	req.Role = strings.TrimSpace(req.Role)

	if !usernameRe.MatchString(req.Username) {
		httpx.Error(w, http.StatusBadRequest, "username 3-64 karakter (huruf, angka, ., _, -)")
		return
	}
	if !strings.Contains(req.Email, "@") || len(req.Email) < 5 {
		httpx.Error(w, http.StatusBadRequest, "email tidak valid")
		return
	}
	if len(req.FullName) < 2 {
		httpx.Error(w, http.StatusBadRequest, "nama lengkap wajib diisi")
		return
	}
	if req.Role != "verifikator" && req.Role != "pelapor" {
		httpx.Error(w, http.StatusBadRequest, "role harus 'verifikator' atau 'pelapor'")
		return
	}

	var regionCode *string
	var regionLevel *int16
	if req.Role == "pelapor" {
		if req.AssignedRegionCode == nil || strings.TrimSpace(*req.AssignedRegionCode) == "" {
			httpx.Error(w, http.StatusBadRequest, "pelapor wajib memiliki wilayah tugas (assigned_region_code)")
			return
		}
		code := strings.TrimSpace(*req.AssignedRegionCode)
		reg, err := h.queries.GetRegionByCode(r.Context(), code)
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "kode wilayah tidak ditemukan di dataset wilayah Indonesia")
			return
		}
		regionCode = &reg.Code
		lvl := reg.Level
		regionLevel = &lvl
	}

	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	created, err := h.queries.CreateUser(r.Context(), sqlcdb.CreateUserParams{
		ID:                  httpx.NewID(),
		Username:            req.Username,
		Email:               req.Email,
		FullName:            req.FullName,
		PasswordHash:        hash,
		Role:                req.Role,
		AssignedRegionCode:  regionCode,
		AssignedRegionLevel: regionLevel,
		IsActive:            true,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Error(w, http.StatusConflict, "username atau email sudah digunakan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat pengguna")
		return
	}

	diff, _ := json.Marshal(map[string]any{
		"username":             created.Username,
		"role":                 created.Role,
		"assigned_region_code": created.AssignedRegionCode,
	})
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "user",
		EntityID:   created.ID,
		ActorID:    &actor.UserID,
		Action:     "create",
		Note:       "Akun dibuat oleh verifikator",
		DiffJson:   diff,
	})

	httpx.JSON(w, http.StatusCreated, created)
}

type updateUserRequest struct {
	FullName           string  `json:"full_name"`
	Email              string  `json:"email"`
	Role               string  `json:"role"`
	AssignedRegionCode *string `json:"assigned_region_code"`
	IsActive           bool    `json:"is_active"`
}

func (h *Handler) UpdateUser(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.FromContext(r.Context())
	targetID, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "user id tidak valid")
		return
	}

	var req updateUserRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	req.FullName = strings.TrimSpace(req.FullName)
	req.Email = strings.TrimSpace(strings.ToLower(req.Email))
	req.Role = strings.TrimSpace(req.Role)

	if targetID == actor.UserID && (!req.IsActive || req.Role != "verifikator") {
		httpx.Error(w, http.StatusBadRequest, "tidak dapat menonaktifkan atau menurunkan role akun sendiri")
		return
	}
	if len(req.FullName) < 2 || !strings.Contains(req.Email, "@") {
		httpx.Error(w, http.StatusBadRequest, "nama lengkap dan email wajib valid")
		return
	}
	if req.Role != "verifikator" && req.Role != "pelapor" {
		httpx.Error(w, http.StatusBadRequest, "role harus 'verifikator' atau 'pelapor'")
		return
	}

	var regionCode *string
	var regionLevel *int16
	if req.Role == "pelapor" {
		if req.AssignedRegionCode == nil || strings.TrimSpace(*req.AssignedRegionCode) == "" {
			httpx.Error(w, http.StatusBadRequest, "pelapor wajib memiliki wilayah tugas")
			return
		}
		reg, err := h.queries.GetRegionByCode(r.Context(), strings.TrimSpace(*req.AssignedRegionCode))
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "kode wilayah tidak ditemukan")
			return
		}
		regionCode = &reg.Code
		lvl := reg.Level
		regionLevel = &lvl
	}

	updated, err := h.queries.UpdateUser(r.Context(), sqlcdb.UpdateUserParams{
		ID:                  targetID,
		FullName:            req.FullName,
		Email:               req.Email,
		Role:                req.Role,
		AssignedRegionCode:  regionCode,
		AssignedRegionLevel: regionLevel,
		IsActive:            req.IsActive,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "pengguna tidak ditemukan")
			return
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Error(w, http.StatusConflict, "email sudah digunakan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui pengguna")
		return
	}

	if !req.IsActive {
		_ = h.queries.RevokeAllUserSessions(r.Context(), targetID)
	}

	diff, _ := json.Marshal(req)
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "user",
		EntityID:   updated.ID,
		ActorID:    &actor.UserID,
		Action:     "update",
		Note:       "Profil/wilayah pengguna diperbarui",
		DiffJson:   diff,
	})

	httpx.JSON(w, http.StatusOK, updated)
}

type resetPasswordRequest struct {
	Password string `json:"password"`
}

func (h *Handler) ResetPassword(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.FromContext(r.Context())
	targetID, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "user id tidak valid")
		return
	}

	var req resetPasswordRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}

	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, err.Error())
		return
	}

	if _, err := h.queries.GetUserByID(r.Context(), targetID); err != nil {
		httpx.Error(w, http.StatusNotFound, "pengguna tidak ditemukan")
		return
	}
	if err := h.queries.UpdateUserPassword(r.Context(), sqlcdb.UpdateUserPasswordParams{
		ID:           targetID,
		PasswordHash: hash,
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal reset password")
		return
	}

	_ = h.queries.RevokeAllUserSessions(r.Context(), targetID)
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "user",
		EntityID:   targetID,
		ActorID:    &actor.UserID,
		Action:     "reset_password",
		Note:       "Password direset oleh verifikator & seluruh sesi dicabut",
		DiffJson:   json.RawMessage(`{}`),
	})

	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) ListCategories(w http.ResponseWriter, r *http.Request) {
	var domain *string
	if d := strings.TrimSpace(r.URL.Query().Get("domain")); d != "" {
		if d != "report" && d != "mapped_area" {
			httpx.Error(w, http.StatusBadRequest, "domain harus 'report' atau 'mapped_area'")
			return
		}
		domain = &d
	}
	p, _ := auth.FromContext(r.Context())
	includeInactive := p.IsVerifikator() && r.URL.Query().Get("include_inactive") == "true"

	items, err := h.queries.ListCategories(r.Context(), sqlcdb.ListCategoriesParams{
		Domain:          domain,
		IncludeInactive: includeInactive,
	})
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil daftar kategori")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

type categoryRequest struct {
	Domain    string `json:"domain"`
	Name      string `json:"name"`
	Slug      string `json:"slug"`
	ColorHex  string `json:"color_hex"`
	Icon      string `json:"icon"`
	IsActive  bool   `json:"is_active"`
	SortOrder int32  `json:"sort_order"`
}

func (h *Handler) CreateCategory(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.FromContext(r.Context())
	var req categoryRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}
	req.Domain = strings.TrimSpace(req.Domain)
	req.Name = strings.TrimSpace(req.Name)
	req.Slug = strings.ToLower(strings.TrimSpace(req.Slug))
	req.ColorHex = strings.TrimSpace(req.ColorHex)
	req.Icon = strings.TrimSpace(req.Icon)

	if req.Domain != "report" && req.Domain != "mapped_area" {
		httpx.Error(w, http.StatusBadRequest, "domain harus 'report' atau 'mapped_area'")
		return
	}
	if len(req.Name) < 2 || !slugRe.MatchString(req.Slug) {
		httpx.Error(w, http.StatusBadRequest, "nama dan slug (huruf kecil/angka/dash) wajib valid")
		return
	}
	if req.ColorHex == "" {
		req.ColorHex = "#2563eb"
	}
	if !hexColorRe.MatchString(req.ColorHex) {
		httpx.Error(w, http.StatusBadRequest, "color_hex harus format #RRGGBB")
		return
	}
	if req.Icon == "" {
		req.Icon = "map-pin"
	}

	cat, err := h.queries.CreateCategory(r.Context(), sqlcdb.CreateCategoryParams{
		ID:        httpx.NewID(),
		Domain:    req.Domain,
		Name:      req.Name,
		Slug:      req.Slug,
		ColorHex:  req.ColorHex,
		Icon:      req.Icon,
		IsActive:  true,
		SortOrder: req.SortOrder,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Error(w, http.StatusConflict, "slug kategori sudah ada di domain ini")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat kategori")
		return
	}

	diff, _ := json.Marshal(cat)
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "category",
		EntityID:   cat.ID,
		ActorID:    &actor.UserID,
		Action:     "create",
		Note:       "Kategori dibuat",
		DiffJson:   diff,
	})

	httpx.JSON(w, http.StatusCreated, cat)
}

func (h *Handler) UpdateCategory(w http.ResponseWriter, r *http.Request) {
	actor, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "category id tidak valid")
		return
	}

	var req categoryRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format JSON tidak valid")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Slug = strings.ToLower(strings.TrimSpace(req.Slug))
	req.ColorHex = strings.TrimSpace(req.ColorHex)
	req.Icon = strings.TrimSpace(req.Icon)

	if len(req.Name) < 2 || !slugRe.MatchString(req.Slug) || !hexColorRe.MatchString(req.ColorHex) {
		httpx.Error(w, http.StatusBadRequest, "nama, slug, atau color_hex tidak valid")
		return
	}
	if req.Icon == "" {
		req.Icon = "map-pin"
	}

	cat, err := h.queries.UpdateCategory(r.Context(), sqlcdb.UpdateCategoryParams{
		ID:        id,
		Name:      req.Name,
		Slug:      req.Slug,
		ColorHex:  req.ColorHex,
		Icon:      req.Icon,
		IsActive:  req.IsActive,
		SortOrder: req.SortOrder,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Error(w, http.StatusNotFound, "kategori tidak ditemukan")
			return
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Error(w, http.StatusConflict, "slug kategori sudah digunakan")
			return
		}
		httpx.Error(w, http.StatusInternalServerError, "gagal memperbarui kategori")
		return
	}

	diff, _ := json.Marshal(cat)
	_ = h.queries.InsertAuditLog(r.Context(), sqlcdb.InsertAuditLogParams{
		EntityType: "category",
		EntityID:   cat.ID,
		ActorID:    &actor.UserID,
		Action:     "update",
		Note:       "Kategori diperbarui",
		DiffJson:   diff,
	})

	httpx.JSON(w, http.StatusOK, cat)
}
