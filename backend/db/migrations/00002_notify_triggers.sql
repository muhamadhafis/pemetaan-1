-- +goose Up
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION app.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
-- +goose StatementEnd

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON app.users
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TRIGGER trg_categories_updated_at
    BEFORE UPDATE ON app.categories
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TRIGGER trg_mapped_areas_updated_at
    BEFORE UPDATE ON app.mapped_areas
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TRIGGER trg_reports_updated_at
    BEFORE UPDATE ON app.reports
    FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION app.notify_monitoring_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_entity text;
    v_code   text;
    v_payload jsonb;
BEGIN
    IF TG_TABLE_NAME = 'reports' THEN
        v_entity := 'report';
        v_code := NEW.report_code;
    ELSE
        v_entity := 'mapped_area';
        v_code := NEW.area_code;
    END IF;

    v_payload := jsonb_build_object(
        'entity', v_entity,
        'action', lower(TG_OP),
        'id', NEW.id,
        'code', v_code,
        'status', NEW.status,
        'province_code', NEW.province_code,
        'regency_code', NEW.regency_code,
        'district_code', NEW.district_code,
        'village_code', NEW.village_code,
        'at', now()
    );

    PERFORM pg_notify('monitoring_events', v_payload::text);
    RETURN NEW;
END;
$$;
-- +goose StatementEnd

CREATE TRIGGER trg_reports_notify
    AFTER INSERT OR UPDATE OF status, category_id, urgency, geom ON app.reports
    FOR EACH ROW EXECUTE FUNCTION app.notify_monitoring_event();

CREATE TRIGGER trg_mapped_areas_notify
    AFTER INSERT OR UPDATE OF status, category_id, geom ON app.mapped_areas
    FOR EACH ROW EXECUTE FUNCTION app.notify_monitoring_event();

-- +goose Down
DROP TRIGGER IF EXISTS trg_mapped_areas_notify ON app.mapped_areas;
DROP TRIGGER IF EXISTS trg_reports_notify ON app.reports;
DROP FUNCTION IF EXISTS app.notify_monitoring_event();
DROP TRIGGER IF EXISTS trg_reports_updated_at ON app.reports;
DROP TRIGGER IF EXISTS trg_mapped_areas_updated_at ON app.mapped_areas;
DROP TRIGGER IF EXISTS trg_categories_updated_at ON app.categories;
DROP TRIGGER IF EXISTS trg_users_updated_at ON app.users;
DROP FUNCTION IF EXISTS app.set_updated_at();
