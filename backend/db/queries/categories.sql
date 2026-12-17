-- name: ListCategories :many
SELECT id, domain, name, slug, color_hex, icon, is_active, sort_order, created_at, updated_at
FROM app.categories
WHERE (sqlc.narg(domain)::varchar IS NULL OR domain = sqlc.narg(domain)::varchar)
  AND (sqlc.arg(include_inactive)::boolean OR is_active = true)
ORDER BY domain ASC, sort_order ASC, name ASC;

-- name: GetCategoryByID :one
SELECT id, domain, name, slug, color_hex, icon, is_active, sort_order, created_at, updated_at
FROM app.categories
WHERE id = $1;

-- name: CreateCategory :one
INSERT INTO app.categories (id, domain, name, slug, color_hex, icon, is_active, sort_order)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING id, domain, name, slug, color_hex, icon, is_active, sort_order, created_at, updated_at;

-- name: UpdateCategory :one
UPDATE app.categories
SET name = $2,
    slug = $3,
    color_hex = $4,
    icon = $5,
    is_active = $6,
    sort_order = $7
WHERE id = $1
RETURNING id, domain, name, slug, color_hex, icon, is_active, sort_order, created_at, updated_at;
