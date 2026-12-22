DO $assert$
DECLARE
    expected RECORD;
    actual customer_order%ROWTYPE;
    paid_status TEXT;
    winter CONSTANT UUID := md5('promo-flyway-rehearsal-winter')::uuid;
BEGIN
    FOR expected IN
        SELECT * FROM (VALUES
            (1, true, true, 'PENDING', NULL),
            (2, true, true, 'PROCESSING', NULL),
            (3, true, true, 'CANCELLED', 'PENDING'),
            (4, true, true, 'CANCELLED', 'FAILED'),
            (5, true, false, 'CANCELLED', 'CANCELLED'),
            (6, true, false, 'RECEIVED', NULL),
            (7, false, false, 'PENDING', NULL),
            (8, false, false, 'PAID', NULL),
            (9, false, false, 'PENDING', NULL),
            (10, false, false, 'PENDING', NULL),
            (11, true, false, 'PAID', 'COMPLETED')
        ) v(n, matched, held, order_status, payment_status)
    LOOP
        SELECT * INTO STRICT actual FROM customer_order
        WHERE id = md5('promo-flyway-rehearsal-order-' || expected.n)::uuid;
        IF actual.applied_promo_code_id IS DISTINCT FROM (CASE WHEN expected.matched THEN winter END)
           OR actual.promo_code_hold_active IS DISTINCT FROM expected.held THEN
            RAISE EXCEPTION 'case % has unexpected immutable promo ID or active hold: %, %',
                expected.n, actual.applied_promo_code_id, actual.promo_code_hold_active;
        END IF;
        IF actual.status IS DISTINCT FROM expected.order_status
           OR actual.total_amount IS DISTINCT FROM 9000
           OR actual.total_currency IS DISTINCT FROM 'RUB'
           OR actual.original_subtotal_amount IS DISTINCT FROM 10000
           OR actual.promo_code_discount_amount IS DISTINCT FROM (CASE WHEN expected.n = 7 THEN 0 ELSE 1000 END)
           OR actual.promo_code_redemption_recorded IS DISTINCT FROM (expected.n = 8) THEN
            RAISE EXCEPTION 'case % was incorrectly repriced, restated or counted', expected.n;
        END IF;
        SELECT status INTO paid_status FROM payment WHERE order_id = actual.id;
        IF paid_status IS DISTINCT FROM expected.payment_status THEN
            RAISE EXCEPTION 'case % payment status changed', expected.n;
        END IF;
    END LOOP;

    IF (SELECT count(*) FROM customer_order WHERE promo_code_hold_active) <> 4
       OR (SELECT redemption_count FROM promo_code WHERE id = winter) IS DISTINCT FROM 2 THEN
        RAISE EXCEPTION 'Unexpected active holdings or existing paid redemptions';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM order_checkout_attempt WHERE key_value = 'promo-flyway-rehearsal-key'
                   AND request_hash = 'hash-1' AND order_id = md5('promo-flyway-rehearsal-order-1')::uuid)
       OR NOT EXISTS (SELECT 1 FROM order_checkout_attempt WHERE key_value = 'promo-flyway-rehearsal-unbound'
                      AND request_hash = 'hash-2' AND order_id IS NULL) THEN
        RAISE EXCEPTION 'Checkout idempotency bindings changed';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indexrelid = 'public.idx_customer_order_promo_code_hold'::regclass
          AND i.indisvalid AND pg_get_expr(i.indpred, i.indrelid) = 'promo_code_hold_active'
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'applied_promo_code_id'
    ) THEN
        RAISE EXCEPTION 'Expected valid partial promo hold index not found';
    END IF;
    IF (SELECT count(*) FROM flyway_schema_history WHERE success) <> 44
       OR (SELECT count(*) FROM flyway_schema_history WHERE version = '202612161900' AND success) <> 1 THEN
        RAISE EXCEPTION 'Unexpected successful migration history';
    END IF;
END $assert$;

SELECT count(*) AS synthetic_orders, count(*) FILTER (WHERE promo_code_hold_active) AS active_holds,
       (SELECT redemption_count FROM promo_code WHERE id = md5('promo-flyway-rehearsal-winter')::uuid) AS prior_redemptions
FROM customer_order WHERE customer_id = md5('promo-flyway-rehearsal-customer')::uuid;
SELECT installed_rank, version, success FROM flyway_schema_history ORDER BY installed_rank DESC LIMIT 2;
