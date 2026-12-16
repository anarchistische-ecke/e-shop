package com.example.api.notification;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface NotificationOutboxRepository extends JpaRepository<NotificationOutbox, UUID> {
    boolean existsByEventKey(String eventKey);

    @Modifying(flushAutomatically = true)
    @Query(value = """
            INSERT INTO notification_outbox (
                id, created_at, updated_at, event_key, type, aggregate_type, aggregate_id,
                recipient, payload, status, attempt_count, next_attempt_at, last_error
            )
            VALUES (
                :id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, :eventKey, :type, :aggregateType, :aggregateId,
                :recipient, :payload, :status, 0, :nextAttemptAt, :lastError
            )
            ON CONFLICT (event_key) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("id") UUID id,
                       @Param("eventKey") String eventKey,
                       @Param("type") String type,
                       @Param("aggregateType") String aggregateType,
                       @Param("aggregateId") UUID aggregateId,
                       @Param("recipient") String recipient,
                       @Param("payload") String payload,
                       @Param("status") String status,
                       @Param("nextAttemptAt") OffsetDateTime nextAttemptAt,
                       @Param("lastError") String lastError);

    long countByStatus(NotificationOutboxStatus status);

    @Query("""
            select notification
            from NotificationOutbox notification
            where notification.status in :statuses
              and notification.nextAttemptAt <= :now
              and notification.attemptCount < :maxAttempts
            order by notification.createdAt asc
            """)
    List<NotificationOutbox> findDue(@Param("statuses") Collection<NotificationOutboxStatus> statuses,
                                     @Param("now") OffsetDateTime now,
                                     @Param("maxAttempts") int maxAttempts,
                                     Pageable pageable);
}
