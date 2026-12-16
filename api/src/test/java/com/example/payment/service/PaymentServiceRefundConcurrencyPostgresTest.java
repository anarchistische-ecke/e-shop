package com.example.payment.service;

import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.domain.OrderItem;
import com.example.order.repository.OrderRepository;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRefundItemRepository;
import com.example.payment.repository.PaymentRefundRepository;
import com.example.payment.repository.PaymentRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.PersistenceContext;
import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.LocalContainerEntityManagerFactoryBean;
import org.springframework.orm.jpa.vendor.HibernateJpaVendorAdapter;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestTemplate;

import javax.sql.DataSource;
import java.io.IOException;
import java.net.InetAddress;
import java.net.HttpURLConnection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@SpringJUnitConfig(PaymentServiceRefundConcurrencyPostgresTest.Config.class)
@EnabledIfEnvironmentVariable(named = "CMS_REFUND_CONCURRENCY_POSTGRES", matches = "1")
@TestPropertySource(properties = {
        "yookassa.base-url=http://127.0.0.1:1",
        "yookassa.shop-id=fake-only",
        "yookassa.secret-key=fake-only"
})
class PaymentServiceRefundConcurrencyPostgresTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired private PaymentService service;
    @Autowired private PaymentRepository payments;
    @Autowired private PaymentRefundRepository refunds;
    @Autowired private PaymentRefundItemRepository refundItems;
    @Autowired private OrderRepository orders;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private DataSource dataSource;
    @Autowired private MockWebServer provider;
    @Autowired private YooKassaClient yooKassaClient;
    @PersistenceContext private EntityManager entityManager;

    @BeforeEach
    void pointClientAtFakeProvider() {
        ReflectionTestUtils.setField(yooKassaClient, "baseUrl", provider.url("/v3").toString());
    }

    @ParameterizedTest
    @ValueSource(strings = {"pending", "succeeded"})
    void samePaymentRefundsWaitAndCheckTheCommittedRefund(String firstStatus) throws Exception {
        Fixture fixture = seed();
        Attempt attempt = submitOverlappingRefunds(fixture, fixture, firstStatus);

        assertThat(attempt.dispatcher().keys).containsExactly(key(fixture, 1, 6000));
        assertThat(attempt.waited()).as("The second refund waits for the first payment row").isTrue();
        String message = firstStatus.equals("pending") ? "already pending" : "exceeds remaining amount";
        assertThat(attempt.secondFailure()).isInstanceOf(RuntimeException.class).hasMessageContaining(message);
        assertRecorded(fixture, firstStatus, 6000);

        if (firstStatus.equals("succeeded")) {
            Payment completed = service.refundYooKassaPayment(fixture.orderId(), List.of());
            assertThat(attempt.dispatcher().keys).containsExactly(key(fixture, 1, 6000), key(fixture, 2, 4000));
            assertThat(completed.getStatus()).isEqualTo(PaymentStatus.REFUNDED);
            assertThat(orders.findById(fixture.orderId()).orElseThrow().getStatus()).isEqualTo("REFUNDED");
            assertThat(refunds.sumAmountByPaymentIdAndStatus(fixture.paymentId(), "SUCCEEDED")).isEqualTo(10000L);
            assertThat(refundItems.sumQuantityByPaymentIdAndOrderItemIdAndStatus(
                    fixture.paymentId(), fixture.itemId(), "SUCCEEDED")).isEqualTo(2L);
        }
    }

    @Test
    void refundsForDifferentPaymentsCanReachTheProviderTogether() throws Exception {
        Fixture first = seed();
        Fixture second = seed();
        Attempt attempt = submitOverlappingRefunds(first, second, "succeeded");

        assertThat(attempt.waited()).isFalse();
        assertThat(attempt.secondFailure()).isNull();
        assertThat(attempt.dispatcher().keys).containsExactly(key(first, 1, 6000), key(second, 1, 5000));
        assertRecorded(first, "succeeded", 6000);
        assertRecorded(second, "succeeded", 5000);
    }

    private Attempt submitOverlappingRefunds(Fixture first, Fixture second, String firstStatus) throws Exception {
        RefundDispatcher dispatcher = new RefundDispatcher(firstStatus);
        provider.setDispatcher(dispatcher);
        CompletableFuture<Integer> firstPid = new CompletableFuture<>();
        CompletableFuture<Integer> secondPid = new CompletableFuture<>();
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            var firstCall = executor.submit(() -> refund(first, 6000, firstPid));
            if (!dispatcher.firstArrived.await(5, TimeUnit.SECONDS)) {
                if (firstCall.isDone()) {
                    firstCall.get();
                }
                throw new AssertionError("The first request did not reach the fake provider");
            }
            var secondCall = executor.submit(() -> refund(second, 5000, secondPid));
            boolean waited = waitForPaymentLockOrProvider(
                    firstPid.get(5, TimeUnit.SECONDS), secondPid.get(5, TimeUnit.SECONDS), dispatcher);

            dispatcher.releaseFirst.countDown();
            firstCall.get(10, TimeUnit.SECONDS);
            Throwable secondFailure = null;
            try {
                secondCall.get(10, TimeUnit.SECONDS);
            } catch (ExecutionException error) {
                secondFailure = error.getCause();
            }
            return new Attempt(dispatcher, waited, secondFailure);
        } finally {
            dispatcher.releaseFirst.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(15, TimeUnit.SECONDS)).isTrue();
        }
    }

    private boolean waitForPaymentLockOrProvider(int blocking, int waiting, RefundDispatcher dispatcher)
            throws InterruptedException {
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (System.nanoTime() < deadline) {
            if (dispatcher.keys.size() > 1) {
                return false;
            }
            if (Boolean.TRUE.equals(jdbc.queryForObject(
                    "select ? = any(pg_blocking_pids(?))", Boolean.class, blocking, waiting))) {
                return true;
            }
            Thread.sleep(25);
        }
        throw new AssertionError("The contender neither reached the provider nor waited on the first transaction");
    }

    private Payment refund(Fixture fixture, long amount, CompletableFuture<Integer> pid) {
        return transaction().execute(status -> {
            pid.complete(((Number) entityManager.createNativeQuery("select pg_backend_pid()").getSingleResult()).intValue());
            return service.refundYooKassaPayment(fixture.orderId(),
                    List.of(new PaymentService.RefundLineRequest(fixture.itemId(), 1, amount)));
        });
    }

    private void assertRecorded(Fixture fixture, String status, long amount) {
        String expectedStatus = status.toUpperCase(Locale.ROOT);
        assertThat(refunds.findByPaymentIdOrderByCreatedAtDesc(fixture.paymentId())).singleElement().satisfies(refund -> {
            assertThat(refund.getRefundStatus()).isEqualTo(expectedStatus);
            assertThat(refund.getRefundAmount()).usingRecursiveComparison().isEqualTo(Money.of(amount, "RUB"));
        });
        assertThat(refundItems.findByPaymentIdOrderByCreatedAtDesc(fixture.paymentId())).singleElement().satisfies(item -> {
            assertThat(item.getOrderItemId()).isEqualTo(fixture.itemId());
            assertThat(item.getQuantity()).isOne();
            assertThat(item.getRefundAmount()).usingRecursiveComparison().isEqualTo(Money.of(amount, "RUB"));
        });
        assertThat(payments.findById(fixture.paymentId()).orElseThrow().getStatus()).isEqualTo(PaymentStatus.COMPLETED);
    }

    private Fixture seed() {
        return transaction().execute(status -> {
            Order order = new Order(UUID.randomUUID(), "PAID", Money.of(10000, "RUB"));
            OrderItem item = new OrderItem(UUID.randomUUID(), 2, Money.of(5000, "RUB"));
            item.setProductName("Synthetic refund item");
            order.setReceiptEmail("refund-concurrency@example.test");
            order.addItem(item);
            orders.saveAndFlush(order);
            Payment payment = new Payment(order.getId(), Money.of(10000, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);
            payment.setProviderPaymentId("fake-" + UUID.randomUUID());
            payments.saveAndFlush(payment);
            order.setPaymentId(payment.getId());
            return new Fixture(order.getId(), payment.getId(), item.getId(), payment.getProviderPaymentId());
        });
    }

    private TransactionTemplate transaction() {
        return new TransactionTemplate(transactionManager);
    }

    private static String key(Fixture fixture, int sequence, long amount) {
        return "refund-" + fixture.providerId() + "-" + sequence + "-" + amount;
    }

    private record Fixture(UUID orderId, UUID paymentId, UUID itemId, String providerId) {}
    private record Attempt(RefundDispatcher dispatcher, boolean waited, Throwable secondFailure) {}

    private static final class RefundDispatcher extends Dispatcher {
        private final CountDownLatch firstArrived = new CountDownLatch(1);
        private final CountDownLatch releaseFirst = new CountDownLatch(1);
        private final AtomicInteger requests = new AtomicInteger();
        private final List<String> keys = new CopyOnWriteArrayList<>();
        private final String firstStatus;

        private RefundDispatcher(String firstStatus) {
            this.firstStatus = firstStatus;
        }

        @Override
        public MockResponse dispatch(RecordedRequest request) throws InterruptedException {
            if (!"POST".equals(request.getMethod()) || !"/v3/refunds".equals(request.getPath())) {
                return new MockResponse().setResponseCode(404);
            }
            int position = requests.incrementAndGet();
            keys.add(request.getHeader("Idempotence-Key"));
            if (position == 1) {
                firstArrived.countDown();
                if (!releaseFirst.await(12, TimeUnit.SECONDS)) {
                    return new MockResponse().setResponseCode(504);
                }
            }
            try {
                var body = JSON.readTree(request.getBody().readUtf8());
                var response = JSON.createObjectNode();
                response.put("id", "refund-fixture-" + UUID.randomUUID());
                response.put("status", position == 1 ? firstStatus : "succeeded");
                response.set("payment_id", body.path("payment_id"));
                response.set("amount", body.path("amount"));
                return new MockResponse().setHeader("Content-Type", "application/json").setBody(response.toString());
            } catch (JsonProcessingException error) {
                throw new IllegalArgumentException("Invalid refund request JSON", error);
            }
        }
    }

    @Configuration(proxyBeanMethods = false)
    @Import(PaymentService.class)
    @EnableTransactionManagement
    @EnableJpaRepositories(basePackageClasses = {PaymentRepository.class, OrderRepository.class})
    static class Config {
        @Bean
        DataSource dataSource() {
            String password = System.getenv("CMS_REFUND_CONCURRENCY_DB_PASSWORD");
            if (password == null || password.isBlank()) {
                throw new IllegalStateException("CMS_REFUND_CONCURRENCY_DB_PASSWORD is required");
            }
            return new DriverManagerDataSource(
                    "jdbc:postgresql://127.0.0.1:15447/refund_concurrency_audit", "refund_audit", password);
        }

        @Bean
        LocalContainerEntityManagerFactoryBean entityManagerFactory(DataSource dataSource) {
            LocalContainerEntityManagerFactoryBean factory = new LocalContainerEntityManagerFactoryBean();
            factory.setDataSource(dataSource);
            factory.setPackagesToScan("com.example.payment.domain", "com.example.order.domain");
            factory.setJpaVendorAdapter(new HibernateJpaVendorAdapter());
            factory.setJpaPropertyMap(Map.of("hibernate.hbm2ddl.auto", "create-drop"));
            return factory;
        }

        @Bean
        PlatformTransactionManager transactionManager(EntityManagerFactory factory) {
            return new JpaTransactionManager(factory);
        }

        @Bean(destroyMethod = "close")
        MockWebServer provider() throws IOException {
            MockWebServer server = new MockWebServer();
            server.start(InetAddress.getLoopbackAddress(), 0);
            return server;
        }

        @Bean
        YooKassaClient yooKassaClient(MockWebServer provider) {
            SimpleClientHttpRequestFactory http = new SimpleClientHttpRequestFactory() {
                @Override
                protected void prepareConnection(HttpURLConnection connection, String method) throws IOException {
                    var target = connection.getURL();
                    if (!"http".equals(target.getProtocol()) || !provider.getHostName().equals(target.getHost())
                            || target.getPort() != provider.getPort()) {
                        throw new IOException("Refund test HTTP must stay on the fake provider");
                    }
                    super.prepareConnection(connection, method);
                    connection.setInstanceFollowRedirects(false);
                }
            };
            http.setConnectTimeout(2000);
            http.setReadTimeout(15_000);
            return new YooKassaClient(new RestTemplate(http));
        }
    }
}
