BEGIN;

CREATE TABLE IF NOT EXISTS project_ideal_targets (
    project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    targets JSONB NOT NULL CHECK (jsonb_typeof(targets) = 'object'),
    lock_version INTEGER NOT NULL CHECK (lock_version > 0),
    updated_by JSONB NOT NULL CHECK (jsonb_typeof(updated_by) = 'object'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
