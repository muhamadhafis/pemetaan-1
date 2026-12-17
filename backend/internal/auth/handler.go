package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"monitoring/backend/internal/config"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

type Handler struct {
	queries *sqlcdb.Queries
	cfg     config.Config
	limiter *RateLimiter
}

func NewHandler(queries *sqlcdb.Queries, cfg config.Config) *Handler {
	return &Handler{
		queries: queries,
		cfg:     cfg,
		limiter: NewRateLimiter(5, time.Minute),
	}
}

type loginRequest struct {
	Identifier string `json:"identifier"` // username atau email
	Password   string `json:"password"`
}

type appPublicConfig struct {
	SatelliteTileURL      string `json:"satellite_tile_url"`
	SatelliteAttribution  string `json:"satellite_attribution"`
	BasemapOnlineFallback bool   `json:"basemap_online_fallback"`
	BasemapVersion        string `json:"basemap_version"`
}

type authResponse struct {
	User      Principal       `json:"user"`
	AppConfig appPublicConfig `json:"app_config"`
}

func (h *Handler) Login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := httpx.DecodeJSON(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "format body login tidak valid")
		return
	}
	req.Identifier = strings.TrimSpace(req.Identifier)
	if req.Identifier == "" || req.Password == "" {
		httpx.Error(w, http.StatusBadRequest, "username/email dan password wajib diisi")
		return
	}

	clientIP := extractClientIP(r)
	rateKey := clientIP + "|" + strings.ToLower(req.Identifier)
	if !h.limiter.Allow(rateKey) {
		httpx.Error(w, http.StatusTooManyRequests, "terlalu banyak percobaan login, coba lagi dalam 1 menit")
		return
	}

	user, err := h.queries.GetUserByUsernameOrEmail(r.Context(), req.Identifier)
	if err != nil || !user.IsActive || !VerifyPassword(req.Password, user.PasswordHash) {
		httpx.Error(w, http.StatusUnauthorized, "username/email atau password salah")
		return
	}

	rawToken := make([]byte, 32)
	if _, err := rand.Read(rawToken); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal membuat sesi")
		return
	}
	tokenEncoded := base64.RawURLEncoding.EncodeToString(rawToken)
	tokenHash := sha256.Sum256(rawToken)
	expiresAt := time.Now().Add(h.cfg.SessionTTL)

	var ipPtr *string
	if parsed, err := netip.ParseAddr(clientIP); err == nil {
		s := parsed.String()
		ipPtr = &s
	}

	ua := r.UserAgent()
	if len(ua) > 300 {
		ua = ua[:300]
	}

	if err := h.queries.CreateSession(r.Context(), sqlcdb.CreateSessionParams{
		TokenHash: tokenHash[:],
		UserID:    user.ID,
		ExpiresAt: expiresAt,
		IpAddress: ipPtr,
		UserAgent: ua,
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menyimpan sesi")
		return
	}

	_ = h.queries.TouchUserLastLogin(r.Context(), user.ID)
	h.limiter.Reset(rateKey)

	var regionName *string
	if user.AssignedRegionCode != nil {
		if reg, err := h.queries.GetRegionByCode(r.Context(), *user.AssignedRegionCode); err == nil {
			regionName = &reg.FullName
		}
	}

	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    tokenEncoded,
		Path:     "/",
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		Expires:  expiresAt,
		MaxAge:   int(h.cfg.SessionTTL.Seconds()),
	})

	httpx.JSON(w, http.StatusOK, authResponse{
		User: Principal{
			UserID:              user.ID,
			Username:            user.Username,
			Email:               user.Email,
			FullName:            user.FullName,
			Role:                user.Role,
			AssignedRegionCode:  user.AssignedRegionCode,
			AssignedRegionLevel: user.AssignedRegionLevel,
			AssignedRegionName:  regionName,
		},
		AppConfig: appPublicConfig{
			SatelliteTileURL:      h.cfg.SatelliteTileURL,
			SatelliteAttribution:  h.cfg.SatelliteAttribution,
			BasemapOnlineFallback: h.cfg.BasemapOnlineFallback,
			BasemapVersion:        h.cfg.BasemapVersion(),
		},
	})
}

func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(SessionCookieName); err == nil && cookie.Value != "" {
		if tokenHash, err := HashSessionToken(cookie.Value); err == nil {
			_ = h.queries.RevokeSession(r.Context(), tokenHash)
		}
	}

	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) Me(w http.ResponseWriter, r *http.Request) {
	p, ok := FromContext(r.Context())
	if !ok {
		httpx.Error(w, http.StatusUnauthorized, "belum login")
		return
	}
	httpx.JSON(w, http.StatusOK, authResponse{
		User: p,
		AppConfig: appPublicConfig{
			SatelliteTileURL:      h.cfg.SatelliteTileURL,
			SatelliteAttribution:  h.cfg.SatelliteAttribution,
			BasemapOnlineFallback: h.cfg.BasemapOnlineFallback,
			BasemapVersion:        h.cfg.BasemapVersion(),
		},
	})
}

// Check is used by Caddy forward_auth to protect static basemap assets (/basemap/*).
func (h *Handler) Check(w http.ResponseWriter, r *http.Request) {
	p, ok := FromContext(r.Context())
	if !ok {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	w.Header().Set("X-User-ID", p.UserID.String())
	w.Header().Set("X-User-Role", p.Role)
	w.WriteHeader(http.StatusOK)
}

func extractClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}
