package com.example.payment.service;

import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.domain.OrderItem;
import com.example.order.repository.OrderRepository;
import com.example.order.service.OrderService;
import com.example.payment.domain.CheckoutMethod;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRefundRepository;
import com.example.payment.repository.PaymentRefundItemRepository;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.repository.SavedPaymentMethodRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.ObjectProvider;

import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class PaymentServiceManualDeliveryTest {

    @Test
    @SuppressWarnings("unchecked")
    void refreshLatestYooKassaPaymentIsNoopBeforePaymentExists() {
        PaymentRepository paymentRepository = mock(PaymentRepository.class);
        PaymentRefundRepository paymentRefundRepository = mock(PaymentRefundRepository.class);
        SavedPaymentMethodRepository savedPaymentMethodRepository = mock(SavedPaymentMethodRepository.class);
        OrderRepository orderRepository = mock(OrderRepository.class);
        YooKassaClient yooKassaClient = mock(YooKassaClient.class);
        ObjectProvider<com.example.customer.repository.CustomerRepository> customerRepositoryProvider = mock(ObjectProvider.class);
        ObjectProvider<YooKassaClient> yooKassaClientProvider = mock(ObjectProvider.class);
        ObjectProvider<OrderService> orderServiceProvider = mock(ObjectProvider.class);
        ObjectProvider<PaymentRefundItemRepository> paymentRefundItemRepositoryProvider = mock(ObjectProvider.class);
        ObjectProvider<FiscalConfigurationProvider> fiscalConfigurationProvider = mock(ObjectProvider.class);
        ObjectProvider<PromoCodeRedemptionRecorder> promoCodeRedemptionRecorderProvider = mock(ObjectProvider.class);
        UUID orderId = UUID.randomUUID();

        when(customerRepositoryProvider.getIfAvailable()).thenReturn(null);
        when(yooKassaClientProvider.getIfAvailable()).thenReturn(yooKassaClient);
        when(orderServiceProvider.getIfAvailable()).thenReturn(null);
        when(paymentRefundItemRepositoryProvider.getIfAvailable()).thenReturn(null);
        when(fiscalConfigurationProvider.getIfAvailable()).thenReturn(null);
        when(promoCodeRedemptionRecorderProvider.getIfAvailable()).thenReturn(null);
        when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(orderId)).thenReturn(Optional.empty());

        PaymentService service = new PaymentService(
                paymentRepository,
                paymentRefundRepository,
                paymentRefundItemRepositoryProvider,
                savedPaymentMethodRepository,
                orderRepository,
                customerRepositoryProvider,
                yooKassaClientProvider,
                orderServiceProvider,
                fiscalConfigurationProvider,
                promoCodeRedemptionRecorderProvider
        );

        PaymentService.PaymentUpdateResult result = service.refreshLatestYooKassaPaymentForOrder(orderId);

        assertNull(result.payment());
        assertEquals(false, result.completedNow());
        verify(yooKassaClient, never()).getPayment(any());
    }

    @ParameterizedTest
    @MethodSource("receiptDescriptions")
    @SuppressWarnings("unchecked")
    void createYooKassaPaymentUsesProductTotalAndNoDeliveryReceiptLineForManualDelivery(
            String productName, String variantName, String receiptDescription) {
        checkPayment(productName, variantName, receiptDescription, null, null);
    }

    @ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({
            "SBP,sbp", "CARD,bank_card", "SBERPAY,sberbank", "YOOMONEY,yoo_money"
    })
    void sendsOnlyTheSelectedRedirectMethod(CheckoutMethod method, String expected) {
        checkPayment("Товар", "Размер", null, method, expected);
    }

    @SuppressWarnings("unchecked")
    private void checkPayment(String productName, String variantName, String receiptDescription,
                              CheckoutMethod method, String expected) {
        PaymentRepository paymentRepository = mock(PaymentRepository.class);
        PaymentRefundRepository paymentRefundRepository = mock(PaymentRefundRepository.class);
        SavedPaymentMethodRepository savedPaymentMethodRepository = mock(SavedPaymentMethodRepository.class);
        OrderRepository orderRepository = mock(OrderRepository.class);
        YooKassaClient yooKassaClient = mock(YooKassaClient.class);
        ObjectProvider<com.example.customer.repository.CustomerRepository> customerRepositoryProvider = mock(ObjectProvider.class);
        ObjectProvider<YooKassaClient> yooKassaClientProvider = mock(ObjectProvider.class);
        ObjectProvider<OrderService> orderServiceProvider = mock(ObjectProvider.class);
        ObjectProvider<PaymentRefundItemRepository> paymentRefundItemRepositoryProvider = mock(ObjectProvider.class);
        ObjectProvider<FiscalConfigurationProvider> fiscalConfigurationProvider = mock(ObjectProvider.class);
        FiscalConfigurationProvider fiscalConfiguration = mock(FiscalConfigurationProvider.class);
        ObjectProvider<PromoCodeRedemptionRecorder> promoCodeRedemptionRecorderProvider = mock(ObjectProvider.class);
        when(customerRepositoryProvider.getIfAvailable()).thenReturn(null);
        when(yooKassaClientProvider.getIfAvailable()).thenReturn(yooKassaClient);
        when(orderServiceProvider.getIfAvailable()).thenReturn(null);
        when(paymentRefundItemRepositoryProvider.getIfAvailable()).thenReturn(null);
        when(fiscalConfigurationProvider.getIfAvailable()).thenReturn(fiscalConfiguration);
        when(fiscalConfiguration.getActiveFiscalConfiguration())
                .thenReturn(new FiscalConfigurationProvider.FiscalConfiguration(6, 2));
        when(promoCodeRedemptionRecorderProvider.getIfAvailable()).thenReturn(null);

        PaymentService service = new PaymentService(
                paymentRepository,
                paymentRefundRepository,
                paymentRefundItemRepositoryProvider,
                savedPaymentMethodRepository,
                orderRepository,
                customerRepositoryProvider,
                yooKassaClientProvider,
                orderServiceProvider,
                fiscalConfigurationProvider,
                promoCodeRedemptionRecorderProvider
        );

        UUID orderId = UUID.randomUUID();
        Order order = new Order(UUID.randomUUID(), "PENDING", Money.of(420000, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        order.setReceiptEmail("buyer@example.test");
        order.setContactPhone("+7 (999) 000-00-00");
        OrderItem item = new OrderItem(UUID.randomUUID(), 1, Money.of(420000, "RUB"));
        item.setProductName(productName);
        item.setVariantName(variantName);
        order.addItem(item);

        when(orderRepository.findWithItemsById(orderId)).thenReturn(Optional.of(order));
        when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(orderId)).thenReturn(Optional.empty());
        YooKassaClient.CreatePaymentResponse response = new YooKassaClient.CreatePaymentResponse();
        response.id = "pay-test-1";
        response.status = "pending";
        response.confirmation = method == null ? YooKassaClient.Confirmation.embedded()
                : YooKassaClient.Confirmation.redirect("https://example.test/order/public-token");
        if (method == null) response.confirmation.confirmationToken = "fixture-widget-token";
        when(yooKassaClient.createPayment(any(YooKassaClient.CreatePaymentRequest.class), eq("order-key")))
                .thenReturn(response);
        when(paymentRepository.save(any(Payment.class))).thenAnswer(invocation -> {
            Payment payment = invocation.getArgument(0);
            payment.setId(UUID.randomUUID());
            return payment;
        });

        Payment payment = service.createYooKassaPayment(
                orderId,
                "buyer@example.test",
                "https://example.test/order/public-token",
                "order-key",
                method != null,
                null,
                method == null ? "EMBEDDED" : "REDIRECT",
                method
        );

        org.mockito.ArgumentCaptor<YooKassaClient.CreatePaymentRequest> captor =
                org.mockito.ArgumentCaptor.forClass(YooKassaClient.CreatePaymentRequest.class);
        verify(yooKassaClient).createPayment(captor.capture(), eq("order-key"));
        YooKassaClient.CreatePaymentRequest request = captor.getValue();

        assertEquals("4200.00", request.amount.value);
        assertEquals("RUB", request.amount.currency);
        if (method == null) {
            assertNull(request.paymentMethodData);
            assertEquals("embedded", request.confirmation.type);
            when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(orderId)).thenReturn(Optional.of(payment));
            assertEquals("EMBEDDED", service.getPaymentSummary(orderId).confirmationType());
            Payment resumed = service.createYooKassaPayment(orderId, "buyer@example.test",
                    "https://example.test/order/public-token", "retry", false, null, "EMBEDDED", null);
            assertEquals("fixture-widget-token", resumed.getConfirmationToken());
            assertEquals(payment.getId(), resumed.getId());
            verify(yooKassaClient, org.mockito.Mockito.times(1)).createPayment(any(), any());
        } else {
            assertEquals("redirect", request.confirmation.type);
            assertEquals(expected, request.paymentMethodData.type);
            assertNull(request.paymentMethodData.card);
            assertEquals(method == CheckoutMethod.CARD ? Boolean.TRUE : null, request.savePaymentMethod);
            when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(orderId)).thenReturn(Optional.of(payment));
            org.junit.jupiter.api.Assertions.assertSame(payment, service.createYooKassaPayment(
                    orderId, "buyer@example.test", "https://example.test/order/public-token", "retry",
                    false, null, "REDIRECT", null));
        }
        assertEquals("ru_RU", request.confirmation.locale);
        assertEquals(6, request.receipt.taxSystemCode);
        assertEquals(1, request.receipt.items.size());
        if (method == null) assertEquals(receiptDescription, request.receipt.items.getFirst().description);
        assertEquals(2, request.receipt.items.getFirst().vatCode);
        assertEquals("full_prepayment", request.receipt.items.getFirst().paymentMode);
        assertEquals("commodity", request.receipt.items.getFirst().paymentSubject);
        assertEquals("+79990000000", request.receipt.customer.phone);
        assertEquals(420000, payment.getAmount().getAmount());
        assertNull(order.getDeliveryAmount());

        for (String status : java.util.List.of("CANCELLED", "SHIPPED", "RECEIVED", "PROCESSING")) {
            order.setStatus(status);
            org.junit.jupiter.api.Assertions.assertThrows(IllegalStateException.class,
                    () -> service.createYooKassaPayment(orderId, "buyer@example.test",
                            "https://example.test/order/public-token", "retry", false, null, "REDIRECT"));
        }
        verify(yooKassaClient, org.mockito.Mockito.times(1)).createPayment(any(), any());
    }

    private static Stream<Arguments> receiptDescriptions() {
        String catalogTitle = "Solid Linen Satin от KAZANOV.A. Сон в объятиях природы: лён, сатин, деликатный волан Chantilly!";
        String longTitle = "Я".repeat(127) + "𐐀";
        return Stream.of(
                Arguments.of("Сатиновый комплект Sand", "200x220", "Сатиновый комплект Sand (200x220)"),
                Arguments.of(catalogTitle, catalogTitle, catalogTitle),
                Arguments.of(longTitle + " сверх лимита", "200x220", longTitle)
        );
    }
}
