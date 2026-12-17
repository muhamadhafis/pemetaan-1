-- name: InsertAuditLog :exec
INSERT INTO app.audit_logs (entity_type, entity_id, actor_id, action, from_status, to_status, note, diff_json)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);

-- name: ListAuditLogsByEntity :many
SELECT a.id, a.entity_type, a.entity_id, a.actor_id,
       COALESCE(u.full_name, 'Sistem') AS actor_name,
       COALESCE(u.role, '') AS actor_role,
       a.action, a.from_status, a.to_status, a.note, a.diff_json, a.created_at
FROM app.audit_logs a
LEFT JOIN app.users u ON u.id = a.actor_id
WHERE a.entity_type = $1 AND a.entity_id = $2
ORDER BY a.created_at DESC, a.id DESC
LIMIT 100;
