BEGIN;
DO $seed$
BEGIN
    IF (SELECT count(*) FROM flyway_schema_history WHERE success) <> 43
       OR NOT EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '202607290900' AND success) THEN
        RAISE EXCEPTION 'The full previous release did not migrate';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'customer_order'
                 AND column_name IN ('applied_promo_code_id', 'promo_code_hold_active')) THEN
        RAISE EXCEPTION 'Promo hold columns already exist before the release migration';
    END IF;
END $seed$;

INSERT INTO customer(id, first_name, last_name, street, city, postal_code, country, email)
VALUES (md5('promo-flyway-rehearsal-customer')::uuid, 'Rehearsal', 'Customer',
        '1 Fixture Street', 'Fixture', '12345', 'RU', 'flyway-fixture@example.invalid');

INSERT INTO promo_code(id, code, status, discount_percent, threshold_amount, max_redemptions, redemption_count)
VALUES (md5('promo-flyway-rehearsal-winter')::uuid, 'WINTER', 'ACTIVE', 10, 5000, 3, 2);
INSERT INTO promo_code(code, status) VALUES ('Ambiguous', 'ACTIVE'), ('AMBIGUOUS', 'ACTIVE');

WITH fixtures(n, order_status, promo_code, discount_type, recorded) AS (
    VALUES (1, 'PENDING', ' winter ', 'PROMO_CODE', false),
           (2, 'PROCESSING', 'WINTER', 'PROMO_CODE', false),
           (3, 'CANCELLED', 'WINTER', 'PROMO_CODE', false),
           (4, 'CANCELLED', 'WINTER', 'PROMO_CODE', false),
           (5, 'CANCELLED', 'WINTER', 'PROMO_CODE', false),
           (6, 'RECEIVED', 'WINTER', 'PROMO_CODE', false),
           (7, 'PENDING', 'WINTER', 'CART_THRESHOLD', false),
           (8, 'PAID', 'WINTER', 'PROMO_CODE', true),
           (9, 'PENDING', 'ambiguous', 'PROMO_CODE', false),
           (10, 'PENDING', 'NOPE', 'PROMO_CODE', false),
           (11, 'PAID', 'WINTER', 'PROMO_CODE', false)
)
INSERT INTO customer_order(id, customer_id, status, total_amount, total_currency,
                           original_subtotal_amount, original_subtotal_currency,
                           promo_code_discount_amount, promo_code_discount_currency,
                           promo_code, applied_cart_discount_type, promo_code_redemption_recorded)
SELECT md5('promo-flyway-rehearsal-order-' || n)::uuid,
       md5('promo-flyway-rehearsal-customer')::uuid, order_status, 9000, 'RUB', 10000, 'RUB',
       CASE WHEN discount_type = 'PROMO_CODE' THEN 1000 ELSE 0 END, 'RUB',
       promo_code, discount_type, recorded
FROM fixtures;

INSERT INTO payment(order_id, amount, currency, method, status)
SELECT md5('promo-flyway-rehearsal-order-' || n)::uuid, 9000, 'RUB', 'YOOKASSA', payment_status
FROM (VALUES (3, 'PENDING'), (4, 'FAILED'), (5, 'CANCELLED'), (11, 'COMPLETED')) v(n, payment_status);

INSERT INTO order_checkout_attempt(key_value, request_hash, order_id)
VALUES ('promo-flyway-rehearsal-key', 'hash-1', md5('promo-flyway-rehearsal-order-1')::uuid),
       ('promo-flyway-rehearsal-unbound', 'hash-2', NULL);

SELECT 'seeded_orders', count(*) FROM customer_order
WHERE customer_id = md5('promo-flyway-rehearsal-customer')::uuid;
COMMIT;
