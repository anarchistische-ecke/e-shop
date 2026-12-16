ALTER TABLE customer_order
    ADD COLUMN IF NOT EXISTS applied_promo_code_id UUID,
    ADD COLUMN IF NOT EXISTS promo_code_hold_active BOOLEAN NOT NULL DEFAULT FALSE;

WITH normalized_order_codes AS (
    SELECT
        co.id AS order_id,
        BTRIM(UPPER(co.promo_code)) AS normalized_code,
        (co.status IN ('PENDING', 'PROCESSING')
            OR EXISTS (
                SELECT 1
                FROM payment p
                WHERE p.order_id = co.id
                  AND p.status IN ('PENDING', 'FAILED')
            )) AS hold_active
    FROM customer_order co
    WHERE co.applied_cart_discount_type = 'PROMO_CODE'
      AND co.promo_code_redemption_recorded = FALSE
      AND co.promo_code IS NOT NULL
      AND BTRIM(co.promo_code) <> ''
),
matching_promo_codes AS (
    SELECT
        noc.order_id,
        noc.hold_active,
        pc.id AS promo_code_id
    FROM normalized_order_codes noc
    JOIN promo_code pc
        ON BTRIM(UPPER(pc.code)) = noc.normalized_code
),
unique_promo_codes AS (
    SELECT
        order_id,
        hold_active,
        promo_code_id
    FROM (
        SELECT
            mpc.order_id,
            mpc.hold_active,
            mpc.promo_code_id,
            COUNT(*) OVER (PARTITION BY mpc.order_id) AS match_count
        FROM matching_promo_codes mpc
    ) counted
    WHERE match_count = 1
)
UPDATE customer_order co
SET
    applied_promo_code_id = upc.promo_code_id,
    promo_code_hold_active = upc.hold_active
FROM unique_promo_codes upc
WHERE co.id = upc.order_id;

CREATE INDEX IF NOT EXISTS idx_customer_order_promo_code_hold
    ON customer_order(applied_promo_code_id)
    WHERE promo_code_hold_active;
