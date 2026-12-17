package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/admin"
	"monitoring/backend/internal/areas"
	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/config"
	"monitoring/backend/internal/dashboard"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/export"
	"monitoring/backend/internal/httpx"
	"monitoring/backend/internal/media"
	"monitoring/backend/internal/reports"
	"monitoring/backend/internal/search"
	"monitoring/backend/internal/sse"
	"monitoring/backend/internal/tiles"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfg, err := config.Load()
	if err != nil {
		slog.Error("invalid config", "err", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		slog.Error("parse database url", "err", err)
		os.Exit(1)
	}
	poolCfg.MaxConns = 25
	poolCfg.MinConns = 2
	poolCfg.MaxConnLifetime = 30 * time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		slog.Error("connect postgres", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := pool.Ping(ctx); err != nil {
		slog.Error("ping postgres", "err", err)
		os.Exit(1)
	}

	queries := sqlcdb.New(pool)

	mediaHandler, err := media.NewHandler(ctx, pool, queries, cfg)
	if err != nil {
		slog.Error("init s3 client", "err", err)
		os.Exit(1)
	}
	if err := mediaHandler.EnsureBucket(ctx); err != nil {
		slog.Warn("ensure seaweedfs bucket failed on startup (will retry on upload)", "err", err)
	}

	sseHub := sse.NewHub(cfg.DatabaseURL)
	go sseHub.Run(ctx)

	router := buildRouter(cfg, pool, queries, mediaHandler, sseHub)

	srv := &http.Server{
		Addr:              ":" + cfg.APIPort,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		slog.Info("monitoring API started", "port", cfg.APIPort, "env", cfg.AppEnv)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http server failed", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	slog.Info("shutting down gracefully...")
	shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutCtx)
}

func buildRouter(
	cfg config.Config,
	pool *pgxpool.Pool,
	queries *sqlcdb.Queries,
	mediaHandler *media.Handler,
	sseHub *sse.Hub,
) http.Handler {
	r := chi.NewRouter()
	r.Use(chimw.RealIP)
	r.Use(chimw.RequestID)
	r.Use(chimw.Recoverer)
	r.Use(auth.CORSMiddleware(cfg.AllowedOrigins))
	r.Use(auth.CSRFGuard(cfg.AllowedOrigins))

	authH := auth.NewHandler(queries, cfg)
	adminH := admin.NewHandler(queries)
	searchH := search.NewHandler(pool, queries, cfg.PhotonURL, cfg.SearchOnlineFallback)
	reportH := reports.NewHandler(pool, queries)
	areaH := areas.NewHandler(pool, queries)
	tileH := tiles.NewHandler(pool)
	dashH := dashboard.NewHandler(pool, cfg)
	exportH := export.NewHandler(pool)

	r.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := pool.Ping(r.Context()); err != nil {
			httpx.Error(w, http.StatusServiceUnavailable, "database unavailable")
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	r.Route("/api/v1", func(api chi.Router) {
		// Auth publik (hanya login & logout)
		api.Post("/auth/login", authH.Login)
		api.Post("/auth/logout", authH.Logout)

		// Semua endpoint internal wajib login
		api.Group(func(priv chi.Router) {
			priv.Use(auth.RequireAuth(queries))

			priv.Get("/auth/me", authH.Me)
			priv.Get("/auth/check", authH.Check)

			// Master kategori (baca untuk semua user terautentikasi)
			priv.Get("/categories", adminH.ListCategories)

			// Unified Search (Wilayah Resmi + Photon Jalan/POI) & Batas Wilayah
			priv.Get("/search", searchH.UnifiedSearch)
			priv.Get("/geocode/reverse", searchH.ReverseGeocode)
			priv.Get("/wilayah/children", searchH.ListChildren)
			priv.Get("/wilayah/{code}", searchH.GetRegion)
			priv.Get("/wilayah/{code}/geojson", searchH.GetRegionGeoJSON)

			// Vector Tiles (MVT) dinamis terfilter RBAC + layer POI Overture Maps
			priv.Get("/tiles/regions/{z}/{x}/{y}", tileH.RegionsTile)
			priv.Get("/tiles/reports/{z}/{x}/{y}", tileH.ReportsTile)
			priv.Get("/tiles/areas/{z}/{x}/{y}", tileH.AreasTile)
			priv.Get("/tiles/pois/{z}/{x}/{y}", tileH.POIsTile)

			// Modul Pelaporan
			priv.Get("/reports", reportH.List)
			priv.Post("/reports", reportH.Create)
			priv.Get("/reports/{id}", reportH.Get)
			priv.Patch("/reports/{id}", reportH.Update)

			// Modul Pemetaan Wilayah / Tanah (GPS Realtime + Validasi PostGIS)
			priv.Post("/mapped-areas/validate", areaH.ValidateGeometry)
			priv.Get("/mapped-areas", areaH.List)
			priv.Post("/mapped-areas", areaH.Create)
			priv.Get("/mapped-areas/{id}", areaH.Get)
			priv.Patch("/mapped-areas/{id}", areaH.Update)

			// Media Privat (SeaweedFS S3)
			priv.Post("/media/upload", mediaHandler.Upload)
			priv.Get("/media/{id}", mediaHandler.Download)
			priv.Delete("/media/{id}", mediaHandler.Delete)

			// Dashboard, SSE Realtime, & Export
			priv.Get("/dashboard/summary", dashH.Summary)
			priv.Get("/events", sseHub.ServeHTTP)
			priv.Get("/export/reports", exportH.Reports)
			priv.Get("/export/areas", exportH.Areas)

			// Endpoint khusus Verifikator (Admin & Verifikasi)
			priv.Group(func(ver chi.Router) {
				ver.Use(auth.RequireVerifikator)

				ver.Post("/reports/{id}/verify", reportH.Verify)
				ver.Post("/mapped-areas/{id}/verify", areaH.Verify)

				ver.Get("/admin/users", adminH.ListUsers)
				ver.Post("/admin/users", adminH.CreateUser)
				ver.Patch("/admin/users/{id}", adminH.UpdateUser)
				ver.Post("/admin/users/{id}/reset-password", adminH.ResetPassword)

				ver.Post("/admin/categories", adminH.CreateCategory)
				ver.Patch("/admin/categories/{id}", adminH.UpdateCategory)
			})
		})
	})

	return r
}
