package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/config"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
	"monitoring/backend/internal/media"
	"monitoring/backend/internal/sse"
)

// minimal valid 1x1 PNG bytes for magic-byte upload test
var tinyPNG = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
	0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
	0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
}

func TestEndToEndAPIWorkflow(t *testing.T) {
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		t.Skip("DATABASE_URL not set; skipping live PostGIS+SeaweedFS integration test")
	}

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("connect db: %v", err)
	}
	defer pool.Close()

	cfg := config.Config{
		AppEnv:         "test",
		DatabaseURL:    dbURL,
		S3Endpoint:     envOrDefault("S3_ENDPOINT", "http://127.0.0.1:8333"),
		S3Bucket:       envOrDefault("S3_BUCKET", "monitoring-media"),
		S3AccessKey:    envOrDefault("S3_ACCESS_KEY", "monitoring_dev_key"),
		S3SecretKey:    envOrDefault("S3_SECRET_KEY", "monitoring_dev_secret_change_me"),
		S3Region:       envOrDefault("S3_REGION", "id-local"),
		PhotonURL:      "http://127.0.0.1:19999", // deliberately offline to verify graceful degradation
		CookieSecure:   false,
		SessionTTL:     time.Hour,
		AllowedOrigins: []string{"http://127.0.0.1"},
	}

	queries := sqlcdb.New(pool)
	mediaH, err := media.NewHandler(ctx, pool, queries, cfg)
	if err != nil {
		t.Fatalf("init media handler: %v", err)
	}
	if err := mediaH.EnsureBucket(ctx); err != nil {
		t.Fatalf("ensure bucket: %v", err)
	}
	sseHub := sse.NewHub(dbURL)
	srv := httptest.NewServer(buildRouter(cfg, pool, queries, mediaH, sseHub))
	defer srv.Close()

	// Create temporary test verifikator & categories, cleaned up after test
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	verID := httpx.NewID()
	verUsername := "test_ver_" + suffix
	verHash, _ := auth.HashPassword("TestPass123!")
	_, err = pool.Exec(ctx, `
		INSERT INTO app.users (id, username, email, full_name, password_hash, role, is_active)
		VALUES ($1, $2, $3, 'Test Verifikator', $4, 'verifikator', true)
	`, verID, verUsername, verUsername+"@test.local", verHash)
	if err != nil {
		t.Fatalf("insert test verifikator: %v", err)
	}

	repCatID := httpx.NewID()
	areaCatID := httpx.NewID()
	_, _ = pool.Exec(ctx, `
		INSERT INTO app.categories (id, domain, name, slug, color_hex, icon, is_active, sort_order)
		VALUES
			($1, 'report', 'Test Cat Report', $2, '#dc2626', 'map-pin', true, 1),
			($3, 'mapped_area', 'Test Cat Area', $4, '#16a34a', 'layers', true, 1)
	`, repCatID, "test-rep-"+suffix, areaCatID, "test-area-"+suffix)

	var createdPelaporID, createdReportID, createdAreaID, createdMediaID uuid.UUID
	defer func() {
		if createdMediaID != uuid.Nil {
			_, _ = pool.Exec(ctx, "DELETE FROM app.media_files WHERE id = $1", createdMediaID)
		}
		if createdReportID != uuid.Nil {
			_, _ = pool.Exec(ctx, "DELETE FROM app.reports WHERE id = $1", createdReportID)
		}
		if createdAreaID != uuid.Nil {
			_, _ = pool.Exec(ctx, "DELETE FROM app.mapped_areas WHERE id = $1", createdAreaID)
		}
		_, _ = pool.Exec(ctx, "DELETE FROM app.audit_logs WHERE actor_id IN ($1, $2)", verID, createdPelaporID)
		if createdPelaporID != uuid.Nil {
			_, _ = pool.Exec(ctx, "DELETE FROM app.users WHERE id = $1", createdPelaporID)
		}
		_, _ = pool.Exec(ctx, "DELETE FROM app.users WHERE id = $1", verID)
		_, _ = pool.Exec(ctx, "DELETE FROM app.categories WHERE id IN ($1, $2)", repCatID, areaCatID)
	}()

	verClient := newTestClient(t)
	pelClient := newTestClient(t)

	// 1. Login Verifikator
	resp := doJSON(t, verClient, http.MethodPost, srv.URL+"/api/v1/auth/login", map[string]any{
		"identifier": verUsername,
		"password":   "TestPass123!",
	})
	mustStatus(t, resp, http.StatusOK)

	// 2. Verifikator creates Pelapor scoped strictly to Kota Adm. Jakarta Pusat (31.71)
	pelUsername := "test_pel_" + suffix
	resp = doJSON(t, verClient, http.MethodPost, srv.URL+"/api/v1/admin/users", map[string]any{
		"username":             pelUsername,
		"email":                pelUsername + "@test.local",
		"full_name":            "Pelapor Jakpus",
		"password":             "Pelapor123!",
		"role":                 "pelapor",
		"assigned_region_code": "31.71",
	})
	mustStatus(t, resp, http.StatusCreated)
	var pelUser struct {
		ID                  uuid.UUID `json:"id"`
		AssignedRegionLevel int16     `json:"assigned_region_level"`
	}
	decodeBody(t, resp, &pelUser)
	createdPelaporID = pelUser.ID
	if pelUser.AssignedRegionLevel != 2 {
		t.Fatalf("expected assigned_region_level=2, got %d", pelUser.AssignedRegionLevel)
	}

	// 3. Login Pelapor
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/auth/login", map[string]any{
		"identifier": pelUsername,
		"password":   "Pelapor123!",
	})
	mustStatus(t, resp, http.StatusOK)

	// 4. Unified Search works gracefully even when Photon is unreachable
	resp = doJSON(t, pelClient, http.MethodGet, srv.URL+"/api/v1/search?q=gambir", nil)
	mustStatus(t, resp, http.StatusOK)
	var searchOut struct {
		Regions         []any `json:"regions"`
		PhotonAvailable bool  `json:"photon_available"`
	}
	decodeBody(t, resp, &searchOut)
	if len(searchOut.Regions) == 0 {
		t.Fatal("expected official wilayah regions for 'gambir'")
	}
	if searchOut.PhotonAvailable {
		t.Fatal("expected photon_available=false when Photon port is closed")
	}

	// 5. Pelapor Jakarta Pusat tries to report in Bandung -> MUST be 403 Forbidden
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/reports", map[string]any{
		"category_id": repCatID,
		"title":       "Laporan Luar Wilayah",
		"description": "Seharusnya ditolak karena di Bandung",
		"urgency":     "high",
		"lng":         107.619123,
		"lat":         -6.917464,
	})
	mustStatus(t, resp, http.StatusForbidden)
	resp.Body.Close()

	// 6. Pelapor Jakarta Pusat creates Report at Monas (Gambir, 31.71.01.1001) -> 201 Created
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/reports", map[string]any{
		"category_id": repCatID,
		"title":       "Jalan Berlubang Dekat Monas",
		"description": "Perlu perbaikan segera di sisi selatan",
		"urgency":     "high",
		"lng":         106.827153,
		"lat":         -6.175392,
		"accuracy_m":  4.2,
	})
	mustStatus(t, resp, http.StatusCreated)
	var repOut struct {
		ID           uuid.UUID `json:"id"`
		ProvinceCode string    `json:"province_code"`
		RegencyCode  string    `json:"regency_code"`
		VillageCode  string    `json:"village_code"`
	}
	decodeBody(t, resp, &repOut)
	createdReportID = repOut.ID
	if repOut.ProvinceCode != "31" || repOut.RegencyCode != "31.71" || repOut.VillageCode != "31.71.01.1001" {
		t.Fatalf("unexpected auto-tagged region: %+v", repOut)
	}

	// 7. Upload PNG to SeaweedFS & verify authenticated download + reject fake file
	resp = uploadMultipart(t, pelClient, srv.URL+"/api/v1/media/upload", "report", createdReportID.String(), "bad.png", []byte("not-an-image"))
	mustStatus(t, resp, http.StatusBadRequest)
	resp.Body.Close()

	resp = uploadMultipart(t, pelClient, srv.URL+"/api/v1/media/upload", "report", createdReportID.String(), "foto.png", tinyPNG)
	mustStatus(t, resp, http.StatusCreated)
	var mediaOut struct {
		ID uuid.UUID `json:"id"`
	}
	decodeBody(t, resp, &mediaOut)
	createdMediaID = mediaOut.ID

	dlResp, err := verClient.Get(srv.URL + "/api/v1/media/" + createdMediaID.String())
	if err != nil {
		t.Fatalf("download media: %v", err)
	}
	mustStatus(t, dlResp, http.StatusOK)
	gotBytes, _ := io.ReadAll(dlResp.Body)
	dlResp.Body.Close()
	if !bytes.Equal(gotBytes, tinyPNG) {
		t.Fatalf("downloaded media mismatch: got %d bytes", len(gotBytes))
	}

	// 8. Validate self-intersecting bowtie polygon -> valid=false
	bowtie := map[string]any{
		"type": "Polygon",
		"coordinates": [][][]float64{{
			{106.8260, -6.1750},
			{106.8280, -6.1760},
			{106.8280, -6.1750},
			{106.8260, -6.1760},
			{106.8260, -6.1750},
		}},
	}
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/mapped-areas/validate", map[string]any{
		"geometry": bowtie,
	})
	mustStatus(t, resp, http.StatusOK)
	var valBad struct {
		Valid bool `json:"valid"`
	}
	decodeBody(t, resp, &valBad)
	if valBad.Valid {
		t.Fatal("expected bowtie polygon to be invalid")
	}

	// 9. Create valid ~100m x 100m (~10,000 m²) land parcel near Monas
	validParcel := map[string]any{
		"type": "Polygon",
		"coordinates": [][][]float64{{
			{106.8265, -6.1750},
			{106.8274, -6.1750},
			{106.8274, -6.1759},
			{106.8265, -6.1759},
			{106.8265, -6.1750},
		}},
	}
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/mapped-areas", map[string]any{
		"category_id":    areaCatID,
		"name":           "Bidang Uji Monas",
		"owner_name":     "Pemda DKI",
		"description":    "Diukur dengan patok GPS terkalibrasi",
		"status":         "diajukan",
		"geometry":       validParcel,
		"capture_method": "gps_patok",
		"gps_meta":       map[string]any{"avg_accuracy_m": 2.4, "calibration_duration_s": 18},
	})
	mustStatus(t, resp, http.StatusCreated)
	var areaCreateOut struct {
		Area struct {
			ID         uuid.UUID `json:"id"`
			AreaM2     float64   `json:"area_m2"`
			PerimeterM float64   `json:"perimeter_m"`
		} `json:"area"`
	}
	decodeBody(t, resp, &areaCreateOut)
	createdAreaID = areaCreateOut.Area.ID
	if areaCreateOut.Area.AreaM2 < 8500 || areaCreateOut.Area.AreaM2 > 11500 {
		t.Fatalf("unexpected geodesic area_m2: %.2f (expected ~9900 m²)", areaCreateOut.Area.AreaM2)
	}

	// 10. Validate an overlapping polygon -> overlaps must detect createdAreaID
	overlapping := map[string]any{
		"type": "Polygon",
		"coordinates": [][][]float64{{
			{106.8270, -6.1752},
			{106.8279, -6.1752},
			{106.8279, -6.1761},
			{106.8270, -6.1761},
			{106.8270, -6.1752},
		}},
	}
	resp = doJSON(t, pelClient, http.MethodPost, srv.URL+"/api/v1/mapped-areas/validate", map[string]any{
		"geometry": overlapping,
	})
	mustStatus(t, resp, http.StatusOK)
	var overlapOut struct {
		Valid    bool `json:"valid"`
		Overlaps []struct {
			ID        uuid.UUID `json:"id"`
			OverlapM2 float64   `json:"overlap_m2"`
		} `json:"overlaps"`
	}
	decodeBody(t, resp, &overlapOut)
	if !overlapOut.Valid || len(overlapOut.Overlaps) == 0 || overlapOut.Overlaps[0].OverlapM2 <= 100 {
		t.Fatalf("expected overlap warning >100 m², got %+v", overlapOut)
	}

	// 11. MVT tiles for Jakarta Pusat (z=12, x=3263, y=2118) + Overture POIs tile (z=15, x=26109, y=16943)
	for _, path := range []string{
		"/api/v1/tiles/regions/12/3263/2118",
		"/api/v1/tiles/reports/12/3263/2118",
		"/api/v1/tiles/areas/12/3263/2118",
		"/api/v1/tiles/pois/15/26109/16943",
	} {
		tResp, err := verClient.Get(srv.URL + path)
		if err != nil {
			t.Fatalf("get tile %s: %v", path, err)
		}
		if tResp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 for tile %s, got %d", path, tResp.StatusCode)
		}
		body, _ := io.ReadAll(tResp.Body)
		tResp.Body.Close()
		if len(body) == 0 {
			t.Fatalf("expected non-empty MVT payload for %s", path)
		}
	}

	// 12. Verifikator verifies report & mapped area
	resp = doJSON(t, verClient, http.MethodPost, srv.URL+"/api/v1/reports/"+createdReportID.String()+"/verify", map[string]any{
		"status": "diverifikasi",
		"note":   "Terverifikasi lapangan",
	})
	mustStatus(t, resp, http.StatusOK)
	resp.Body.Close()

	resp = doJSON(t, verClient, http.MethodPost, srv.URL+"/api/v1/mapped-areas/"+createdAreaID.String()+"/verify", map[string]any{
		"status": "terverifikasi",
		"note":   "Batas bidang sesuai",
	})
	mustStatus(t, resp, http.StatusOK)
	resp.Body.Close()

	// 13. Dashboard summary (including live wilayah.dataset_metadata freshness) & Export GeoJSON/CSV
	resp = doJSON(t, verClient, http.MethodGet, srv.URL+"/api/v1/dashboard/summary", nil)
	mustStatus(t, resp, http.StatusOK)
	var dashOut struct {
		DataFreshness struct {
			Wilayah struct {
				ReleaseDate string `json:"release_date"`
				Source      string `json:"source"`
			} `json:"wilayah"`
			Basemap struct {
				Mode string `json:"mode"`
			} `json:"basemap"`
			Geocoder struct {
				Mode string `json:"mode"`
			} `json:"geocoder"`
			Overture struct {
				Enabled    bool   `json:"enabled"`
				ReleaseTag string `json:"release_tag"`
				RowCount   int64  `json:"row_count"`
			} `json:"overture"`
		} `json:"data_freshness"`
	}
	decodeBody(t, resp, &dashOut)
	if dashOut.DataFreshness.Wilayah.ReleaseDate == "" || dashOut.DataFreshness.Basemap.Mode == "" || dashOut.DataFreshness.Geocoder.Mode == "" {
		t.Fatalf("expected populated data_freshness from live DB, got %+v", dashOut.DataFreshness)
	}
	if !dashOut.DataFreshness.Overture.Enabled || dashOut.DataFreshness.Overture.RowCount < 100000 {
		t.Fatalf("expected populated Overture POIs in live DB, got %+v", dashOut.DataFreshness.Overture)
	}

	csvResp, err := verClient.Get(srv.URL + "/api/v1/export/reports?format=csv")
	if err != nil {
		t.Fatalf("export csv: %v", err)
	}
	mustStatus(t, csvResp, http.StatusOK)
	csvBody, _ := io.ReadAll(csvResp.Body)
	csvResp.Body.Close()
	if !strings.Contains(string(csvBody), "Jalan Berlubang Dekat Monas") {
		t.Fatal("expected exported CSV to contain test report")
	}

	geoResp, err := verClient.Get(srv.URL + "/api/v1/export/areas?format=geojson")
	if err != nil {
		t.Fatalf("export geojson: %v", err)
	}
	mustStatus(t, geoResp, http.StatusOK)
	geoBody, _ := io.ReadAll(geoResp.Body)
	geoResp.Body.Close()
	if !strings.Contains(string(geoBody), "Bidang Uji Monas") {
		t.Fatal("expected exported GeoJSON to contain test mapped area")
	}
}

func newTestClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar}
}

func doJSON(t *testing.T, client *http.Client, method, u string, payload any) *http.Response {
	t.Helper()
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, u, body)
	if err != nil {
		t.Fatal(err)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, u, err)
	}
	return resp
}

func uploadMultipart(t *testing.T, client *http.Client, u, entityType, entityID, filename string, data []byte) *http.Response {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("entity_type", entityType)
	_ = mw.WriteField("entity_id", entityID)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write(data)
	_ = mw.Close()

	req, err := http.NewRequest(http.MethodPost, u, &buf)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("upload %s: %v", u, err)
	}
	return resp
}

func mustStatus(t *testing.T, resp *http.Response, want int) {
	t.Helper()
	if resp.StatusCode != want {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected HTTP %d, got %d: %s", want, resp.StatusCode, string(b))
	}
}

func decodeBody(t *testing.T, resp *http.Response, dst any) {
	t.Helper()
	defer resp.Body.Close()
	if err := json.NewDecoder(resp.Body).Decode(dst); err != nil {
		t.Fatalf("decode response json: %v", err)
	}
}

func envOrDefault(k, fb string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return fb
}
