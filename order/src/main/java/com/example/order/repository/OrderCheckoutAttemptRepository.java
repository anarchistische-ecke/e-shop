package com.example.order.repository;

import com.example.order.domain.OrderCheckoutAttempt;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Optional;
import java.util.UUID;

public interface OrderCheckoutAttemptRepository extends JpaRepository<OrderCheckoutAttempt, UUID> {
    Optional<OrderCheckoutAttempt> findByKeyValue(String keyValue);

    @Modifying(flushAutomatically = true)
    @Query("""
            delete from OrderCheckoutAttempt attempt
            where attempt.id = :attemptId
              and attempt.requestHash = :requestHash
              and attempt.orderId is null
            """)
    int deleteUnboundAttempt(@Param("attemptId") UUID attemptId, @Param("requestHash") String requestHash);
}
