CREATE TABLE classly.reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, course_id)
);
CREATE INDEX reviews_course_idx ON classly.reviews (course_id, created_at DESC);
CREATE TRIGGER reviews_updated BEFORE UPDATE ON classly.reviews FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- One vote per person, so the helpful count cannot be inflated by repeat clicks.
CREATE TABLE classly.review_votes (
    review_id uuid NOT NULL REFERENCES classly.reviews ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (review_id, user_id)
);

-- Rating and enrolment figures are computed from the rows they describe, never stored where they can drift.
CREATE VIEW classly.course_stats AS
SELECT course.id AS course_id,
    COALESCE((SELECT round(avg(rating)::numeric, 1) FROM classly.reviews WHERE course_id = course.id), 0) AS rating_average,
    (SELECT count(*) FROM classly.reviews WHERE course_id = course.id)::integer AS rating_count,
    (SELECT count(*) FROM classly.enrollments WHERE course_id = course.id)::integer AS enrollment_count
FROM classly.courses AS course;

CREATE TABLE classly.coupons (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL CHECK (code <> '' AND code = upper(btrim(code))),
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    instructor_id uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    discount_type text NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
    discount_value numeric(12, 2) NOT NULL,
    max_uses integer CHECK (max_uses >= 1),
    used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    valid_from timestamptz NOT NULL DEFAULT now(),
    valid_until timestamptz NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (code, course_id),
    CHECK ((discount_type = 'percentage' AND discount_value BETWEEN 1 AND 100) OR (discount_type = 'fixed' AND discount_value > 0)),
    CHECK (valid_until > valid_from),
    CHECK (max_uses IS NULL OR used_count <= max_uses)
);
CREATE TRIGGER coupons_updated BEFORE UPDATE ON classly.coupons FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.purchases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE RESTRICT,
    instructor_id uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    amount numeric(12, 2) NOT NULL CHECK (amount >= 0),
    currency text NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD')),
    stripe_payment_intent_id text NOT NULL DEFAULT '',
    stripe_session_id text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'refunded', 'failed')),
    coupon_id uuid REFERENCES classly.coupons ON DELETE SET NULL,
    discount_amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    original_price numeric(12, 2) NOT NULL DEFAULT 0 CHECK (original_price >= 0),
    purchased_at timestamptz NOT NULL DEFAULT now(),
    invoice_number text UNIQUE,
    invoice_status text CHECK (invoice_status IN ('created', 'paid')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, course_id)
);
CREATE INDEX purchases_instructor_idx ON classly.purchases (instructor_id, purchased_at DESC);
CREATE TRIGGER purchases_updated BEFORE UPDATE ON classly.purchases FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- Invoice numbers come from one counter per year, so two purchases cannot be given the same number.
CREATE TABLE classly.invoice_counters (
    year integer PRIMARY KEY,
    last_number integer NOT NULL CHECK (last_number >= 1)
);
CREATE FUNCTION classly.next_invoice_number() RETURNS text LANGUAGE sql AS $$
    INSERT INTO classly.invoice_counters (year, last_number) VALUES (extract(year FROM now())::integer, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = classly.invoice_counters.last_number + 1
    RETURNING 'INV-' || year || '-' || lpad(last_number::text, 5, '0')
$$;

-- Each Stripe event is handled once, however many times Stripe delivers it.
CREATE TABLE classly.stripe_events (
    event_id text PRIMARY KEY,
    type text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE classly.payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    instructor_id uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    amount numeric(12, 2) NOT NULL CHECK (amount > 0),
    currency text NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD')),
    method text NOT NULL CHECK (method IN ('bank_transfer', 'upi', 'paypal')),
    transaction_id text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
    processed_by uuid REFERENCES classly.users ON DELETE SET NULL,
    processed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'pending') = (processed_at IS NULL))
);
CREATE INDEX payouts_instructor_idx ON classly.payouts (instructor_id, created_at DESC);
CREATE TRIGGER payouts_updated BEFORE UPDATE ON classly.payouts FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- Account numbers and UPI or PayPal ids are personal financial data. They are plain text here, as in the original;
-- encrypting them with a key held outside the database is a hardening step still to do.
CREATE TABLE classly.bank_details (
    user_id uuid PRIMARY KEY REFERENCES classly.users ON DELETE CASCADE,
    account_holder_name text NOT NULL CHECK (btrim(account_holder_name) <> ''),
    bank_name text NOT NULL DEFAULT '',
    account_number text NOT NULL DEFAULT '',
    ifsc_code text NOT NULL DEFAULT '',
    upi_id text NOT NULL DEFAULT '',
    paypal_email text NOT NULL DEFAULT '',
    preferred_method text NOT NULL DEFAULT 'bank_transfer' CHECK (preferred_method IN ('bank_transfer', 'upi', 'paypal')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER bank_details_updated BEFORE UPDATE ON classly.bank_details FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();
