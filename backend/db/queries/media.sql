-- name: CreateMediaFile :one
INSERT INTO app.media_files (
    id, entity_type, entity_id, object_key, mime_type, size_bytes,
    width, height, exif_lat, exif_lng, caption, uploaded_by
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
)
RETURNING id, entity_type, entity_id, object_key, mime_type, size_bytes, width, height, exif_lat, exif_lng, caption, uploaded_by, created_at;

-- name: GetMediaFileByID :one
SELECT id, entity_type, entity_id, object_key, mime_type, size_bytes, width, height, exif_lat, exif_lng, caption, uploaded_by, created_at
FROM app.media_files
WHERE id = $1;

-- name: ListMediaByEntity :many
SELECT id, entity_type, entity_id, object_key, mime_type, size_bytes, width, height, exif_lat, exif_lng, caption, uploaded_by, created_at
FROM app.media_files
WHERE entity_type = $1 AND entity_id = $2
ORDER BY created_at ASC;

-- name: CountMediaByEntity :one
SELECT count(*)::integer AS total
FROM app.media_files
WHERE entity_type = $1 AND entity_id = $2;

-- name: DeleteMediaFile :exec
DELETE FROM app.media_files
WHERE id = $1;
