package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"

	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

const SessionCookieName = "monitoring_session"

type ctxKey string

const principalKey ctxKey = "principal"

type Principal struct {
	UserID              uuid.UUID `json:"id"`
	Username            string    `json:"username"`
	Email               string    `json:"email"`
	FullName            string    `json:"full_name"`
	Role                string    `json:"role"`
	AssignedRegionCode  *string   `json:"assigned_region_code"`
	AssignedRegionLevel *int16    `json:"assigned_region_level"`
	AssignedRegionName  *string   `json:"assigned_region_name"`
}

func (p Principal) IsVerifikator() bool {
	return p.Role == "verifikator"
}

// AllowsRegion checks whether a record's Kemendagri hierarchy is visible/writable by this user.
func (p Principal) AllowsRegion(provinceCode string, regencyCode, districtCode, villageCode *string) bool {
	if p.IsVerifikator() {
		return true
	}
	if p.AssignedRegionCode == nil || p.AssignedRegionLevel == nil {
		return false
	}
	target := *p.AssignedRegionCode
	switch *p.AssignedRegionLevel {
	case 1:
		return provinceCode == target
	case 2:
		return regencyCode != nil && *regencyCode == target
	case 3:
		return districtCode != nil && *districtCode == target
	case 4:
		return villageCode != nil && *villageCode == target
	default:
		return false
	}
}

// ScopeColumn returns the SQL column matching this pelapor's assigned region level.
func (p Principal) ScopeColumn() (string, string, bool) {
	if p.IsVerifikator() || p.AssignedRegionCode == nil || p.AssignedRegionLevel == nil {
		return "", "", false
	}
	switch *p.AssignedRegionLevel {
	case 1:
		return "province_code", *p.AssignedRegionCode, true
	case 2:
		return "regency_code", *p.AssignedRegionCode, true
	case 3:
		return "district_code", *p.AssignedRegionCode, true
	case 4:
		return "village_code", *p.AssignedRegionCode, true
	default:
		return "", "", false
	}
}

// ScopeSQL returns a safe parameterized SQL predicate for regional RBAC isolation.
func (p Principal) ScopeSQL(alias string, nextArg int) (string, []any, int) {
	if p.IsVerifikator() {
		return "", nil, nextArg
	}
	col, val, ok := p.ScopeColumn()
	if !ok {
		return "FALSE", nil, nextArg
	}
	prefix := ""
	if alias != "" {
		prefix = alias + "."
	}
	return fmt.Sprintf("%s%s = $%d", prefix, col, nextArg), []any{val}, nextArg + 1
}

// ProvinceScope returns the 2-digit province prefix for pelapor (used to narrow region searches).
func (p Principal) ProvinceScope() *string {
	if p.IsVerifikator() || p.AssignedRegionCode == nil || len(*p.AssignedRegionCode) < 2 {
		return nil
	}
	prov := (*p.AssignedRegionCode)[:2]
	return &prov
}

func FromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalKey).(Principal)
	return p, ok
}

func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalKey, p)
}

func HashSessionToken(raw string) ([]byte, error) {
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil || len(decoded) < 16 {
		return nil, fmt.Errorf("invalid session token")
	}
	sum := sha256.Sum256(decoded)
	return sum[:], nil
}

func RequireAuth(queries *sqlcdb.Queries) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cookie, err := r.Cookie(SessionCookieName)
			if err != nil || strings.TrimSpace(cookie.Value) == "" {
				httpx.Error(w, http.StatusUnauthorized, "silakan login terlebih dahulu")
				return
			}

			tokenHash, err := HashSessionToken(cookie.Value)
			if err != nil {
				httpx.Error(w, http.StatusUnauthorized, "sesi tidak valid")
				return
			}

			sess, err := queries.GetActiveSessionWithUser(r.Context(), tokenHash)
			if err != nil {
				httpx.Error(w, http.StatusUnauthorized, "sesi berakhir atau tidak aktif")
				return
			}

			p := Principal{
				UserID:              sess.ID,
				Username:            sess.Username,
				Email:               sess.Email,
				FullName:            sess.FullName,
				Role:                sess.Role,
				AssignedRegionCode:  sess.AssignedRegionCode,
				AssignedRegionLevel: sess.AssignedRegionLevel,
				AssignedRegionName:  sess.AssignedRegionName,
			}
			next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), p)))
		})
	}
}

func RequireVerifikator(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := FromContext(r.Context())
		if !ok || !p.IsVerifikator() {
			httpx.Error(w, http.StatusForbidden, "khusus verifikator")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func CORSMiddleware(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allowed[strings.ToLower(o)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimRight(r.Header.Get("Origin"), "/")
			if origin != "" {
				if _, ok := allowed[strings.ToLower(origin)]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
					w.Header().Set("Access-Control-Allow-Credentials", "true")
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Requested-With")
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func CSRFGuard(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allowed[strings.ToLower(o)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				next.ServeHTTP(w, r)
				return
			}

			if strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
				httpx.Error(w, http.StatusForbidden, "cross-site request ditolak")
				return
			}

			if origin := strings.TrimRight(r.Header.Get("Origin"), "/"); origin != "" {
				if !isOriginAllowed(origin, r.Host, allowed) {
					httpx.Error(w, http.StatusForbidden, "origin tidak diizinkan")
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			if referer := r.Header.Get("Referer"); referer != "" {
				u, err := url.Parse(referer)
				if err != nil {
					httpx.Error(w, http.StatusForbidden, "referer tidak valid")
					return
				}
				refOrigin := fmt.Sprintf("%s://%s", u.Scheme, u.Host)
				if !isOriginAllowed(refOrigin, r.Host, allowed) {
					httpx.Error(w, http.StatusForbidden, "referer tidak diizinkan")
					return
				}
			}

			next.ServeHTTP(w, r)
		})
	}
}

func isOriginAllowed(origin, reqHost string, allowed map[string]struct{}) bool {
	if _, ok := allowed[strings.ToLower(origin)]; ok {
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && strings.EqualFold(u.Host, reqHost)
}
