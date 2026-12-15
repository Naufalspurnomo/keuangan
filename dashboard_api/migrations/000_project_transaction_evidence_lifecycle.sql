BEGIN;

-- Evidence bytes remain immutable. Replacement and removal are represented by
-- append-only lifecycle events so an admin can correct the active attachment
-- without destroying the original audit trail.
DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'project_transaction_evidence_events'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%event_type%'
    LOOP
        EXECUTE format(
            'ALTER TABLE project_transaction_evidence_events DROP CONSTRAINT %I',
            constraint_name
        );
    END LOOP;
END;
$$;

ALTER TABLE project_transaction_evidence_events
    ADD CONSTRAINT project_transaction_evidence_events_event_type_check
    CHECK (event_type IN (
        'evidence.uploaded',
        'evidence.reviewed',
        'evidence.replaced',
        'evidence.removed'
    ));

COMMIT;
