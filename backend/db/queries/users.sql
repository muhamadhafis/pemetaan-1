-- name: CreateUser :one
INSERT INTO app.users (
    id, username, email, full_name, password_hash, role,
    assigned_region_code, assigned_region_level, is_active
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9
)
RETURNING id, username, email, full_name, role, assigned_region_code, assigned_region_level, is_active, last_login_at, created_at, updated_at;

-- name: GetUserByUsernameOrEmail :one
SELECT id, username, email, full_name, password_hash, role, assigned_region_code, assigned_region_level, is_active, last_login_at, created_at, updated_at
FROM app.users
WHERE lower(username) = lower($1) OR lower(email) = lower($1)
LIMIT 1;

-- name: GetUserByID :one
SELECT id, username, email, full_name, role, assigned_region_code, assigned_region_level, is_active, last_login_at, created_at, updated_at
FROM app.users
WHERE id = $1;

-- name: ListUsers :many
SELECT u.id, u.username, u.email, u.full_name, u.role,
       u.assigned_region_code, u.assigned_region_level,
       r.full_name AS assigned_region_name,
       u.is_active, u.last_login_at, u.created_at, u.updated_at
FROM app.users u
LEFT JOIN wilayah.regions r ON r.code = u.assigned_region_code
ORDER BY u.created_at DESC;

-- name: UpdateUser :one
UPDATE app.users
SET full_name = $2,
    email = $3,
    role = $4,
    assigned_region_code = $5,
    assigned_region_level = $6,
    is_active = $7
WHERE id = $1
RETURNING id, username, email, full_name, role, assigned_region_code, assigned_region_level, is_active, last_login_at, created_at, updated_at;

-- name: UpdateUserPassword :exec
UPDATE app.users
SET password_hash = $2
WHERE id = $1;

-- name: TouchUserLastLogin :exec
UPDATE app.users
SET last_login_at = now()
WHERE id = $1;

-- name: CreateSession :exec
INSERT INTO app.sessions (token_hash, user_id, expires_at, ip_address, user_agent)
VALUES ($1, $2, $3, sqlc.narg(ip_address)::inet, $4);

-- name: GetActiveSessionWithUser :one
SELECT s.token_hash, s.expires_at,
       u.id, u.username, u.email, u.full_name, u.role,
       u.assigned_region_code, u.assigned_region_level, u.is_active,
       r.full_name AS assigned_region_name
FROM app.sessions s
JOIN app.users u ON u.id = s.user_id
LEFT JOIN wilayah.regions r ON r.code = u.assigned_region_code
WHERE s.token_hash = $1
  AND s.revoked_at IS NULL
  AND s.expires_at > now()
  AND u.is_active = true
LIMIT 1;

-- name: RevokeSession :exec
UPDATE app.sessions
SET revoked_at = now()
WHERE token_hash = $1;

-- name: RevokeAllUserSessions :exec
UPDATE app.sessions
SET revoked_at = now()
WHERE user_id = $1 AND revoked_at IS NULL;
