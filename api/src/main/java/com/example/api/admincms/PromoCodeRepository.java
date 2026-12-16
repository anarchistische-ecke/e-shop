package com.example.api.admincms;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface PromoCodeRepository extends JpaRepository<PromoCode, UUID> {
    Optional<PromoCode> findByCodeIgnoreCase(String code);

    @Query(nativeQuery = true, value = """
            SELECT id
            FROM promo_code
            WHERE upper(trim(code)) = upper(trim(:code))
            FOR NO KEY UPDATE
            """)
    UUID lockByCodeForPricing(@Param("code") String code);

    @Query(nativeQuery = true, value = """
            SELECT id
            FROM promo_code
            WHERE id = :promoCodeId
            FOR NO KEY UPDATE
            """)
    UUID lockForAdmin(@Param("promoCodeId") UUID promoCodeId);

    @Query(nativeQuery = true, value = """
            SELECT COALESCE((
                SELECT p.max_redemptions IS NOT NULL
                       AND p.max_redemptions <= p.redemption_count
                           + (SELECT count(*) FROM customer_order o
                              WHERE o.applied_promo_code_id = p.id
                                AND o.promo_code_hold_active = true)
                FROM promo_code p
                WHERE p.id = :promoCodeId
            ), true)
            """)
    boolean isRedemptionLimitReached(@Param("promoCodeId") UUID promoCodeId);

    @Query(nativeQuery = true, value = """
            SELECT count(*)
            FROM customer_order
            WHERE applied_promo_code_id = :promoCodeId
              AND promo_code_hold_active = true
            """)
    long countActiveHolds(@Param("promoCodeId") UUID promoCodeId);

    @Query(nativeQuery = true, value = """
            SELECT applied_promo_code_id AS "promoCodeId", count(*) AS "activeHoldCount"
            FROM customer_order
            WHERE promo_code_hold_active = true
              AND applied_promo_code_id IS NOT NULL
            GROUP BY applied_promo_code_id
            """)
    List<ActiveHoldCount> countActiveHoldsByPromoCode();

    interface ActiveHoldCount {
        UUID getPromoCodeId();

        long getActiveHoldCount();
    }

    @Modifying(flushAutomatically = true)
    @Query(nativeQuery = true, value = """
            WITH matching_promo AS MATERIALIZED (
                SELECT candidate.id
                FROM promo_code candidate
                JOIN customer_order snapshot ON snapshot.id = :orderId
                WHERE candidate.id = COALESCE(snapshot.applied_promo_code_id,
                        (SELECT p.id FROM promo_code p WHERE upper(trim(p.code)) = upper(trim(:code))))
                FOR KEY SHARE OF candidate
            ),
            claimed_order AS (
                UPDATE customer_order
                SET promo_code_redemption_recorded = true,
                    promo_code_hold_active = false,
                    updated_at = clock_timestamp()
                WHERE id = :orderId
                  AND NOT promo_code_redemption_recorded
                  AND applied_cart_discount_type = 'PROMO_CODE'
                  AND (applied_promo_code_id = (SELECT id FROM matching_promo)
                       OR (applied_promo_code_id IS NULL
                           AND upper(trim(promo_code)) = upper(trim(:code))))
                  AND EXISTS (SELECT 1 FROM matching_promo)
                RETURNING id
            )
            UPDATE promo_code
            SET redemption_count = redemption_count + 1,
                updated_at = clock_timestamp()
            WHERE id = (SELECT id FROM matching_promo)
              AND EXISTS (SELECT 1 FROM claimed_order)
            """)
    int recordOrderRedemption(@Param("orderId") UUID orderId, @Param("code") String code);
}
