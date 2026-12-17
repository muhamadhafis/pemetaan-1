package search

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

const (
	indonesiaBBox    = "94.9,-11.1,141.1,6.2"
	publicPhotonURL  = "https://photon.komoot.io"
	publicNominatim  = "https://nominatim.openstreetmap.org"
	geocoderUA       = "PetaPantauIndonesia/1.0 (self-hosted monitoring)"
)

var (
	multiSpaceRe = regexp.MustCompile(`\s+`)
	punctCleanRe = regexp.MustCompile(`[,;/]+`)
	abbrevRules  = []struct {
		re   *regexp.Regexp
		repl string
	}{
		{regexp.MustCompile(`(?i)\b(jl|jln)\.?\s+`), "jalan "},
		{regexp.MustCompile(`(?i)\bgg\.?\s+`), "gang "},
		{regexp.MustCompile(`(?i)\bkec\.?\s+`), "kecamatan "},
		{regexp.MustCompile(`(?i)\bkab\.?\s+`), "kabupaten "},
		{regexp.MustCompile(`(?i)\bkel\.?\s+`), "kelurahan "},
		{regexp.MustCompile(`(?i)\bds\.?\s+`), "desa "},
		{regexp.MustCompile(`(?i)\bperum\.?\s+`), "perumahan "},
	}
	genericPrefixes = map[string]bool{
		"jalan": true, "gang": true, "blok": true, "rt": true, "rw": true,
		"tol": true, "raya": true, "no": true, "nomor": true,
	}
)

type Handler struct {
	pool           *pgxpool.Pool
	queries        *sqlcdb.Queries
	photonURL      string
	onlineFallback bool
	httpClient     *http.Client
}

func NewHandler(pool *pgxpool.Pool, queries *sqlcdb.Queries, photonURL string, onlineFallback bool) *Handler {
	return &Handler{
		pool:           pool,
		queries:        queries,
		photonURL:      strings.TrimRight(photonURL, "/"),
		onlineFallback: onlineFallback,
		httpClient: &http.Client{
			Timeout: 3500 * time.Millisecond,
		},
	}
}

type RegionResult struct {
	Code         string     `json:"code"`
	CodeCompact  string     `json:"code_compact"`
	Level        int16      `json:"level"`
	AdminType    string     `json:"admin_type"`
	Name         string     `json:"name"`
	FullName     string     `json:"full_name"`
	ProvinceCode string     `json:"province_code"`
	RegencyCode  *string    `json:"regency_code"`
	DistrictCode *string    `json:"district_code"`
	CenterLng    float64    `json:"center_lng"`
	CenterLat    float64    `json:"center_lat"`
	BBox         [4]float64 `json:"bbox"`
	Score        float32    `json:"score"`
}

type PlaceResult struct {
	DisplayName   string    `json:"display_name"`
	Name          string    `json:"name"`
	Street        string    `json:"street,omitempty"`
	Locality      string    `json:"locality,omitempty"`
	City          string    `json:"city,omitempty"`
	State         string    `json:"state,omitempty"`
	OSMKey        string    `json:"osm_key,omitempty"`
	OSMValue      string    `json:"osm_value,omitempty"`
	CategoryLabel string    `json:"category_label"`
	Source        string    `json:"source,omitempty"`
	Lng           float64   `json:"lng"`
	Lat           float64   `json:"lat"`
	Extent        []float64 `json:"extent,omitempty"`
}

type regionAnchor struct {
	Code     string
	Name     string
	FullName string
	BBox     [4]float64 // minLng, minLat, maxLng, maxLat (expanded ~2km)
}

func (h *Handler) UnifiedSearch(w http.ResponseWriter, r *http.Request) {
	rawQ := strings.TrimSpace(r.URL.Query().Get("q"))
	if rawQ == "" {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"query":            "",
			"regions":          []RegionResult{},
			"places":           []PlaceResult{},
			"photon_available": true,
		})
		return
	}

	normalizedQ := normalizeIndonesianQuery(rawQ)
	limit := httpx.QueryInt(r, "limit", 10, 1, 30)

	var levelPtr *int16
	if rawLevel := strings.TrimSpace(r.URL.Query().Get("level")); rawLevel != "" {
		if n, err := strconv.Atoi(rawLevel); err == nil && n >= 1 && n <= 4 {
			lv := int16(n)
			levelPtr = &lv
		}
	}

	var provFilter *string
	if rawProv := strings.TrimSpace(r.URL.Query().Get("province_code")); rawProv != "" {
		provFilter = &rawProv
	} else if p, ok := auth.FromContext(r.Context()); ok {
		provFilter = p.ProvinceScope()
	}

	var biasLat, biasLng *float64
	if lat, err1 := strconv.ParseFloat(r.URL.Query().Get("lat"), 64); err1 == nil {
		if lng, err2 := strconv.ParseFloat(r.URL.Query().Get("lng"), 64); err2 == nil {
			biasLat = &lat
			biasLng = &lng
		}
	}

	var (
		regions         = []RegionResult{}
		places          = []PlaceResult{}
		photonAvailable = true
	)

	g, ctx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		rows, err := h.queries.SearchRegions(ctx, sqlcdb.SearchRegionsParams{
			Query:        rawQ,
			Level:        levelPtr,
			ProvinceCode: provFilter,
			ResultLimit:  int32(limit),
		})
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}

		codes := make([]string, len(rows))
		for i, row := range rows {
			codes[i] = row.Code
		}
		bboxes := h.fetchBBoxes(ctx, codes)

		out := make([]RegionResult, 0, len(rows))
		for _, row := range rows {
			bbox := bboxes[row.Code]
			if bbox == ([4]float64{}) {
				bbox = [4]float64{row.CenterLng - 0.05, row.CenterLat - 0.05, row.CenterLng + 0.05, row.CenterLat + 0.05}
			}
			out = append(out, RegionResult{
				Code:         row.Code,
				CodeCompact:  row.CodeCompact,
				Level:        row.Level,
				AdminType:    row.AdminType,
				Name:         row.Name,
				FullName:     row.FullName,
				ProvinceCode: row.ProvinceCode,
				RegencyCode:  row.RegencyCode,
				DistrictCode: row.DistrictCode,
				CenterLng:    row.CenterLng,
				CenterLat:    row.CenterLat,
				BBox:         bbox,
				Score:        row.Score,
			})
		}
		regions = out
		return nil
	})

	g.Go(func() error {
		if len(normalizedQ) < 2 {
			photonAvailable = h.photonURL != "" || h.onlineFallback
			return nil
		}
		found, avail := h.searchPlacesHybrid(ctx, normalizedQ, limit, provFilter, biasLat, biasLng)
		places = found
		photonAvailable = avail
		return nil
	})

	if err := g.Wait(); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal melakukan pencarian wilayah")
		return
	}

	httpx.JSON(w, http.StatusOK, map[string]any{
		"query":            rawQ,
		"regions":          regions,
		"places":           places,
		"photon_available": photonAvailable,
	})
}

// searchPlacesHybrid combines local self-hosted Photon, Wilayah-Assisted BBox extraction
// (fixing Indonesian queries where OSM omits kecamatan/kabupaten names), and optional online fallback.
func (h *Handler) searchPlacesHybrid(
	ctx context.Context,
	normalizedQ string,
	limit int,
	provFilter *string,
	biasLat, biasLng *float64,
) ([]PlaceResult, bool) {
	placeQ, anchor := h.extractRegionAnchor(ctx, normalizedQ, provFilter)

	var (
		collected    []PlaceResult
		overtureHits []PlaceResult
		photonOK     bool
	)

	// 1) Local self-hosted Photon + Local PostgreSQL Overture POIs in parallel
	lg, lCtx := errgroup.WithContext(ctx)
	if h.photonURL != "" {
		lg.Go(func() error {
			ok, localItems := h.queryPhotonWithAnchor(lCtx, h.photonURL, "photon-local", normalizedQ, placeQ, anchor, limit, biasLat, biasLng, 2500*time.Millisecond)
			if ok {
				photonOK = true
				collected = append(collected, localItems...)
			}
			return nil
		})
	}
	if h.pool != nil {
		lg.Go(func() error {
			overtureHits = h.queryOverturePOIs(lCtx, normalizedQ, placeQ, anchor, limit, biasLat, biasLng)
			return nil
		})
	}
	_ = lg.Wait()

	anyOK := photonOK

	// 2) Optional online fallback (Public Photon + Nominatim OSM) when local Photon is offline or yielded no strong hits
	needFallback := h.onlineFallback && (!photonOK || len(collected) == 0 || (anchor != nil && !hasExactTokenHit(collected, placeQ)))
	if needFallback {
		var (
			pubPhotonItems []PlaceResult
			nomItems       []PlaceResult
			pubOK          bool
			nomOK          bool
		)
		fg, fCtx := errgroup.WithContext(ctx)
		fg.Go(func() error {
			ok, items := h.queryPhotonWithAnchor(fCtx, publicPhotonURL, "photon-osm", normalizedQ, placeQ, anchor, limit, biasLat, biasLng, 2500*time.Millisecond)
			pubOK = ok
			pubPhotonItems = items
			return nil
		})
		fg.Go(func() error {
			ok, items := h.queryNominatimWithAnchor(fCtx, normalizedQ, placeQ, anchor, limit, 2500*time.Millisecond)
			nomOK = ok
			nomItems = items
			return nil
		})
		_ = fg.Wait()

		if pubOK || nomOK {
			anyOK = true
		}
		collected = append(collected, nomItems...)
		collected = append(collected, pubPhotonItems...)
	}

	collected = append(collected, overtureHits...)

	if len(collected) == 0 {
		return []PlaceResult{}, anyOK
	}

	ranked := rankAndDedupePlaces(collected, normalizedQ, placeQ, anchor)
	if len(ranked) > limit {
		ranked = ranked[:limit]
	}
	return ranked, anyOK
}

// queryOverturePOIs searches self-hosted Overture Maps Places in geodata.overture_places (<15ms spatial-first + FTS).
func (h *Handler) queryOverturePOIs(
	ctx context.Context,
	fullQ, placeQ string,
	anchor *regionAnchor,
	limit int,
	biasLat, biasLng *float64,
) []PlaceResult {
	qText := strings.TrimSpace(placeQ)
	if qText == "" {
		qText = strings.TrimSpace(fullQ)
	}
	if len(qText) < 2 {
		return nil
	}

	qCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()

	scanRows := func(query string, args ...any) []PlaceResult {
		rows, err := h.pool.Query(qCtx, query, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()

		var out []PlaceResult
		for rows.Next() {
			var (
				name, cat, catLabel, addr, locality, region string
				lng, lat                                    float64
			)
			if err := rows.Scan(&name, &cat, &catLabel, &addr, &locality, &region, &lng, &lat); err != nil {
				continue
			}
			parts := dedupeNonEmpty(name, addr, locality, region)
			out = append(out, PlaceResult{
				DisplayName:   strings.Join(parts, ", "),
				Name:          name,
				Street:        addr,
				Locality:      locality,
				City:          region,
				OSMKey:        "overture",
				OSMValue:      cat,
				CategoryLabel: catLabel,
				Source:        "overture-poi",
				Lng:           lng,
				Lat:           lat,
			})
		}
		return out
	}

	prefix := strings.ToLower(qText)

	// Strategy A: Anchor bbox spatial-first pruning (mis. "indomaret cikunir bekasi selatan")
	if anchor != nil {
		hits := scanRows(`
			SELECT name, category, category_label, address, locality, region,
			       ST_X(geom) AS lng, ST_Y(geom) AS lat
			FROM geodata.overture_places
			WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
			  AND (
			    to_tsvector('simple', search_text) @@ plainto_tsquery('simple', $5)
			    OR name_lower LIKE ($6 || '%')
			  )
			ORDER BY priority_rank ASC, confidence DESC
			LIMIT $7
		`, anchor.BBox[0], anchor.BBox[1], anchor.BBox[2], anchor.BBox[3], qText, prefix, limit)
		if len(hits) > 0 {
			return hits
		}
		// Fallback trigram inside anchor bbox untuk typo / potongan kata tengah
		return scanRows(`
			SELECT name, category, category_label, address, locality, region,
			       ST_X(geom) AS lng, ST_Y(geom) AS lat
			FROM geodata.overture_places
			WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
			  AND name_lower % $5
			ORDER BY similarity(name_lower, $5) DESC, priority_rank ASC, confidence DESC
			LIMIT $6
		`, anchor.BBox[0], anchor.BBox[1], anchor.BBox[2], anchor.BBox[3], prefix, limit)
	}

	// Strategy B: Viewport proximity (~15 km) first when map center is known
	var out []PlaceResult
	if biasLat != nil && biasLng != nil {
		out = scanRows(`
			SELECT name, category, category_label, address, locality, region,
			       ST_X(geom) AS lng, ST_Y(geom) AS lat
			FROM geodata.overture_places
			WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
			  AND (
			    to_tsvector('simple', search_text) @@ plainto_tsquery('simple', $5)
			    OR name_lower LIKE ($6 || '%')
			  )
			ORDER BY priority_rank ASC, confidence DESC, geom <-> ST_SetSRID(ST_MakePoint($7, $8), 4326)
			LIMIT $9
		`, *biasLng-0.14, *biasLat-0.14, *biasLng+0.14, *biasLat+0.14, qText, prefix, *biasLng, *biasLat, limit)
		if len(out) >= limit {
			return out
		}
	}

	// Strategy C: Nationwide Full-Text Search (uses GIN index, fast even on 1M+ rows)
	nat := scanRows(`
		SELECT name, category, category_label, address, locality, region,
		       ST_X(geom) AS lng, ST_Y(geom) AS lat
		FROM geodata.overture_places
		WHERE to_tsvector('simple', search_text) @@ plainto_tsquery('simple', $1)
		ORDER BY priority_rank ASC, confidence DESC
		LIMIT $2
	`, fullQ, limit)
	return append(out, nat...)
}

func (h *Handler) queryPhotonWithAnchor(
	ctx context.Context,
	baseURL, sourceLabel, fullQ, placeQ string,
	anchor *regionAnchor,
	limit int,
	biasLat, biasLng *float64,
	timeout time.Duration,
) (bool, []PlaceResult) {
	pCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var (
		resA, resB, resC []PlaceResult
		okA, okB, okC    bool
	)

	g, gCtx := errgroup.WithContext(pCtx)
	if anchor != nil && placeQ != "" {
		bboxStr := formatBBox(anchor.BBox)
		g.Go(func() error {
			items, err := h.callPhoton(gCtx, baseURL, sourceLabel, placeQ, limit, bboxStr, nil, nil)
			if err == nil {
				okA = true
				resA = items
			}
			return nil
		})
		// Relaxed 2-word street query inside the matched region bbox if placeQ has 3+ words (e.g. "jalan jakarta cikunir" -> "jalan jakarta")
		words := strings.Fields(placeQ)
		if len(words) >= 3 {
			relaxed := strings.Join(words[:2], " ")
			g.Go(func() error {
				items, err := h.callPhoton(gCtx, baseURL, sourceLabel, relaxed, limit, bboxStr, nil, nil)
				if err == nil {
					okC = true
					resC = items
				}
				return nil
			})
		}
	}

	g.Go(func() error {
		items, err := h.callPhoton(gCtx, baseURL, sourceLabel, fullQ, limit, indonesiaBBox, biasLat, biasLng)
		if err == nil {
			okB = true
			resB = items
		}
		return nil
	})
	_ = g.Wait()

	out := make([]PlaceResult, 0, len(resA)+len(resB)+len(resC))
	out = append(out, resA...)
	out = append(out, resC...)
	out = append(out, resB...)
	return okA || okB || okC, out
}

func (h *Handler) queryNominatimWithAnchor(
	ctx context.Context,
	fullQ, placeQ string,
	anchor *regionAnchor,
	limit int,
	timeout time.Duration,
) (bool, []PlaceResult) {
	nCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// Prefer bounded search inside official Kemendagri bbox when anchor matched
	if anchor != nil && placeQ != "" {
		items, err := h.callNominatim(nCtx, placeQ, limit, &anchor.BBox)
		if err == nil && len(items) > 0 {
			return true, items
		}
		words := strings.Fields(placeQ)
		if len(words) >= 3 {
			if items2, err2 := h.callNominatim(nCtx, strings.Join(words[:2], " "), limit, &anchor.BBox); err2 == nil && len(items2) > 0 {
				return true, items2
			}
		}
	}

	items, err := h.callNominatim(nCtx, fullQ, limit, nil)
	if err != nil {
		return false, nil
	}
	return true, items
}

// extractRegionAnchor matches trailing 1-3 words against wilayah.regions (Provinsi/Kab/Kecamatan)
// so compound street+region queries work even when OSM omits kecamatan names.
func (h *Handler) extractRegionAnchor(ctx context.Context, normalizedQ string, provFilter *string) (string, *regionAnchor) {
	tokens := strings.Fields(normalizedQ)
	if len(tokens) < 2 {
		return normalizedQ, nil
	}

	maxSuffix := 3
	if len(tokens)-1 < maxSuffix {
		maxSuffix = len(tokens) - 1
	}

	for n := maxSuffix; n >= 1; n-- {
		remTokens := tokens[:len(tokens)-n]
		if len(remTokens) == 0 {
			continue
		}
		// Never strip region if remaining text is only a generic street prefix like "jalan" or "gang"
		if len(remTokens) == 1 && genericPrefixes[remTokens[0]] {
			continue
		}

		cand := strings.Join(tokens[len(tokens)-n:], " ")
		cleanCand := strings.TrimSpace(cand)
		for _, pfx := range []string{"kecamatan ", "kabupaten ", "kelurahan ", "desa ", "provinsi "} {
			if strings.HasPrefix(cleanCand, pfx) {
				cleanCand = strings.TrimSpace(strings.TrimPrefix(cleanCand, pfx))
				break
			}
		}
		// For 1-word suffix, only anchor on Provinsi/Kabupaten/Kecamatan (level <= 3) to avoid village ambiguity
		maxLevel := 4
		if n == 1 {
			maxLevel = 3
		}

		var a regionAnchor
		var minLng, minLat, maxLng, maxLat float64
		err := h.pool.QueryRow(ctx, `
			SELECT code, name, full_name, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
			FROM wilayah.regions
			WHERE level <= $1
			  AND (name_lower = $2 OR name_lower = 'kota ' || $2 OR name_lower = 'kabupaten ' || $2)
			  AND ($3::varchar IS NULL OR province_code = $3::varchar)
			ORDER BY level ASC
			LIMIT 1
		`, maxLevel, cleanCand, provFilter).Scan(&a.Code, &a.Name, &a.FullName, &minLng, &minLat, &maxLng, &maxLat)
		if err == nil {
			// Expand bbox by ~2km (0.02 deg) so border streets are never missed
			const pad = 0.02
			a.BBox = [4]float64{minLng - pad, minLat - pad, maxLng + pad, maxLat + pad}
			return strings.Join(remTokens, " "), &a
		}
	}

	return normalizedQ, nil
}

func (h *Handler) ReverseGeocode(w http.ResponseWriter, r *http.Request) {
	lat, err1 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lat")), 64)
	lng, err2 := strconv.ParseFloat(strings.TrimSpace(r.URL.Query().Get("lng")), 64)
	if err1 != nil || err2 != nil || lng < 94.0 || lng > 142.0 || lat < -12.0 || lat > 7.0 {
		httpx.Error(w, http.StatusBadRequest, "koordinat lat/lng tidak valid atau di luar wilayah Indonesia")
		return
	}

	var (
		region     *sqlcdb.WilayahReverseGeocodeRow
		streetName string
	)

	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		row, err := h.queries.ReverseGeocode(ctx, sqlcdb.ReverseGeocodeParams{
			Lng:            lng,
			Lat:            lat,
			FallbackMeters: 250,
		})
		if err != nil {
			return err
		}
		region = &row
		return nil
	})

	g.Go(func() error {
		pCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		defer cancel()
		if h.photonURL != "" {
			if place, err := h.reversePhoton(pCtx, h.photonURL, lat, lng); err == nil && place != nil {
				streetName = place.DisplayName
				return nil
			}
		}
		if h.onlineFallback {
			if place, err := h.reversePhoton(pCtx, publicPhotonURL, lat, lng); err == nil && place != nil {
				streetName = place.DisplayName
			}
		}
		return nil
	})

	if err := g.Wait(); err != nil || region == nil {
		httpx.Error(w, http.StatusNotFound, "titik berada di luar cakupan batas wilayah Indonesia")
		return
	}

	inScope := true
	if p, ok := auth.FromContext(r.Context()); ok {
		inScope = p.AllowsRegion(region.ProvinceCode, region.RegencyCode, region.DistrictCode, region.VillageCode)
	}

	httpx.JSON(w, http.StatusOK, map[string]any{
		"region":         region,
		"street_address": streetName,
		"in_scope":       inScope,
	})
}

func (h *Handler) ListChildren(w http.ResponseWriter, r *http.Request) {
	var parent *string
	if raw := strings.TrimSpace(r.URL.Query().Get("parent")); raw != "" {
		parent = &raw
	}
	items, err := h.queries.ListChildRegions(r.Context(), parent)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengambil daftar sub-wilayah")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) GetRegion(w http.ResponseWriter, r *http.Request) {
	code := strings.TrimSpace(chi.URLParam(r, "code"))
	reg, err := h.queries.GetRegionByCode(r.Context(), code)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "wilayah tidak ditemukan")
		return
	}
	httpx.JSON(w, http.StatusOK, reg)
}

func (h *Handler) GetRegionGeoJSON(w http.ResponseWriter, r *http.Request) {
	code := strings.TrimSpace(chi.URLParam(r, "code"))
	raw, err := h.queries.GetRegionGeoJSON(r.Context(), code)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		httpx.Error(w, http.StatusNotFound, "geometri wilayah tidak ditemukan")
		return
	}
	w.Header().Set("Content-Type", "application/geo+json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (h *Handler) fetchBBoxes(ctx context.Context, codes []string) map[string][4]float64 {
	res := make(map[string][4]float64, len(codes))
	rows, err := h.pool.Query(ctx, `
		SELECT code, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
		FROM wilayah.regions
		WHERE code = ANY($1)
	`, codes)
	if err != nil {
		return res
	}
	defer rows.Close()

	for rows.Next() {
		var code string
		var b [4]float64
		if err := rows.Scan(&code, &b[0], &b[1], &b[2], &b[3]); err == nil {
			res[code] = b
		}
	}
	return res
}

type photonResponse struct {
	Features []struct {
		Geometry struct {
			Coordinates []float64 `json:"coordinates"`
		} `json:"geometry"`
		Properties struct {
			Name        string    `json:"name"`
			Street      string    `json:"street"`
			HouseNumber string    `json:"housenumber"`
			Locality    string    `json:"locality"`
			District    string    `json:"district"`
			City        string    `json:"city"`
			County      string    `json:"county"`
			State       string    `json:"state"`
			OSMKey      string    `json:"osm_key"`
			OSMValue    string    `json:"osm_value"`
			Extent      []float64 `json:"extent"`
		} `json:"properties"`
	} `json:"features"`
}

func (h *Handler) callPhoton(
	ctx context.Context,
	baseURL, sourceLabel, q string,
	limit int,
	bbox string,
	lat, lng *float64,
) ([]PlaceResult, error) {
	params := url.Values{}
	params.Set("q", q)
	params.Set("limit", strconv.Itoa(limit))
	if bbox != "" {
		params.Set("bbox", bbox)
	}
	if lat != nil && lng != nil {
		params.Set("lat", fmt.Sprintf("%.6f", *lat))
		params.Set("lon", fmt.Sprintf("%.6f", *lng))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", geocoderUA)

	resp, err := h.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("photon status %d", resp.StatusCode)
	}

	var parsed photonResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	return mapPhotonFeatures(parsed, sourceLabel), nil
}

func (h *Handler) reversePhoton(ctx context.Context, baseURL string, lat, lng float64) (*PlaceResult, error) {
	u := fmt.Sprintf("%s/reverse?lat=%.6f&lon=%.6f&limit=1", baseURL, lat, lng)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", geocoderUA)
	resp, err := h.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("photon reverse status %d", resp.StatusCode)
	}
	var parsed photonResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	mapped := mapPhotonFeatures(parsed, "photon")
	if len(mapped) == 0 {
		return nil, nil
	}
	return &mapped[0], nil
}

type nominatimItem struct {
	Lat         string   `json:"lat"`
	Lon         string   `json:"lon"`
	Name        string   `json:"name"`
	DisplayName string   `json:"display_name"`
	Category    string   `json:"category"`
	Type        string   `json:"type"`
	BoundingBox []string `json:"boundingbox"`
	Address     struct {
		Road          string `json:"road"`
		Neighbourhood string `json:"neighbourhood"`
		Suburb        string `json:"suburb"`
		Village       string `json:"village"`
		CityDistrict  string `json:"city_district"`
		City          string `json:"city"`
		County        string `json:"county"`
		State         string `json:"state"`
	} `json:"address"`
}

func (h *Handler) callNominatim(ctx context.Context, q string, limit int, bbox *[4]float64) ([]PlaceResult, error) {
	params := url.Values{}
	params.Set("q", q)
	params.Set("countrycodes", "id")
	params.Set("format", "jsonv2")
	params.Set("addressdetails", "1")
	params.Set("limit", strconv.Itoa(limit))
	if bbox != nil {
		// Nominatim viewbox format: left(minLng),top(maxLat),right(maxLng),bottom(minLat)
		params.Set("viewbox", fmt.Sprintf("%.5f,%.5f,%.5f,%.5f", bbox[0], bbox[3], bbox[2], bbox[1]))
		params.Set("bounded", "1")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, publicNominatim+"/search?"+params.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", geocoderUA)
	req.Header.Set("Accept-Language", "id,en")

	resp, err := h.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("nominatim status %d", resp.StatusCode)
	}

	var raw []nominatimItem
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}

	out := make([]PlaceResult, 0, len(raw))
	for _, item := range raw {
		lat, err1 := strconv.ParseFloat(item.Lat, 64)
		lng, err2 := strconv.ParseFloat(item.Lon, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		a := item.Address
		locality := firstNonEmpty(a.Suburb, a.Village, a.Neighbourhood, a.CityDistrict)
		city := firstNonEmpty(a.City, a.County)
		primary := firstNonEmpty(item.Name, a.Road, locality, city)
		parts := dedupeNonEmpty(primary, a.Road, a.Suburb, a.Village, a.CityDistrict, city, a.State)

		var extent []float64
		if len(item.BoundingBox) == 4 {
			if sLat, e1 := strconv.ParseFloat(item.BoundingBox[0], 64); e1 == nil {
				if nLat, e2 := strconv.ParseFloat(item.BoundingBox[1], 64); e2 == nil {
					if wLng, e3 := strconv.ParseFloat(item.BoundingBox[2], 64); e3 == nil {
						if eLng, e4 := strconv.ParseFloat(item.BoundingBox[3], 64); e4 == nil {
							extent = []float64{wLng, nLat, eLng, sLat}
						}
					}
				}
			}
		}

		out = append(out, PlaceResult{
			DisplayName:   strings.Join(parts, ", "),
			Name:          primary,
			Street:        a.Road,
			Locality:      locality,
			City:          city,
			State:         a.State,
			OSMKey:        item.Category,
			OSMValue:      item.Type,
			CategoryLabel: classifyIndonesianCategory(item.Category, item.Type, primary),
			Source:        "nominatim-osm",
			Lng:           lng,
			Lat:           lat,
			Extent:        extent,
		})
	}
	return out, nil
}

func mapPhotonFeatures(parsed photonResponse, sourceLabel string) []PlaceResult {
	out := make([]PlaceResult, 0, len(parsed.Features))
	for _, f := range parsed.Features {
		if len(f.Geometry.Coordinates) < 2 {
			continue
		}
		p := f.Properties
		street := strings.TrimSpace(strings.Join(nonEmpty(p.Street, p.HouseNumber), " "))
		city := firstNonEmpty(p.City, p.County)
		locality := firstNonEmpty(p.Locality, p.District)
		primary := firstNonEmpty(p.Name, street, locality, city)
		parts := dedupeNonEmpty(primary, street, p.Locality, p.District, city, p.State)

		out = append(out, PlaceResult{
			DisplayName:   strings.Join(parts, ", "),
			Name:          primary,
			Street:        street,
			Locality:      locality,
			City:          city,
			State:         p.State,
			OSMKey:        p.OSMKey,
			OSMValue:      p.OSMValue,
			CategoryLabel: classifyIndonesianCategory(p.OSMKey, p.OSMValue, primary),
			Source:        sourceLabel,
			Lng:           f.Geometry.Coordinates[0],
			Lat:           f.Geometry.Coordinates[1],
			Extent:        p.Extent,
		})
	}
	return out
}

func normalizeIndonesianQuery(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = punctCleanRe.ReplaceAllString(s, " ")
	s = multiSpaceRe.ReplaceAllString(s, " ")
	for _, rule := range abbrevRules {
		s = rule.re.ReplaceAllString(s, rule.repl)
	}
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(s, " "))
}

func classifyIndonesianCategory(osmKey, osmVal, name string) string {
	k := strings.ToLower(osmKey)
	v := strings.ToLower(osmVal)
	n := strings.ToLower(name)

	switch {
	case v == "motorway_junction" || strings.Contains(n, "gerbang tol"):
		return "Gerbang Tol"
	case v == "motorway" || v == "motorway_link" || strings.Contains(n, "jalan tol"):
		return "Jalan Tol"
	case k == "highway":
		return "Jalan"
	case v == "convenience" || v == "supermarket" || v == "department_store" || strings.Contains(n, "indomaret") || strings.Contains(n, "alfamart"):
		return "Minimarket"
	case v == "school" || v == "university" || v == "college" || v == "kindergarten":
		return "Sekolah / Kampus"
	case v == "hospital" || v == "clinic" || v == "pharmacy" || v == "doctors":
		return "Kesehatan"
	case v == "fuel":
		return "SPBU"
	case v == "place_of_worship":
		return "Tempat Ibadah"
	case k == "railway" || v == "station" || v == "halt" || v == "bus_station":
		return "Stasiun / Terminal"
	case k == "waterway" || v == "river" || v == "canal" || v == "water":
		return "Sungai / Perairan"
	case k == "shop":
		return "Toko"
	case k == "amenity":
		return "Fasilitas Umum"
	default:
		return "Lokasi"
	}
}

func hasExactTokenHit(items []PlaceResult, targetQ string) bool {
	tokens := significantTokens(targetQ)
	if len(tokens) == 0 {
		return len(items) > 0
	}
	for _, it := range items {
		hay := strings.ToLower(it.DisplayName + " " + it.Name)
		matched := 0
		for _, tok := range tokens {
			if strings.Contains(hay, tok) {
				matched++
			}
		}
		if matched == len(tokens) {
			return true
		}
	}
	return false
}

func rankAndDedupePlaces(items []PlaceResult, fullQ, placeQ string, anchor *regionAnchor) []PlaceResult {
	type scored struct {
		item  PlaceResult
		score float64
	}
	allTokens := significantTokens(fullQ)
	placeTokens := significantTokens(placeQ)

	list := make([]scored, 0, len(items))
	for _, it := range items {
		hay := strings.ToLower(it.DisplayName + " " + it.Name + " " + it.Street)
		nameLow := strings.ToLower(it.Name)
		s := 0.0

		for _, tok := range placeTokens {
			if strings.Contains(nameLow, tok) {
				s += 3.0
			} else if strings.Contains(hay, tok) {
				s += 1.8
			}
		}
		for _, tok := range allTokens {
			if strings.Contains(hay, tok) {
				s += 1.0
			}
		}
		if anchor != nil &&
			it.Lng >= anchor.BBox[0] && it.Lng <= anchor.BBox[2] &&
			it.Lat >= anchor.BBox[1] && it.Lat <= anchor.BBox[3] {
			s += 4.0
		}
		// Boost roads when query explicitly asks for "jalan" / "gang"
		if (strings.Contains(fullQ, "jalan") || strings.Contains(fullQ, "gang")) && it.OSMKey == "highway" {
			s += 2.5
		}
		// Slightly prefer Nominatim richer address hierarchy on ties
		if it.Source == "nominatim-osm" {
			s += 0.25
		}
		list = append(list, scored{item: it, score: s})
	}

	sort.SliceStable(list, func(i, j int) bool {
		return list[i].score > list[j].score
	})

	deduped := make([]PlaceResult, 0, len(list))
	for _, cand := range list {
		dup := false
		for _, kept := range deduped {
			if strings.EqualFold(cand.item.Name, kept.Name) && approxDistMeters(cand.item.Lat, cand.item.Lng, kept.Lat, kept.Lng) < 60 {
				dup = true
				break
			}
		}
		if !dup {
			deduped = append(deduped, cand.item)
		}
	}
	return deduped
}

func significantTokens(q string) []string {
	raw := strings.Fields(strings.ToLower(q))
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		if len(t) < 2 || t == "di" || t == "ke" || t == "dan" {
			continue
		}
		out = append(out, t)
	}
	return out
}

func approxDistMeters(lat1, lng1, lat2, lng2 float64) float64 {
	dLat := (lat2 - lat1) * 111320
	dLng := (lng2 - lng1) * 111320 * math.Cos(lat1*math.Pi/180)
	return math.Hypot(dLat, dLng)
}

func formatBBox(b [4]float64) string {
	return fmt.Sprintf("%.5f,%.5f,%.5f,%.5f", b[0], b[1], b[2], b[3])
}

func nonEmpty(vals ...string) []string {
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func dedupeNonEmpty(vals ...string) []string {
	seen := make(map[string]struct{}, len(vals))
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		s := strings.TrimSpace(v)
		if s == "" {
			continue
		}
		key := strings.ToLower(s)
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, s)
	}
	return out
}
