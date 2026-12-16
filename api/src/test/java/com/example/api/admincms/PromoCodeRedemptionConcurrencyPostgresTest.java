package com.example.api.admincms;

import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.service.PromoCodeRedemptionRecorder;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.PersistenceContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.LocalContainerEntityManagerFactoryBean;
import org.springframework.orm.jpa.vendor.HibernateJpaVendorAdapter;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

@SpringJUnitConfig(PromoCodeRedemptionConcurrencyPostgresTest.Config.class)
@EnabledIfEnvironmentVariable(named = "CMS_PROMO_CONCURRENCY_POSTGRES", matches = "1")
class PromoCodeRedemptionConcurrencyPostgresTest {
    @Autowired private PromoCodeRepository promoCodes;
    @Autowired private OrderRepository orders;
    @Autowired private PromoCodeRedemptionRecorder recorder;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private DataSource dataSource;
    @PersistenceContext private EntityManager entityManager;

    @Test
    void distinctOrdersWithOverlappingSnapshotsBothIncrement() throws Exception {
        String code = createPromo();
        UUID first = createPendingOrder(code);
        UUID second = createPendingOrder(code);

        settleWithOverlappingTransactions(first, second, () ->
                assertThat(promoCodes.findByCodeIgnoreCase(code).orElseThrow().getRedemptionCount()).isZero());

        assertThat(promoCodes.findByCodeIgnoreCase(code).orElseThrow().getRedemptionCount()).isEqualTo(2);
        assertRecorded(first);
        assertRecorded(second);
    }

    @Test
    void overlappingReplayOfSameOrderIncrementsOnlyOnce() throws Exception {
        String code = createPromo();
        UUID orderId = createPendingOrder(code);

        settleWithOverlappingTransactions(orderId, orderId, () -> { });

        assertThat(promoCodes.findByCodeIgnoreCase(code).orElseThrow().getRedemptionCount()).isOne();
        assertRecorded(orderId);
    }

    @Test
    void replayWaitingForOuterSettlementCommitsWithoutAnotherRedemption() throws Exception {
        String code = createPromo();
        UUID orderId = createPendingOrder(code);
        CompletableFuture<Integer> firstPid = new CompletableFuture<>();
        CompletableFuture<Integer> replayPid = new CompletableFuture<>();
        CountDownLatch commitFirst = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<?> first = executor.submit(() -> transaction().executeWithoutResult(status -> {
                Order order = orders.findById(orderId).orElseThrow();
                settle(order);
                firstPid.complete(postgresPid());
                await(commitFirst);
            }));
            int blocking = firstPid.get(10, TimeUnit.SECONDS);
            Future<?> replay = executor.submit(() -> transaction().executeWithoutResult(status -> {
                Order stale = orders.findById(orderId).orElseThrow();
                assertThat(stale.getStatus()).isEqualTo("PENDING");
                assertThat(stale.isPromoCodeRedemptionRecorded()).isFalse();
                replayPid.complete(postgresPid());
                settle(stale);
            }));
            int waiting = replayPid.get(10, TimeUnit.SECONDS);
            assertThat(waiting).isNotEqualTo(blocking);
            assertThat(waitingFor(blocking, waiting)).as("Replay waits on the outer settlement").isTrue();
            commitFirst.countDown();
            first.get(10, TimeUnit.SECONDS);
            replay.get(10, TimeUnit.SECONDS);
        } finally {
            commitFirst.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(15, TimeUnit.SECONDS)).isTrue();
        }

        assertThat(promoCodes.findByCodeIgnoreCase(code).orElseThrow().getRedemptionCount()).isOne();
        assertRecorded(orderId);
    }

    @Test
    void promotionLockWaitsForPendingHoldAndBlocksAtLimit() throws Exception {
        String code = createPromo();
        CompletableFuture<Integer> firstPid = new CompletableFuture<>();
        CompletableFuture<Integer> secondPid = new CompletableFuture<>();
        CountDownLatch commitFirst = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<?> first = executor.submit(() -> transaction().executeWithoutResult(status -> {
                UUID promoId = promoCodes.lockByCodeForPricing(code);
                assertThat(promoId).isNotNull();
                assertThat(promoCodes.isRedemptionLimitReached(promoId)).isFalse();
                createHeldOrder(code, promoId);
                firstPid.complete(postgresPid());
                await(commitFirst);
            }));
            int blocking = firstPid.get(10, TimeUnit.SECONDS);
            Future<?> second = executor.submit(() -> transaction().executeWithoutResult(status -> {
                secondPid.complete(postgresPid());
                UUID promoId = promoCodes.lockByCodeForPricing(code);
                assertThat(promoCodes.isRedemptionLimitReached(promoId)).isTrue();
                assertThat(promoCodes.countActiveHolds(promoId)).isOne();
            }));
            int waiting = secondPid.get(10, TimeUnit.SECONDS);
            assertThat(waitingFor(blocking, waiting)).as("Second lock waits on the first transaction").isTrue();
            commitFirst.countDown();
            first.get(10, TimeUnit.SECONDS);
            second.get(10, TimeUnit.SECONDS);
        } finally {
            commitFirst.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(15, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void settlementAfterRenameConvertsTheCapturedHoldToOneRedemption() {
        String code = createPromo();
        UUID promoId = promoCodes.findByCodeIgnoreCase(code).orElseThrow().getId();
        UUID orderId = createHeldOrder(code, promoId);
        assertThat(promoCodes.countActiveHoldsByPromoCode())
                .filteredOn(count -> count.getPromoCodeId().equals(promoId))
                .singleElement()
                .extracting(PromoCodeRepository.ActiveHoldCount::getActiveHoldCount)
                .isEqualTo(1L);
        String renamed = ("RENAMED-" + UUID.randomUUID()).toUpperCase(Locale.ROOT);
        new JdbcTemplate(dataSource).update("update promo_code set code = ? where id = ?", renamed, promoId);
        transaction().executeWithoutResult(status -> settle(orders.findById(orderId).orElseThrow()));

        assertThat(promoCodes.findByCodeIgnoreCase(renamed).orElseThrow().getRedemptionCount()).isOne();
        assertThat(promoCodes.countActiveHolds(promoId)).isZero();
        assertThat(promoCodes.countActiveHoldsByPromoCode())
                .noneMatch(count -> count.getPromoCodeId().equals(promoId));
        assertThat(orders.findById(orderId).orElseThrow().isPromoCodeHoldActive()).isFalse();
        assertThat(promoCodes.isRedemptionLimitReached(promoId)).isTrue();
    }

    private UUID createHeldOrder(String code, UUID promoId) {
        Order order = new Order(UUID.randomUUID(), "PENDING", Money.of(9_000, "RUB"));
        order.setPromoCode(code.toLowerCase(Locale.ROOT));
        order.setAppliedCartDiscountType("PROMO_CODE");
        order.setAppliedPromoCodeId(promoId);
        order.setPromoCodeHoldActive(true);
        return orders.saveAndFlush(order).getId();
    }

    private int postgresPid() {
        return ((Number) entityManager.createNativeQuery("select pg_backend_pid()").getSingleResult()).intValue();
    }

    private boolean waitingFor(int blocking, int waiting) throws InterruptedException {
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (System.nanoTime() < deadline) {
            Boolean blocked = jdbc.queryForObject(
                    "select ? = any(pg_blocking_pids(?))", Boolean.class, blocking, waiting);
            if (Boolean.TRUE.equals(blocked)) {
                return true;
            }
            Thread.sleep(25);
        }
        return false;
    }

    private void settleWithOverlappingTransactions(UUID first, UUID second, Runnable preload) throws Exception {
        CountDownLatch secondLoaded = new CountDownLatch(1);
        CountDownLatch firstCommitted = new CountDownLatch(1);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<?> retry = executor.submit(() -> transaction().executeWithoutResult(status -> {
                Order stale = orders.findById(second).orElseThrow();
                assertThat(stale.isPromoCodeRedemptionRecorded()).isFalse();
                assertThat(stale.getStatus()).isEqualTo("PENDING");
                preload.run();
                secondLoaded.countDown();
                await(firstCommitted);
                settle(stale);
            }));
            await(secondLoaded);
            transaction().executeWithoutResult(status -> settle(orders.findById(first).orElseThrow()));
            firstCommitted.countDown();
            retry.get(15, TimeUnit.SECONDS);
        } finally {
            firstCommitted.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(15, TimeUnit.SECONDS)).isTrue();
        }
    }

    private String createPromo() {
        PromoCode promo = new PromoCode();
        promo.setCode(("PROMO-" + UUID.randomUUID()).toUpperCase(Locale.ROOT));
        promo.setMaxRedemptions(1);
        return promoCodes.save(promo).getCode();
    }

    private UUID createPendingOrder(String code) {
        Order order = new Order(UUID.randomUUID(), "PENDING", Money.of(9_000, "RUB"));
        order.setPromoCode(code.toLowerCase(Locale.ROOT));
        order.setAppliedCartDiscountType("PROMO_CODE");
        return orders.save(order).getId();
    }

    private void settle(Order order) {
        order.setStatus("PAID");
        orders.save(order);
        recorder.recordPaidOrder(order);
    }

    private void assertRecorded(UUID id) {
        Order order = orders.findById(id).orElseThrow();
        assertThat(order.getStatus()).isEqualTo("PAID");
        assertThat(order.isPromoCodeRedemptionRecorded()).isTrue();
    }

    private TransactionTemplate transaction() {
        return new TransactionTemplate(transactionManager);
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(15, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(error);
        }
    }

    @Configuration(proxyBeanMethods = false)
    @Import(PromoCodeRedemptionService.class)
    @EnableTransactionManagement
    @EnableJpaRepositories(basePackageClasses = {PromoCodeRepository.class, OrderRepository.class})
    static class Config {
        @Bean
        DataSource dataSource() {
            String password = System.getenv("CMS_PROMO_CONCURRENCY_DB_PASSWORD");
            if (password == null || password.isBlank()) {
                throw new IllegalStateException("CMS_PROMO_CONCURRENCY_DB_PASSWORD is required");
            }
            return new DriverManagerDataSource(
                    "jdbc:postgresql://127.0.0.1:15446/promo_redemption_audit", "promo_audit", password);
        }

        @Bean
        LocalContainerEntityManagerFactoryBean entityManagerFactory(DataSource dataSource) {
            LocalContainerEntityManagerFactoryBean factory = new LocalContainerEntityManagerFactoryBean();
            factory.setDataSource(dataSource);
            factory.setPackagesToScan("com.example.api.admincms", "com.example.order.domain");
            factory.setJpaVendorAdapter(new HibernateJpaVendorAdapter());
            factory.setJpaPropertyMap(Map.of("hibernate.hbm2ddl.auto", "create-drop"));
            return factory;
        }

        @Bean
        PlatformTransactionManager transactionManager(EntityManagerFactory factory) {
            return new JpaTransactionManager(factory);
        }

        @Bean
        PaymentRepository paymentRepository() {
            return mock(PaymentRepository.class);
        }
    }
}
