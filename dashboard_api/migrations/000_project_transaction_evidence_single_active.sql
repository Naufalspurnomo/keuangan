BEGIN;

-- Enforce exactly one current photo per project transaction while retaining
-- immutable historical rows and append-only lifecycle events.
ALTER TABLE project_transaction_evidence
    ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE project_transaction_evidence evidence
SET active = NOT EXISTS (
    SELECT 1
    FROM project_transaction_evidence_events lifecycle
    WHERE lifecycle.evidence_id = evidence.id
      AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
);

UPDATE project_transaction_evidence replacement
SET active = FALSE
WHERE active
  AND EXISTS (
      SELECT 1
      FROM project_transaction_evidence current
      WHERE current.project_id = replacement.project_id
        AND current.ledger_source_key = replacement.ledger_source_key
        AND current.active
        AND (current.created_at, current.id) > (replacement.created_at, replacement.id)
  );

DO $$
BEGIN
    ALTER TABLE project_transaction_evidence
        ADD CONSTRAINT project_transaction_evidence_active_bool_check CHECK (active IN (TRUE, FALSE));
EXCEPTION WHEN duplicate_object THEN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION guard_project_transaction_evidence_active()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.active AND EXISTS (
        SELECT 1 FROM project_transaction_evidence current
        WHERE current.project_id = NEW.project_id
          AND current.ledger_source_key = NEW.ledger_source_key
          AND current.active AND current.id <> NEW.id
    ) THEN
        RAISE EXCEPTION 'one active evidence per transaction';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_project_transaction_evidence_one_active ON project_transaction_evidence;
CREATE TRIGGER trg_project_transaction_evidence_one_active
BEFORE INSERT OR UPDATE OF active, project_id, ledger_source_key ON project_transaction_evidence
FOR EACH ROW EXECUTE FUNCTION guard_project_transaction_evidence_active();

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM project_transaction_evidence
        WHERE active
        GROUP BY project_id, ledger_source_key
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'duplicate active project transaction evidence exists';
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_transaction_evidence_one_active
    ON project_transaction_evidence(project_id, ledger_source_key)
    WHERE active;

CREATE INDEX IF NOT EXISTS idx_project_transaction_evidence_active_source
    ON project_transaction_evidence(project_id, ledger_source_key, active, created_at DESC, id DESC);

COMMIT;
