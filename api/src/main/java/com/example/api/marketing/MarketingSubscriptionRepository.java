package com.example.api.marketing;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Optional;
import java.util.UUID;

public interface MarketingSubscriptionRepository extends JpaRepository<MarketingSubscription, UUID> {
    @Modifying
    @Query(value = """
            insert into marketing_subscription (id, created_at, updated_at, email, status, consent_version)
            values (:id, current_timestamp, current_timestamp, :email, 'PENDING', :consentVersion)
            on conflict (email) do nothing
            """, nativeQuery = true)
    int insertIfAbsent(@Param("id") UUID id, @Param("email") String email,
                       @Param("consentVersion") String consentVersion);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<MarketingSubscription> findByEmail(String email);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<MarketingSubscription> findByConfirmationTokenHash(String confirmationTokenHash);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<MarketingSubscription> findByUnsubscribeTokenHash(String unsubscribeTokenHash);
}
