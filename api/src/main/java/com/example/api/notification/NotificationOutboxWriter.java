package com.example.api.notification;

import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

@Component
public class NotificationOutboxWriter {
    private final NotificationOutboxRepository outboxRepository;

    public NotificationOutboxWriter(NotificationOutboxRepository outboxRepository) {
        this.outboxRepository = outboxRepository;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean persistIndependently(NotificationOutbox outbox) {
        return insert(outbox);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public boolean persistInCurrentTransaction(NotificationOutbox outbox) {
        return insert(outbox);
    }

    private boolean insert(NotificationOutbox outbox) {
        int inserted = outboxRepository.insertIfAbsent(
                UUID.randomUUID(),
                outbox.getEventKey(),
                outbox.getType().name(),
                outbox.getAggregateType(),
                outbox.getAggregateId(),
                outbox.getRecipient(),
                outbox.getPayloadJson(),
                outbox.getStatus().name(),
                outbox.getNextAttemptAt(),
                outbox.getLastError()
        );
        return inserted > 0 && outbox.getStatus() != NotificationOutboxStatus.SKIPPED;
    }
}
