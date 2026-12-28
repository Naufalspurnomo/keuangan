-- Quotations stay editable and issued invoices can be corrected in place.
-- Applied last by the project-document schema gate; safe to repeat.
BEGIN;

-- Set by the repository for the one invoice it is editing, for one transaction.
CREATE OR REPLACE FUNCTION hollawall_document_edit_target() RETURNS UUID AS $$
DECLARE
    raw_target TEXT;
BEGIN
    raw_target := current_setting('hollawall.document_edit_target', TRUE);
    IF raw_target IS NULL OR raw_target !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        RETURN NULL;
    END IF;
    RETURN raw_target::UUID;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION prevent_project_document_mutation() RETURNS TRIGGER AS $$
DECLARE
    old_stable JSONB;
    new_stable JSONB;
BEGIN
    IF OLD.status = 'issued' AND NEW.status = 'issued'
       AND OLD.document_type = 'invoice'
       AND OLD.id = hollawall_document_edit_target() THEN
        -- Editing an issued invoice keeps its identity and official number, so
        -- receipts stay attached to it.
        old_stable := to_jsonb(OLD) - ARRAY[
            'issue_date', 'due_date', 'valid_until', 'document_discount_amount',
            'document_discount_percent', 'tax_percent', 'notes', 'payment_terms',
            'prepared_by', 'client_signatory', 'project_image_url',
            'immutable_snapshot', 'snapshot_sha256', 'renderer_version',
            'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        new_stable := to_jsonb(NEW) - ARRAY[
            'issue_date', 'due_date', 'valid_until', 'document_discount_amount',
            'document_discount_percent', 'tax_percent', 'notes', 'payment_terms',
            'prepared_by', 'client_signatory', 'project_image_url',
            'immutable_snapshot', 'snapshot_sha256', 'renderer_version',
            'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        IF new_stable IS DISTINCT FROM old_stable THEN
            RAISE EXCEPTION 'invalid issued invoice edit';
        END IF;
    ELSIF OLD.status = 'draft' AND NEW.status = 'draft' THEN
        old_stable := to_jsonb(OLD) - ARRAY[
            'issue_date', 'due_date', 'valid_until', 'document_discount_amount',
            'document_discount_percent', 'tax_percent', 'notes', 'payment_terms',
            'prepared_by', 'client_signatory', 'project_image_url',
            'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        new_stable := to_jsonb(NEW) - ARRAY[
            'issue_date', 'due_date', 'valid_until', 'document_discount_amount',
            'document_discount_percent', 'tax_percent', 'notes', 'payment_terms',
            'prepared_by', 'client_signatory', 'project_image_url',
            'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        IF new_stable IS DISTINCT FROM old_stable THEN
            RAISE EXCEPTION 'invalid draft project document mutation';
        END IF;
    ELSIF OLD.status = 'draft' AND NEW.status = 'issued' THEN
        old_stable := to_jsonb(OLD) - ARRAY[
            'status', 'official_number', 'immutable_snapshot', 'snapshot_sha256',
            'renderer_version', 'issued_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        new_stable := to_jsonb(NEW) - ARRAY[
            'status', 'official_number', 'immutable_snapshot', 'snapshot_sha256',
            'renderer_version', 'issued_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        IF new_stable IS DISTINCT FROM old_stable THEN
            RAISE EXCEPTION 'invalid draft to issued mutation';
        END IF;
    ELSIF OLD.status = 'issued' AND NEW.status = 'void' THEN
        old_stable := to_jsonb(OLD) - ARRAY[
            'status', 'void_reason', 'voided_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        new_stable := to_jsonb(NEW) - ARRAY[
            'status', 'void_reason', 'voided_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        IF new_stable IS DISTINCT FROM old_stable THEN
            RAISE EXCEPTION 'invalid issued to void mutation';
        END IF;
    ELSIF OLD.status = 'issued' AND NEW.status = 'superseded' THEN
        old_stable := to_jsonb(OLD) - ARRAY[
            'status', 'superseded_by_id', 'superseded_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        new_stable := to_jsonb(NEW) - ARRAY[
            'status', 'superseded_by_id', 'superseded_at', 'lock_version', 'updated_by', 'updated_at'
        ]::TEXT[];
        IF new_stable IS DISTINCT FROM old_stable THEN
            RAISE EXCEPTION 'invalid issued to superseded mutation';
        END IF;
    ELSIF OLD.status IN ('void', 'superseded') THEN
        RAISE EXCEPTION 'terminal project document is immutable';
    ELSE
        RAISE EXCEPTION 'invalid project document transition % to %', OLD.status, NEW.status;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_project_document_artifact_mutation() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM project_documents
        WHERE id = OLD.document_id AND project_id = hollawall_project_hard_delete_target()
    ) THEN
        RETURN OLD;
    END IF;
    IF TG_OP = 'DELETE' AND OLD.document_id = hollawall_document_edit_target() THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'project document artifacts are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_non_draft_document_child_mutation() RETURNS TRIGGER AS $$
DECLARE
    owner_id UUID;
    owner_status TEXT;
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM project_documents
        WHERE id = OLD.document_id AND project_id = hollawall_project_hard_delete_target()
    ) THEN
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
        RAISE EXCEPTION 'project document children cannot change owner';
    END IF;
    owner_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
    SELECT status INTO owner_status FROM project_documents WHERE id = owner_id FOR UPDATE;
    IF owner_status IS NULL THEN
        RAISE EXCEPTION 'project document owner is missing';
    END IF;
    IF owner_status <> 'draft'
       AND owner_id IS DISTINCT FROM hollawall_document_edit_target() THEN
        RAISE EXCEPTION 'issued project document children are immutable';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guard_project_quotation_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.version <> OLD.version
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
       OR NEW.revision_of_id IS DISTINCT FROM OLD.revision_of_id THEN
        RAISE EXCEPTION 'quotation identity is immutable; create a revision';
    END IF;

    -- The owner keeps editing one quotation: a sent or accepted row returns to
    -- draft. The repository records the previous state in the event trail.
    IF OLD.status IN ('sent', 'accepted') AND NEW.status = 'draft'
       AND NEW.lock_version = OLD.lock_version + 1 THEN
        NEW.updated_at := NOW();
        RETURN NEW;
    END IF;

    IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'sent', 'revised') THEN
        RAISE EXCEPTION 'draft quotation transition is not allowed';
    ELSIF OLD.status = 'sent' AND NEW.status NOT IN ('sent', 'revised', 'rejected', 'accepted') THEN
        RAISE EXCEPTION 'sent quotation transition is not allowed';
    ELSIF OLD.status IN ('rejected', 'revised') THEN
        RAISE EXCEPTION 'decided quotation is immutable';
    ELSIF OLD.status = 'accepted' THEN
        RAISE EXCEPTION 'accepted quotation is immutable';
    END IF;

    IF OLD.status = 'sent' AND (
        NEW.sent_at IS DISTINCT FROM OLD.sent_at
        OR NEW.canva_url IS DISTINCT FROM OLD.canva_url
        OR NEW.amount IS DISTINCT FROM OLD.amount
        OR NEW.template_key IS DISTINCT FROM OLD.template_key
        OR NEW.subject IS DISTINCT FROM OLD.subject
        OR NEW.recipient_name IS DISTINCT FROM OLD.recipient_name
        OR NEW.recipient_company IS DISTINCT FROM OLD.recipient_company
        OR NEW.recipient_address IS DISTINCT FROM OLD.recipient_address
        OR NEW.recipient_contact IS DISTINCT FROM OLD.recipient_contact
        OR NEW.project_name IS DISTINCT FROM OLD.project_name
        OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
        OR NEW.project_image_url IS DISTINCT FROM OLD.project_image_url
        OR NEW.lines IS DISTINCT FROM OLD.lines
        OR NEW.discount_mode IS DISTINCT FROM OLD.discount_mode
        OR NEW.discount_value IS DISTINCT FROM OLD.discount_value
        OR NEW.tax_percent IS DISTINCT FROM OLD.tax_percent
        OR NEW.deposit_percent IS DISTINCT FROM OLD.deposit_percent
        OR NEW.payment_terms IS DISTINCT FROM OLD.payment_terms
        OR NEW.content_notes IS DISTINCT FROM OLD.content_notes
    ) THEN
        RAISE EXCEPTION 'sent quotation commercial terms are immutable; create a revision';
    END IF;

    IF OLD.status = 'sent' AND NEW.status = 'accepted' AND (
        OLD.lines = '[]'::jsonb
        OR NEW.accepted_snapshot IS NULL
        OR NEW.sales_order_id IS NULL
        OR NEW.dp_invoice_id IS NULL
        OR NEW.installment_schedule = '[]'::jsonb
    ) THEN
        RAISE EXCEPTION 'Deal requires structured immutable artifacts';
    END IF;

    IF NEW.lock_version <> OLD.lock_version + 1 THEN
        RAISE EXCEPTION 'quotation lock_version must increment by one';
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

COMMIT;
