package com.example.api.payment;

import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.repository.PaymentRepository.HeldYooKassaPayment;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.domain.EntityScan;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@ContextConfiguration(classes = HeldYooKassaPaymentRepositoryPostgresTest.Config.class)
@EnabledIfEnvironmentVariable(named = "CMS_PROMO_RECONCILIATION_POSTGRES", matches = "1")
class HeldYooKassaPaymentRepositoryPostgresTest {

    private static final String JDBC_URL =
            "jdbc:postgresql://127.0.0.1:15447/promo_reconciliation_audit";
    private static final String USERNAME = "promo_reconciliation_audit";
    private static final String PASSWORD_ENV = "CMS_PROMO_RECONCILIATION_DB_PASSWORD";

    @Configuration(proxyBeanMethods = false)
    @EntityScan(basePackages = "com.example.payment.domain")
    @EnableJpaRepositories(basePackages = "com.example.payment.repository")
    static class Config {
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
    private PaymentRepository paymentRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private UUID heldOrderId;
    private UUID releasedOrderId;

    @BeforeEach
    void setUp() {
        jdbcTemplate.execute("""
                create table customer_order (
                    id uuid primary key,
                    promo_code_hold_active boolean not null
                )
                """);
        heldOrderId = UUID.randomUUID();
        releasedOrderId = UUID.randomUUID();
        jdbcTemplate.update(
                "insert into customer_order (id, promo_code_hold_active) values (?, ?)",
                heldOrderId, true);
        jdbcTemplate.update(
                "insert into customer_order (id, promo_code_hold_active) values (?, ?)",
                releasedOrderId, false);
    }

    @Test
    void returnsHeldYooKassaPaymentsWithExclusiveCursorAndPageLimit() {
        UUID id1 = UUID.fromString("00000000-0000-0000-0000-000000000001");
        UUID id2 = UUID.fromString("00000000-0000-0000-0000-000000000002");
        UUID id3 = UUID.fromString("00000000-0000-0000-0000-000000000003");
        UUID id4 = UUID.fromString("00000000-0000-0000-0000-000000000004");

        savePayment(id1, heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "provider-1");
        savePayment(id2, heldOrderId, "YOOKASSA", PaymentStatus.FAILED, "provider-2");
        savePayment(id3, heldOrderId, "YOOKASSA", PaymentStatus.CANCELLED, "provider-3");
        savePayment(id4, heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "provider-4");

        List<HeldYooKassaPayment> firstPage =
                paymentRepository.findHeldYooKassaPaymentsAfter(null, PageRequest.of(0, 2));

        assertThat(firstPage)
                .extracting(HeldYooKassaPayment::getId)
                .containsExactly(id1, id2);
        assertThat(firstPage).extracting(HeldYooKassaPayment::getProviderPaymentId)
                .containsExactly("provider-1", "provider-2");

        List<HeldYooKassaPayment> secondPage =
                paymentRepository.findHeldYooKassaPaymentsAfter(id2, PageRequest.of(0, 2));

        assertThat(secondPage)
                .extracting(HeldYooKassaPayment::getId)
                .containsExactly(id3, id4);
        assertThat(secondPage)
                .extracting(HeldYooKassaPayment::getProviderPaymentId)
                .containsExactly("provider-3", "provider-4");
    }

    @Test
    void omitsReleasedOrdersInvalidProviderIdsAndIrrelevantPayments() {
        UUID eligibleId = new UUID(0, 1);
        savePayment(eligibleId, heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "provider-held");
        savePayment(new UUID(0, 2), releasedOrderId, "YOOKASSA", PaymentStatus.PENDING, "released");
        savePayment(new UUID(0, 3), heldOrderId, "CARD", PaymentStatus.PENDING, "card");
        savePayment(new UUID(0, 4), heldOrderId, "YOOKASSA", PaymentStatus.COMPLETED, "completed");
        savePayment(new UUID(0, 5), heldOrderId, "YOOKASSA", PaymentStatus.REFUNDED, "refunded");
        savePayment(new UUID(0, 6), heldOrderId, "YOOKASSA", PaymentStatus.PENDING, null);
        savePayment(new UUID(0, 7), heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "");
        savePayment(new UUID(0, 8), heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "   ");

        assertThat(paymentRepository.findHeldYooKassaPaymentsAfter(null, PageRequest.of(0, 10)))
                .extracting(HeldYooKassaPayment::getId)
                .containsExactly(eligibleId);
    }

    @Test
    void clearingHoldUpdatesQueryExclusion() {
        UUID heldId = UUID.fromString("00000000-0000-0000-0000-000000000040");

        savePayment(heldId, heldOrderId, "YOOKASSA", PaymentStatus.PENDING, "provider-held");

        assertThat(paymentRepository.findHeldYooKassaPaymentsAfter(null, PageRequest.of(0, 10)))
                .extracting(HeldYooKassaPayment::getId)
                .containsExactly(heldId);

        jdbcTemplate.update(
                "update customer_order set promo_code_hold_active = false where id = ?",
                heldOrderId);

        assertThat(paymentRepository.findHeldYooKassaPaymentsAfter(null, PageRequest.of(0, 10)))
                .isEmpty();
    }

    private void savePayment(UUID id, UUID orderId, String method, PaymentStatus status,
                             String providerPaymentId) {
        jdbcTemplate.update("""
                insert into payment (id, order_id, method, status, provider_payment_id,
                                     amount, currency, payment_date, created_at, updated_at)
                values (?, ?, ?, ?, ?, 1000, 'RUB', now(), now(), now())
                """, id, orderId, method, status.name(), providerPaymentId);
    }
}
