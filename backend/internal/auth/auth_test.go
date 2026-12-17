package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPasswordHashAndVerify(t *testing.T) {
	hash, err := HashPassword("Rahasia123!")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	if !VerifyPassword("Rahasia123!", hash) {
		t.Fatal("expected valid password to verify")
	}
	if VerifyPassword("SalahPassword!", hash) {
		t.Fatal("expected wrong password to fail verification")
	}
	if _, err := HashPassword("short"); err == nil {
		t.Fatal("expected short password (<8) to be rejected")
	}
}

func TestRateLimiter(t *testing.T) {
	rl := NewRateLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		if !rl.Allow("127.0.0.1|user") {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	if rl.Allow("127.0.0.1|user") {
		t.Fatal("4th attempt should be rate limited")
	}
	rl.Reset("127.0.0.1|user")
	if !rl.Allow("127.0.0.1|user") {
		t.Fatal("attempt after reset should be allowed")
	}
}

func TestRegionalRBAC(t *testing.T) {
	reg := "31.71"
	dist := "31.71.01"
	vill := "31.71.01.1001"
	otherReg := "32.73"

	ver := Principal{Role: "verifikator"}
	if !ver.AllowsRegion("32", &otherReg, nil, nil) {
		t.Fatal("verifikator must have nationwide access")
	}

	lvl2 := int16(2)
	pelaporJakpus := Principal{
		Role:                "pelapor",
		AssignedRegionCode:  &reg,
		AssignedRegionLevel: &lvl2,
	}
	if !pelaporJakpus.AllowsRegion("31", &reg, &dist, &vill) {
		t.Fatal("pelapor Jakarta Pusat should access Gambir (31.71.01.1001)")
	}
	if pelaporJakpus.AllowsRegion("32", &otherReg, nil, nil) {
		t.Fatal("pelapor Jakarta Pusat must NOT access Bandung (32.73)")
	}
	if pelaporJakpus.AllowsRegion("31", nil, nil, nil) {
		t.Fatal("pelapor level 2 must fail-closed when target regency_code is nil")
	}

	cond, args, next := pelaporJakpus.ScopeSQL("rp", 3)
	if cond != "rp.regency_code = $3" || len(args) != 1 || args[0] != "31.71" || next != 4 {
		t.Fatalf("unexpected ScopeSQL: cond=%q args=%v next=%d", cond, args, next)
	}
}

func TestCSRFGuard(t *testing.T) {
	guard := CSRFGuard([]string{"http://localhost:5173", "http://127.0.0.1:5173"})
	handler := guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	cases := []struct {
		name         string
		method       string
		host         string
		origin       string
		secFetchSite string
		wantStatus   int
	}{
		{
			name:         "same-origin cloudflare quick tunnel allowed",
			method:       http.MethodPost,
			host:         "demo-app.trycloudflare.com",
			origin:       "https://demo-app.trycloudflare.com",
			secFetchSite: "same-origin",
			wantStatus:   http.StatusOK,
		},
		{
			name:         "same-origin localhost allowed",
			method:       http.MethodPost,
			host:         "localhost:5173",
			origin:       "http://localhost:5173",
			secFetchSite: "same-origin",
			wantStatus:   http.StatusOK,
		},
		{
			name:       "cross-site origin rejected",
			method:     http.MethodPost,
			host:       "demo-app.trycloudflare.com",
			origin:     "https://evil.example.com",
			wantStatus: http.StatusForbidden,
		},
		{
			name:         "sec-fetch-site cross-site rejected",
			method:       http.MethodPost,
			host:         "demo-app.trycloudflare.com",
			origin:       "https://demo-app.trycloudflare.com",
			secFetchSite: "cross-site",
			wantStatus:   http.StatusForbidden,
		},
		{
			name:       "safe GET request allowed",
			method:     http.MethodGet,
			host:       "demo-app.trycloudflare.com",
			origin:     "https://evil.example.com",
			wantStatus: http.StatusOK,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "/api/v1/auth/login", nil)
			req.Host = tc.host
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if tc.secFetchSite != "" {
				req.Header.Set("Sec-Fetch-Site", tc.secFetchSite)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("got status %d, want %d (body=%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}
		})
	}
}
