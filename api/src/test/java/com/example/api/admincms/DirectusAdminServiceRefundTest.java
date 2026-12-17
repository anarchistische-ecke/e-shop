package com.example.api.admincms;

import com.example.api.admincms.DirectusAdminModels.OrderRefundLineRequest;
import com.example.api.admincms.DirectusAdminModels.OrderRefundRequest;
import com.example.api.catalog.DirectusBridgeSecurity;
import com.example.api.metrika.MetrikaOutboxService;
import com.example.api.notification.NotificationOrchestrator;
import com.example.catalog.repository.ProductRepository;
import com.example.catalog.repository.ProductVariantRepository;
import com.example.catalog.service.CatalogService;
import com.example.catalog.service.InventoryService;
import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.order.service.OrderService;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.service.PaymentService;
import com.example.payment.service.PaymentSummary;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.access.AccessDeniedException;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DirectusAdminServiceRefundTest {
    @Mock
    private OrderRepository orderRepository;
    @Mock
    private OrderService orderService;
    @Mock
    private OrderStatusHistoryRepository orderStatusHistoryRepository;
    @Mock
    private DirectusAdminRoleGuard roleGuard;
    @Mock
    private CatalogueImportJobRepository importJobRepository;
    @Mock
    private CatalogueImportRowRepository importRowRepository;
    @Mock
    private PromotionRepository promotionRepository;
    @Mock
    private PromoCodeRepository promoCodeRepository;
    @Mock
    private TaxConfigurationRepository taxConfigurationRepository;
    @Mock
    private ManagerPaymentLinkRepository managerPaymentLinkRepository;
    @Mock
    private StockAlertSettingsRepository stockAlertSettingsRepository;
    @Mock
    private ProductRepository productRepository;
    @Mock
    private ProductVariantRepository variantRepository;
    @Mock
    private CatalogService catalogService;
    @Mock
    private InventoryService inventoryService;
    @Mock
    private PaymentService paymentService;
    @Mock
    private NotificationOrchestrator notificationOrchestrator;
    @Mock
    private MetrikaOutboxService metrikaOutboxService;

    private DirectusAdminService service;

    @BeforeEach
    void setUp() {
        service = new DirectusAdminService(
                orderRepository,
                orderService,
                orderStatusHistoryRepository,
                roleGuard,
                importJobRepository,
                importRowRepository,
                promotionRepository,
                promoCodeRepository,
                taxConfigurationRepository,
                managerPaymentLinkRepository,
                stockAlertSettingsRepository,
                productRepository,
                variantRepository,
                catalogService,
                inventoryService,
                new ObjectMapper(),
                null,
                notificationOrchestrator,
                null,
                paymentService
        );
        service.setMetrikaOutboxService(metrikaOutboxService);
    }

    @Test
    void refundOrderRejectsNonAdminBeforeCallingPaymentService() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = principal("manager-role");
        when(roleGuard.isAdmin(principal)).thenReturn(false);

        assertThatThrownBy(() -> service.refundOrder(orderId, new OrderRefundRequest(List.of()), principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Only administrators");
        verify(paymentService, never()).refundYooKassaPayment(any(), any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void refundOrderMapsLinesAndWritesAuditEventForAdmin() {
        UUID orderId = UUID.randomUUID();
        UUID orderItemId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = principal("admin");
        Order order = new Order(UUID.randomUUID(), "PAID", Money.of(420000, "RUB"));
        order.setId(orderId);
        when(roleGuard.isAdmin(principal)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order, order);
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        service.refundOrder(
                orderId,
                new OrderRefundRequest(List.of(new OrderRefundLineRequest(orderItemId, 1, 210000L))),
                principal
        );

        ArgumentCaptor<List<PaymentService.RefundLineRequest>> lineCaptor = ArgumentCaptor.forClass(List.class);
        verify(paymentService).refundYooKassaPayment(eq(orderId), lineCaptor.capture());
        assertThat(lineCaptor.getValue()).hasSize(1);
        assertThat(lineCaptor.getValue().getFirst().orderItemId()).isEqualTo(orderItemId);
        assertThat(lineCaptor.getValue().getFirst().quantity()).isEqualTo(1);
        assertThat(lineCaptor.getValue().getFirst().amount()).isEqualTo(210000L);

        ArgumentCaptor<OrderStatusHistory> eventCaptor = ArgumentCaptor.forClass(OrderStatusHistory.class);
        verify(orderStatusHistoryRepository).save(eventCaptor.capture());
        assertThat(eventCaptor.getValue().getNote()).isEqualTo("payment-refund");
        assertThat(eventCaptor.getValue().getActor()).isEqualTo("admin@example.test");
    }

    @Test
    void exactPaymentReconciliationRunsPaidHooksForTheReturnedOrder() {
        UUID orderId = UUID.randomUUID();
        String providerPaymentId = "yk-exact-123";
        Order paidOrder = new Order(UUID.randomUUID(), "PAID", Money.of(420000, "RUB"));
        paidOrder.setId(orderId);
        Payment payment = new Payment(orderId, Money.of(420000, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);
        ManagerPaymentLink link = new ManagerPaymentLink();
        link.setOrderId(orderId);
        when(paymentService.reconcileYooKassaPayment(providerPaymentId))
                .thenReturn(new PaymentService.PaymentUpdateResult(payment, true));
        when(orderService.findById(orderId)).thenReturn(paidOrder);
        when(managerPaymentLinkRepository.findByOrderId(orderId)).thenReturn(List.of(link));

        service.reconcileYooKassaPayment(providerPaymentId);

        verify(paymentService).reconcileYooKassaPayment(providerPaymentId);
        verify(paymentService, never()).getPaymentSummary(any());
        verify(notificationOrchestrator).orderPaid(paidOrder, payment);
        verify(managerPaymentLinkRepository).save(link);
        assertThat(link.getStatus()).isEqualTo("PAID");
        assertThat(link.getPaidAt()).isNotNull();
        verify(metrikaOutboxService).recordOrderPaid(paidOrder, payment);
    }

    @Test
    void exactPaymentReconciliationSkipsPaidHooksWhenPaymentDidNotJustComplete() {
        String providerPaymentId = "yk-exact-456";
        Payment payment = new Payment(UUID.randomUUID(), Money.of(420000, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);
        when(paymentService.reconcileYooKassaPayment(providerPaymentId))
                .thenReturn(new PaymentService.PaymentUpdateResult(payment, false));

        service.reconcileYooKassaPayment(providerPaymentId);

        verify(paymentService).reconcileYooKassaPayment(providerPaymentId);
        verifyNoInteractions(orderService, notificationOrchestrator, managerPaymentLinkRepository, metrikaOutboxService);
    }

    @Test
    void getOrderReconcilesPendingYooKassaPaymentAndRunsPaidHooks() {
        UUID orderId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = principal("admin");
        Order order = new Order(customerId, "PENDING", Money.of(420000, "RUB"));
        order.setId(orderId);
        Order paidOrder = new Order(customerId, "PAID", Money.of(420000, "RUB"));
        paidOrder.setId(orderId);
        Payment completedPayment = new Payment(orderId, Money.of(420000, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);
        completedPayment.setProviderPaymentId("yookassa-payment-1");
        PaymentSummary pendingSummary = paymentSummary(PaymentStatus.PENDING);
        PaymentSummary completedSummary = paymentSummary(PaymentStatus.COMPLETED);

        when(roleGuard.isAdmin(principal)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order, paidOrder, paidOrder);
        when(paymentService.getPaymentSummary(orderId)).thenReturn(pendingSummary, completedSummary);
        when(paymentService.reconcileYooKassaPayment("yookassa-payment-1"))
                .thenReturn(new PaymentService.PaymentUpdateResult(completedPayment, true));
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        var detail = service.getOrder(orderId, principal);

        assertThat(detail.order().getStatus()).isEqualTo("PAID");
        assertThat(((PaymentSummary) detail.order().getPaymentSummary()).status()).isEqualTo(PaymentStatus.COMPLETED);
        verify(notificationOrchestrator).orderPaid(paidOrder, completedPayment);
        verify(metrikaOutboxService).recordOrderPaid(paidOrder, completedPayment);
    }

    @Test
    void getOrderFallsBackToStoredPaymentSummaryWhenYooKassaIsUnavailable() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = principal("admin");
        Order order = new Order(UUID.randomUUID(), "PENDING", Money.of(420000, "RUB"));
        order.setId(orderId);
        PaymentSummary pendingSummary = paymentSummary(PaymentStatus.PENDING);

        when(roleGuard.isAdmin(principal)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order);
        when(paymentService.getPaymentSummary(orderId)).thenReturn(pendingSummary);
        when(paymentService.reconcileYooKassaPayment("yookassa-payment-1")).thenReturn(null);
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        var detail = service.getOrder(orderId, principal);

        assertThat(((PaymentSummary) detail.order().getPaymentSummary()).status()).isEqualTo(PaymentStatus.PENDING);
        verify(notificationOrchestrator, never()).orderPaid(any(), any());
    }

    @Test
    void getOrderReconcilesPendingReceiptForCompletedPayment() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = principal("admin");
        Order paidOrder = new Order(UUID.randomUUID(), "PAID", Money.of(420000, "RUB"));
        paidOrder.setId(orderId);
        Payment completedPayment = new Payment(orderId, Money.of(420000, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);
        completedPayment.setProviderPaymentId("yookassa-payment-1");
        PaymentSummary pendingReceipt = paymentSummary(PaymentStatus.COMPLETED, "pending");
        PaymentSummary succeededReceipt = paymentSummary(PaymentStatus.COMPLETED, "succeeded");

        when(roleGuard.isAdmin(principal)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(paidOrder, paidOrder);
        when(paymentService.getPaymentSummary(orderId)).thenReturn(pendingReceipt, succeededReceipt);
        when(paymentService.reconcileYooKassaPayment("yookassa-payment-1"))
                .thenReturn(new PaymentService.PaymentUpdateResult(completedPayment, false));
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        var detail = service.getOrder(orderId, principal);

        PaymentSummary summary = (PaymentSummary) detail.order().getPaymentSummary();
        assertThat(summary.status()).isEqualTo(PaymentStatus.COMPLETED);
        assertThat(summary.receiptRegistration()).isEqualTo("succeeded");
        verify(paymentService).reconcileYooKassaPayment("yookassa-payment-1");
        verify(notificationOrchestrator, never()).orderPaid(any(), any());
        verify(metrikaOutboxService, never()).recordOrderPaid(any(), any());
    }

    private PaymentSummary paymentSummary(PaymentStatus status) {
        return paymentSummary(status, null);
    }

    private PaymentSummary paymentSummary(PaymentStatus status, String receiptRegistration) {
        return new PaymentSummary(
                UUID.randomUUID(),
                "yookassa-payment-1",
                "YOOKASSA",
                status,
                "REDIRECT",
                Money.of(420000, "RUB"),
                receiptRegistration,
                null,
                Money.of(0, "RUB"),
                Money.of(420000, "RUB"),
                List.of()
        );
    }

    private DirectusBridgeSecurity.DirectusBridgePrincipal principal(String role) {
        return new DirectusBridgeSecurity.DirectusBridgePrincipal(
                "directus-user-1",
                "admin@example.test",
                null,
                role,
                role
        );
    }
}
