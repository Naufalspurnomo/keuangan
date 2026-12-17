BEGIN;

-- Destination-independent durable signals. Each workbook owns an independent
-- checkpoint, so an acknowledgement to the historic workbook cannot advance
-- the fresh recap workbook.
CREATE TABLE IF NOT EXISTS financial_sheets_projection_outbox (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_type TEXT NOT NULL CHECK (source_type IN ('bootstrap', 'project', 'finance_export')),
    source_id TEXT NOT NULL CHECK (length(trim(source_id)) > 0),
    source_version TEXT NOT NULL CHECK (length(trim(source_version)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_financial_sheets_projection_outbox_id
    ON financial_sheets_projection_outbox(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_financial_sheets_projection_bootstrap
    ON financial_sheets_projection_outbox(source_type, source_id, source_version)
    WHERE source_type = 'bootstrap';

CREATE TABLE IF NOT EXISTS financial_sheets_projection_checkpoints (
    destination_key TEXT PRIMARY KEY CHECK (length(trim(destination_key)) BETWEEN 1 AND 200),
    workbook_id TEXT NOT NULL CHECK (length(trim(workbook_id)) BETWEEN 1 AND 200),
    last_outbox_id BIGINT NOT NULL DEFAULT 0 CHECK (last_outbox_id >= 0),
    snapshot_sha256 TEXT CHECK (snapshot_sha256 IS NULL OR snapshot_sha256 ~ '^[0-9a-f]{64}$'),
    project_count BIGINT NOT NULL DEFAULT 0 CHECK (project_count >= 0),
    transaction_count BIGINT NOT NULL DEFAULT 0 CHECK (transaction_count >= 0),
    debt_count BIGINT NOT NULL DEFAULT 0 CHECK (debt_count >= 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'syncing', 'synced', 'failed')),
    last_error_code TEXT,
    last_synced_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION enqueue_financial_sheets_projection_change()
RETURNS TRIGGER AS $$
DECLARE
    row_id TEXT;
    row_version TEXT;
    source_kind TEXT;
BEGIN
    IF TG_TABLE_NAME = 'projects' THEN
        row_id := COALESCE(NEW.id, OLD.id)::text;
        row_version := CASE WHEN TG_OP = 'DELETE'
            THEN 'deleted:' || OLD.lock_version::text
            ELSE NEW.lock_version::text END;
        source_kind := 'project';
    ELSE
        row_id := NEW.id::text;
        row_version := NEW.export_key;
        source_kind := 'finance_export';
    END IF;

    INSERT INTO financial_sheets_projection_outbox(source_type, source_id, source_version)
    VALUES (source_kind, row_id, row_version);
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_projects_sheets_projection_insert ON projects;
CREATE TRIGGER trg_projects_sheets_projection_insert
AFTER INSERT ON projects
FOR EACH ROW EXECUTE FUNCTION enqueue_financial_sheets_projection_change();

DROP TRIGGER IF EXISTS trg_projects_sheets_projection_update ON projects;
CREATE TRIGGER trg_projects_sheets_projection_update
AFTER UPDATE ON projects
FOR EACH ROW WHEN (
    OLD.name IS DISTINCT FROM NEW.name
    OR OLD.client_name IS DISTINCT FROM NEW.client_name
    OR OLD.client_company IS DISTINCT FROM NEW.client_company
    OR OLD.issuer_key IS DISTINCT FROM NEW.issuer_key
    OR OLD.wallet IS DISTINCT FROM NEW.wallet
    OR OLD.company IS DISTINCT FROM NEW.company
    OR OLD.status IS DISTINCT FROM NEW.status
    OR OLD.start_date IS DISTINCT FROM NEW.start_date
    OR OLD.completion_date IS DISTINCT FROM NEW.completion_date
    OR OLD.lock_version IS DISTINCT FROM NEW.lock_version
)
EXECUTE FUNCTION enqueue_financial_sheets_projection_change();

DROP TRIGGER IF EXISTS trg_projects_sheets_projection_delete ON projects;
CREATE TRIGGER trg_projects_sheets_projection_delete
AFTER DELETE ON projects
FOR EACH ROW EXECUTE FUNCTION enqueue_financial_sheets_projection_change();

DROP TRIGGER IF EXISTS trg_financial_export_sheets_projection_insert ON financial_export_outbox;
CREATE TRIGGER trg_financial_export_sheets_projection_insert
AFTER INSERT ON financial_export_outbox
FOR EACH ROW EXECUTE FUNCTION enqueue_financial_sheets_projection_change();

-- A new destination must always receive a complete initial snapshot, regardless
-- of whether the canonical export outbox already has acknowledged rows.
INSERT INTO financial_sheets_projection_outbox(source_type, source_id, source_version)
VALUES ('bootstrap', 'all', '1')
ON CONFLICT DO NOTHING;

COMMIT;
