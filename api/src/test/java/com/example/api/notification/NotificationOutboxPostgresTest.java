package com.example.api.notification;

import com.example.api.marketing.MarketingSubscription;
import com.example.api.marketing.MarketingSubscriptionRepository;
import com.example.api.marketing.MarketingSubscriptionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.domain.EntityScan;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@ContextConfiguration(classes = NotificationOutboxPostgresTest.Config.class)
@EnabledIfEnvironmentVariable(named = "CMS_NEWSLETTER_POSTGRES_TEST", matches = "1")
@Transactional(propagation = Propagation.NOT_SUPPORTED)
class NotificationOutboxPostgresTest {

    private static final String JDBC_URL =
            "jdbc:postgresql://127.0.0.1:15454/newsletter_outbox_audit";
    private static final String USERNAME = "newsletter_outbox_audit";
    private static final String PASSWORD_ENV = "CMS_NEWSLETTER_DB_PASSWORD";

    @Configuration(proxyBeanMethods = false)
    @EntityScan(basePackageClasses = {NotificationOutbox.class, MarketingSubscription.class})
    @EnableJpaRepositories(basePackageClasses = {NotificationOutboxRepository.class, MarketingSubscriptionRepository.class})
    @Import({NotificationService.class, NotificationOutboxWriter.class, MarketingSubscriptionService.class})
    static class Config {
        @Bean
        ObjectMapper objectMapper() {
            return new ObjectMapper();
        }
    }

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        String password = System.getenv(PASSWORD_ENV);
        if (password == null || password.isBlank()) {
            throw new IllegalStateException(PASSWORD_ENV + " is required for this test");
        }
        registry.add("spring.datasource.url", () -> JDBC_URL);
        registry.add("spring.datasource.username", () -> USERNAME);
        registry.add("spring.datasource.password", () -> password);
        registry.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "create-drop");
        registry.add("spring.flyway.enabled", () -> false);
    }

    @Autowired
    private NotificationService notificationService;

    @Autowired
    private MarketingSubscriptionService subscriptions;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    void bestEffortEnqueueWritesInANewTransactionAfterCommitAndDeduplicates() {
        String eventKey = UUID.randomUUID().toString();
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        Runnable enqueue = () -> assertThat(notificationService.enqueueOnce(
                NotificationType.ORDER_PAID, eventKey, "buyer@example.test", Map.of("orderId", "1"))).isTrue();

        tx.executeWithoutResult(status -> {
            enqueue.run();
            assertThat(count(eventKey)).isZero();
        });
        assertThat(count(eventKey)).isOne();
        assertThat(jdbc.queryForObject("select payload from notification_outbox where event_key = ?",
                String.class, eventKey)).contains("\"orderId\":\"1\"");

        tx.executeWithoutResult(status -> enqueue.run());
        assertThat(count(eventKey)).isOne();
        assertThat(notificationService.enqueueOnce(
                NotificationType.ORDER_PAID, eventKey, "buyer@example.test", Map.of())).isFalse();
    }

    @Test
    void bestEffortEnqueueDoesNotWriteWhenOriginatingTransactionRollsBack() {
        String eventKey = UUID.randomUUID().toString();
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            assertThat(notificationService.enqueueOnce(
                    NotificationType.ORDER_PAID, eventKey, "buyer@example.test", Map.of())).isTrue();
            status.setRollbackOnly();
        });

        assertThat(count(eventKey)).isZero();
    }

    @Test
    void newsletterSubscriptionAndNotificationCommitTogether() {
        String email = UUID.randomUUID() + "@example.test";
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            subscriptions.requestSubscription(email, true, "home_newsletter");
            assertThat(subscriptionCount(email)).isOne();
            assertThat(notificationCount(email)).isOne();
        });

        assertThat(subscriptionCount(email)).isOne();
        assertThat(notificationCount(email)).isOne();
        subscriptions.requestSubscription(email, true, "home_newsletter");
        assertThat(notificationCount(email)).isOne();
    }

    @Test
    void simultaneousFirstRequestsForOneEmailBothSucceedAndCreateOneConfirmation() throws Exception {
        String email = UUID.randomUUID() + "@example.test";
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            List<Future<?>> requests = new TransactionTemplate(transactionManager).execute(status -> {
                jdbc.execute("lock table marketing_subscription in share mode");
                Future<?> first = executor.submit(() -> subscriptions.requestSubscription(email, true, "home_newsletter"));
                Future<?> second = executor.submit(() -> subscriptions.requestSubscription(email, true, "home_newsletter"));

                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                int blocked;
                do {
                    blocked = jdbc.queryForObject("""
                            select count(*) from pg_locks where relation = 'marketing_subscription'::regclass
                              and mode = 'RowExclusiveLock' and not granted
                            """, Integer.class);
                    if (blocked >= 2) {
                        break;
                    }
                    LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(25));
                } while (System.nanoTime() - deadline < 0);
                assertThat(blocked).as("both initial inserts wait for the gate transaction").isGreaterThanOrEqualTo(2);
                return List.of(first, second);
            });

            for (Future<?> request : requests) {
                request.get(10, TimeUnit.SECONDS);
            }
            assertThat(subscriptionCount(email)).isOne();
            assertThat(notificationCount(email)).isOne();
        } finally {
            executor.shutdownNow();
            assertThat(executor.awaitTermination(15, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void newsletterSubscriptionRollsBackIfTheOutboxWriteFails() {
        String email = UUID.randomUUID() + "@example.test";
        assertThatThrownBy(() -> new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            jdbc.execute("alter table notification_outbox add constraint reject_test_recipient check (recipient <> '"
                    + email + "')");
            subscriptions.requestSubscription(email, true, "home_newsletter");
        })).isInstanceOf(DataIntegrityViolationException.class);

        assertThat(subscriptionCount(email)).isZero();
        assertThat(notificationCount(email)).isZero();
    }

    @Test
    void atomicEnqueueRequiresAnActiveTransaction() {
        assertThatThrownBy(() -> notificationService.enqueueOnceInCurrentTransaction(
                NotificationType.MARKETING_CONFIRMATION, UUID.randomUUID().toString(), "marketing_subscription",
                UUID.randomUUID(), "buyer@example.test", Map.of()))
                .isInstanceOf(IllegalTransactionStateException.class);
    }

    private Integer count(String eventKey) {
        return jdbc.queryForObject("select count(*) from notification_outbox where event_key = ?", Integer.class, eventKey);
    }

    private Integer subscriptionCount(String email) {
        return jdbc.queryForObject("select count(*) from marketing_subscription where email = ?", Integer.class, email);
    }

    private Integer notificationCount(String email) {
        return jdbc.queryForObject("select count(*) from notification_outbox where recipient = ?", Integer.class, email);
    }
}
