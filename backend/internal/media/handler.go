package media

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"monitoring/backend/internal/auth"
	"monitoring/backend/internal/config"
	"monitoring/backend/internal/db/sqlcdb"
	"monitoring/backend/internal/httpx"
)

const (
	MaxFileSizeBytes  = 5 << 20 // 5 MiB per foto
	MaxFilesPerEntity = 5
)

var allowedMIME = map[string]string{
	"image/webp": ".webp",
	"image/jpeg": ".jpg",
	"image/png":  ".png",
}

type Handler struct {
	pool    *pgxpool.Pool
	queries *sqlcdb.Queries
	s3      *s3.Client
	bucket  string
}

func NewHandler(ctx context.Context, pool *pgxpool.Pool, queries *sqlcdb.Queries, cfg config.Config) (*Handler, error) {
	awsCfg, err := awsconfig.LoadDefaultConfig(ctx,
		awsconfig.WithRegion(cfg.S3Region),
		awsconfig.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(cfg.S3AccessKey, cfg.S3SecretKey, "")),
	)
	if err != nil {
		return nil, err
	}

	client := s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(cfg.S3Endpoint)
		o.UsePathStyle = true
	})

	h := &Handler{
		pool:    pool,
		queries: queries,
		s3:      client,
		bucket:  cfg.S3Bucket,
	}
	return h, nil
}

func (h *Handler) EnsureBucket(ctx context.Context) error {
	_, err := h.s3.CreateBucket(ctx, &s3.CreateBucketInput{
		Bucket: aws.String(h.bucket),
	})
	if err != nil {
		var owned *types.BucketAlreadyOwnedByYou
		var exists *types.BucketAlreadyExists
		if errors.As(err, &owned) || errors.As(err, &exists) || strings.Contains(err.Error(), "BucketAlready") {
			return nil
		}
		return err
	}
	return nil
}

func (h *Handler) Upload(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	r.Body = http.MaxBytesReader(w, r.Body, MaxFileSizeBytes+1<<20)

	if err := r.ParseMultipartForm(MaxFileSizeBytes + 512<<10); err != nil {
		httpx.Error(w, http.StatusBadRequest, "ukuran file terlalu besar (maks 5 MB)")
		return
	}

	entityType := strings.TrimSpace(r.FormValue("entity_type"))
	if entityType != "report" && entityType != "mapped_area" {
		httpx.Error(w, http.StatusBadRequest, "entity_type harus 'report' atau 'mapped_area'")
		return
	}
	entityID, err := httpx.ParseUUID(r.FormValue("entity_id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "entity_id tidak valid")
		return
	}

	if err := h.checkEntityAccess(r.Context(), entityType, entityID, p, true); err != nil {
		status := http.StatusForbidden
		if errors.Is(err, pgx.ErrNoRows) {
			status = http.StatusNotFound
		}
		httpx.Error(w, status, err.Error())
		return
	}

	existingCount, err := h.queries.CountMediaByEntity(r.Context(), sqlcdb.CountMediaByEntityParams{
		EntityType: entityType,
		EntityID:   entityID,
	})
	if err == nil && existingCount >= MaxFilesPerEntity {
		httpx.Error(w, http.StatusBadRequest, fmt.Sprintf("maksimal %d foto per entitas", MaxFilesPerEntity))
		return
	}

	file, _, err := r.FormFile("file")
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "field 'file' wajib disertakan")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, MaxFileSizeBytes+1))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "gagal membaca file")
		return
	}
	if len(data) == 0 || len(data) > MaxFileSizeBytes {
		httpx.Error(w, http.StatusBadRequest, "ukuran foto harus antara 1 byte sampai 5 MB")
		return
	}

	// Validasi magic bytes asli — tidak percaya header Content-Type dari client
	detectedMIME := http.DetectContentType(data)
	ext, ok := allowedMIME[detectedMIME]
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "format foto harus WebP, JPEG, atau PNG")
		return
	}

	mediaID := httpx.NewID()
	now := time.Now().UTC()
	objectKey := fmt.Sprintf("%s/%04d/%02d/%s/%s%s", entityType, now.Year(), int(now.Month()), entityID.String(), mediaID.String(), ext)

	if _, err := h.s3.PutObject(r.Context(), &s3.PutObjectInput{
		Bucket:      aws.String(h.bucket),
		Key:         aws.String(objectKey),
		Body:        bytes.NewReader(data),
		ContentType: aws.String(detectedMIME),
	}); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal mengunggah foto ke SeaweedFS")
		return
	}

	caption := strings.TrimSpace(r.FormValue("caption"))
	if len(caption) > 240 {
		caption = caption[:240]
	}

	created, err := h.queries.CreateMediaFile(r.Context(), sqlcdb.CreateMediaFileParams{
		ID:         mediaID,
		EntityType: entityType,
		EntityID:   entityID,
		ObjectKey:  objectKey,
		MimeType:   detectedMIME,
		SizeBytes:  int32(len(data)),
		Width:      parseOptInt32(r.FormValue("width")),
		Height:     parseOptInt32(r.FormValue("height")),
		ExifLat:    parseOptFloat64(r.FormValue("exif_lat")),
		ExifLng:    parseOptFloat64(r.FormValue("exif_lng")),
		Caption:    caption,
		UploadedBy: p.UserID,
	})
	if err != nil {
		_, _ = h.s3.DeleteObject(r.Context(), &s3.DeleteObjectInput{
			Bucket: aws.String(h.bucket),
			Key:    aws.String(objectKey),
		})
		httpx.Error(w, http.StatusInternalServerError, "gagal menyimpan metadata foto")
		return
	}

	httpx.JSON(w, http.StatusCreated, created)
}

func (h *Handler) Download(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "media id tidak valid")
		return
	}

	mf, err := h.queries.GetMediaFileByID(r.Context(), id)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "foto tidak ditemukan")
		return
	}

	if err := h.checkEntityAccess(r.Context(), mf.EntityType, mf.EntityID, p, false); err != nil {
		httpx.Error(w, http.StatusForbidden, "akses foto ditolak")
		return
	}

	etag := fmt.Sprintf(`"%s"`, mf.ID.String())
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	out, err := h.s3.GetObject(r.Context(), &s3.GetObjectInput{
		Bucket: aws.String(h.bucket),
		Key:    aws.String(mf.ObjectKey),
	})
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "file tidak ditemukan di storage")
		return
	}
	defer out.Body.Close()

	w.Header().Set("Content-Type", mf.MimeType)
	w.Header().Set("Content-Length", strconv.Itoa(int(mf.SizeBytes)))
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, out.Body)
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	p, _ := auth.FromContext(r.Context())
	id, err := httpx.ParseUUID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "media id tidak valid")
		return
	}

	mf, err := h.queries.GetMediaFileByID(r.Context(), id)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "foto tidak ditemukan")
		return
	}

	if !p.IsVerifikator() && mf.UploadedBy != p.UserID {
		httpx.Error(w, http.StatusForbidden, "tidak berhak menghapus foto ini")
		return
	}
	if err := h.checkEntityAccess(r.Context(), mf.EntityType, mf.EntityID, p, true); err != nil {
		httpx.Error(w, http.StatusForbidden, err.Error())
		return
	}

	_, _ = h.s3.DeleteObject(r.Context(), &s3.DeleteObjectInput{
		Bucket: aws.String(h.bucket),
		Key:    aws.String(mf.ObjectKey),
	})
	if err := h.queries.DeleteMediaFile(r.Context(), id); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "gagal menghapus metadata foto")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) checkEntityAccess(ctx context.Context, entityType string, entityID uuid.UUID, p auth.Principal, requireWrite bool) error {
	var (
		ownerID uuid.UUID
		status  string
		prov    string
		reg     *string
		dist    *string
		vill    *string
	)
	var err error
	if entityType == "report" {
		err = h.pool.QueryRow(ctx, `
			SELECT reporter_id, status, province_code, regency_code, district_code, village_code
			FROM app.reports WHERE id = $1
		`, entityID).Scan(&ownerID, &status, &prov, &reg, &dist, &vill)
	} else {
		err = h.pool.QueryRow(ctx, `
			SELECT mapper_id, status, province_code, regency_code, district_code, village_code
			FROM app.mapped_areas WHERE id = $1
		`, entityID).Scan(&ownerID, &status, &prov, &reg, &dist, &vill)
	}
	if err != nil {
		return err
	}
	if !p.AllowsRegion(prov, reg, dist, vill) {
		return errors.New("entitas berada di luar wilayah tugas Anda")
	}
	if requireWrite && !p.IsVerifikator() {
		if ownerID != p.UserID {
			return errors.New("hanya pembuat data yang dapat mengubah lampiran")
		}
		if entityType == "report" && status != "baru" {
			return errors.New("lampiran laporan yang sudah diverifikasi tidak dapat diubah")
		}
		if entityType == "mapped_area" && status != "draft" && status != "revisi" {
			return errors.New("lampiran pemetaan hanya dapat diubah pada status draft/revisi")
		}
	}
	return nil
}

func parseOptInt32(raw string) *int32 {
	if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && n > 0 {
		v := int32(n)
		return &v
	}
	return nil
}

func parseOptFloat64(raw string) *float64 {
	if f, err := strconv.ParseFloat(strings.TrimSpace(raw), 64); err == nil {
		return &f
	}
	return nil
}
