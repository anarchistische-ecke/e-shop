package com.example.payment.service;

import com.example.api.admincms.PromoCode;
import com.example.api.admincms.PromoCodeRedemptionService;
import com.example.api.admincms.PromoCodeRepository;
import com.example.common.domain.Money;
import com.example.customer.repository.CustomerRepository;
import com.example.order.domain.Order;
import com.example.order.domain.OrderItem;
import com.example.order.repository.OrderRepository;
import com.example.order.service.OrderService;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRefundItemRepository;
import com.example.payment.repository.PaymentRefundRepository;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.repository.SavedPaymentMethodRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.net.InetAddress;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class PaymentServicePromoRedemptionTest {
    private static final String PROVIDER_ID = "test-payment";
    private static final String CODE = "SYNTHETIC";
    private static final String EMAIL = "buyer@example.test";
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final PaymentRepository paymentRepository = mock(PaymentRepository.class);
    private final OrderRepository orderRepository = mock(OrderRepository.class);
    private final PromoCodeRepository promoRepository = mock(PromoCodeRepository.class);
    private MockWebServer server;
    private PaymentService service;

    @BeforeEach
    void setUp() throws IOException {
        server = new MockWebServer();
        server.start(InetAddress.getLoopbackAddress(), 0);

        YooKassaClient client = new YooKassaClient(new RestTemplate());
        ReflectionTestUtils.setField(client, "baseUrl", server.url("/v3").toString());
        ReflectionTestUtils.setField(client, "shopId", "test-shop");
        ReflectionTestUtils.setField(client, "secretKey", "test-secret");

        var beans = new StaticListableBeanFactory();
        beans.addBean("yooKassaClient", client);
        var recorder = new PromoCodeRedemptionService(promoRepository);
        ReflectionTestUtils.setField(recorder, "entityManager", mock(EntityManager.class));
        beans.addBean("redemptionRecorder", recorder);
        service = new PaymentService(
                paymentRepository,
                mock(PaymentRefundRepository.class),
                beans.getBeanProvider(PaymentRefundItemRepository.class),
                mock(SavedPaymentMethodRepository.class),
                orderRepository,
                beans.getBeanProvider(CustomerRepository.class),
                beans.getBeanProvider(YooKassaClient.class),
                beans.getBeanProvider(OrderService.class),
                beans.getBeanProvider(FiscalConfigurationProvider.class),
                beans.getBeanProvider(PromoCodeRedemptionRecorder.class)
        );
        when(paymentRepository.save(any(Payment.class))).thenAnswer(invocation -> {
            Payment payment = invocation.getArgument(0);
            if (payment.getId() == null) {
                payment.setId(UUID.randomUUID());
            }
            return payment;
        });
    }

    @AfterEach
    void tearDown() throws IOException {
        server.close();
    }

    @Test
    void paidOrderRecordsItsAppliedPromoOnce() throws Exception {
        Order order = order("PROMO_CODE", 1000, 1000);
        PromoCode promo = promo(0);

        settle(order, promo, "90.00");

        assertThat(promo.getRedemptionCount()).isEqualTo(1);
        assertThat(order.isPromoCodeRedemptionRecorded()).isTrue();
        verify(promoRepository).recordOrderRedemption(order.getId(), CODE);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("unusedPromoSnapshots")
    void paidOrderDoesNotRedeemAnUnappliedCode(
            String scenario, String appliedType, long discount, long promoCandidate, int priorRedemptions, String charged
    ) throws Exception {
        Order order = order(appliedType, discount, promoCandidate);
        PromoCode promo = promo(priorRedemptions);

        settle(order, promo, charged);

        assertThat(order.getPromoCode()).isEqualTo(CODE);
        assertThat(promo.getRedemptionCount()).isEqualTo(priorRedemptions);
        assertThat(order.isPromoCodeRedemptionRecorded()).isFalse();
        verifyNoInteractions(promoRepository);
    }

    static Stream<Arguments> unusedPromoSnapshots() {
        return Stream.of(
                Arguments.of("expired", null, 0L, 0L, 0, "100.00"),
                Arguments.of("exhausted", null, 0L, 0L, 1, "100.00"),
                Arguments.of("superseded by cart threshold", "CART_THRESHOLD", 1000L, 500L, 0, "90.00")
        );
    }

    private Order order(String appliedType, long discount, long promoCandidate) {
        Money charged = Money.of(10_000 - discount, "RUB");
        Order order = new Order(UUID.randomUUID(), "PENDING", charged);
        order.setId(UUID.randomUUID());
        order.setPublicToken("synthetic-public-token");
        order.setReceiptEmail(EMAIL);
        order.setPromoCode(CODE);
        order.setAppliedCartDiscountType(appliedType);
        if ("PROMO_CODE".equals(appliedType)) {
            order.setAppliedPromoCodeId(UUID.randomUUID());
            order.setPromoCodeHoldActive(true);
        }
        order.setOriginalSubtotal(Money.of(10_000, "RUB"));
        order.setCartDiscount(Money.of(discount, "RUB"));
        order.setPromoCodeDiscount(Money.of(promoCandidate, "RUB"));
        OrderItem item = new OrderItem(UUID.randomUUID(), 1, charged);
        item.setProductName("Synthetic product");
        order.addItem(item);
        return order;
    }

    private PromoCode promo(int count) {
        PromoCode promo = new PromoCode();
        promo.setCode(CODE);
        promo.setMaxRedemptions(1);
        promo.setRedemptionCount(count);
        return promo;
    }

    private void settle(Order order, PromoCode promo, String charged) throws Exception {
        UUID orderId = order.getId();
        int before = promo.getRedemptionCount();
        when(orderRepository.findWithItemsById(orderId)).thenReturn(Optional.of(order));
        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(orderId)).thenReturn(Optional.empty());
        when(promoRepository.recordOrderRedemption(orderId, CODE)).thenAnswer(invocation -> {
            promo.setRedemptionCount(promo.getRedemptionCount() + 1);
            return 1;
        });

        enqueuePayment("pending", charged);
        Payment payment = service.createYooKassaPayment(
                orderId, EMAIL, "http://127.0.0.1/return", "test-key", false, null, "REDIRECT"
        );
        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.PENDING);
        assertThat(order.getStatus()).isEqualTo("PENDING");
        assertThat(promo.getRedemptionCount()).isEqualTo(before);

        RecordedRequest create = server.takeRequest(1, TimeUnit.SECONDS);
        assertThat(create).isNotNull();
        assertThat(create.getMethod()).isEqualTo("POST");
        assertThat(create.getPath()).isEqualTo("/v3/payments");
        assertThat(objectMapper.readTree(create.getBody().readUtf8()).at("/amount/value").asText()).isEqualTo(charged);

        when(paymentRepository.findByProviderPaymentId(PROVIDER_ID)).thenReturn(Optional.of(payment));
        enqueuePayment("succeeded", charged);
        assertThat(service.refreshYooKassaPaymentWithResult(PROVIDER_ID).completedNow()).isTrue();
        assertThat(order.getStatus()).isEqualTo("PAID");
        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.COMPLETED);

        enqueuePayment("succeeded", charged);
        assertThat(service.refreshYooKassaPaymentWithResult(PROVIDER_ID).completedNow()).isFalse();
        for (int attempt = 0; attempt < 2; attempt++) {
            RecordedRequest refresh = server.takeRequest(1, TimeUnit.SECONDS);
            assertThat(refresh).isNotNull();
            assertThat(refresh.getMethod()).isEqualTo("GET");
            assertThat(refresh.getPath()).isEqualTo("/v3/payments/" + PROVIDER_ID);
        }
        assertThat(server.getRequestCount()).isEqualTo(3);
    }

    private void enqueuePayment(String status, String amount) {
        server.enqueue(new MockResponse().setHeader("Content-Type", "application/json").setBody("""
                {
                    "id": "%s",
                    "status": "%s",
                    "test": true,
                    "amount": {"value": "%s", "currency": "RUB"}
                }
                """.formatted(PROVIDER_ID, status, amount)));
    }
}
