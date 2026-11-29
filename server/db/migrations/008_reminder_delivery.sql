CREATE TABLE classly.due_date_reminders (
    lecture_id uuid NOT NULL REFERENCES classly.lectures ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    due_at timestamptz NOT NULL,
    PRIMARY KEY (lecture_id, user_id, due_at)
);

-- Pad short sequence numbers without truncating longer ones.
CREATE OR REPLACE FUNCTION classly.next_invoice_number() RETURNS text LANGUAGE sql AS $$
    INSERT INTO classly.invoice_counters (year, last_number) VALUES (extract(year FROM now())::integer, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = classly.invoice_counters.last_number + 1
    RETURNING 'INV-' || year || '-' || lpad(last_number::text, greatest(5, length(last_number::text)), '0')
$$;
