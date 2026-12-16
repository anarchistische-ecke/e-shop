package com.example.api.order;

import com.example.order.domain.OrderCheckoutAttempt;
import com.example.order.repository.OrderCheckoutAttemptRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.domain.EntityScan;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.boot.test.autoconfigure.orm.jpa.TestEntityManager;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@ContextConfiguration(classes = OrderCheckoutAttemptRepositoryPostgresTest.Config.class)
@EnabledIfEnvironmentVariable(named = "CMS_CHECKOUT_ATTEMPT_POSTGRES", matches = "1")
class OrderCheckoutAttemptRepositoryPostgresTest {

    private static final String JDBC_URL =
            "jdbc:postgresql://127.0.0.1:15448/checkout_attempt_audit";
    private static final String USERNAME = "checkout_audit";
    private static final String PASSWORD_ENV = "CMS_CHECKOUT_ATTEMPT_DB_PASSWORD";

    @Configuration(proxyBeanMethods = false)
    @EntityScan(basePackageClasses = OrderCheckoutAttempt.class)
    @EnableJpaRepositories(basePackageClasses = OrderCheckoutAttemptRepository.class)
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
    private OrderCheckoutAttemptRepository repository;

    @Autowired
    private TestEntityManager entityManager;

    @Test
    void deleteUnboundAttemptRequiresHashAndLeavesReinsertedKey() {
        String key = "key-" + UUID.randomUUID();
        OrderCheckoutAttempt attempt =
                repository.saveAndFlush(new OrderCheckoutAttempt(key, "hash-1"));

        assertThat(repository.deleteUnboundAttempt(attempt.getId(), "wrong-hash")).isZero();
        assertThat(repository.findById(attempt.getId())).isPresent();

        assertThat(repository.deleteUnboundAttempt(attempt.getId(), "hash-1")).isOne();
        assertThat(repository.findByKeyValue(key)).isEmpty();

        OrderCheckoutAttempt reinserted =
                repository.saveAndFlush(new OrderCheckoutAttempt(key, "hash-1"));

        assertThat(repository.deleteUnboundAttempt(attempt.getId(), "hash-1")).isZero();
        assertThat(reinserted.getId()).isNotEqualTo(attempt.getId());
        assertThat(repository.findByKeyValue(key))
                .hasValueSatisfying(found -> assertThat(found.getId()).isEqualTo(reinserted.getId()));
    }

    @Test
    void deleteUnboundAttemptFlushesPendingBindingBeforeDeleting() {
        String key = "key-" + UUID.randomUUID();
        OrderCheckoutAttempt attempt =
                repository.saveAndFlush(new OrderCheckoutAttempt(key, "hash-1"));
        UUID orderId = UUID.randomUUID();

        attempt.setOrderId(orderId);

        assertThat(repository.deleteUnboundAttempt(attempt.getId(), "hash-1")).isZero();
        entityManager.clear();
        assertThat(repository.findById(attempt.getId()))
                .hasValueSatisfying(found -> assertThat(found.getOrderId()).isEqualTo(orderId));
    }
}
