package com.example.payment.service;

import com.example.common.domain.Money;
import com.example.customer.repository.CustomerRepository;
import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.order.service.OrderService;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRefundItemRepository;
import com.example.payment.repository.PaymentRefundRepository;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.repository.SavedPaymentMethodRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class PaymentServicePromoHoldTest {
    private static final String PROMO_CODE = "SYNTHETIC";
    private static final String EMAIL = "buyer@example.test";
    private static final String PROVIDER_ID = "provider-payment";
    private final PaymentRepository paymentRepository = mock(PaymentRepository.class);
    private final OrderRepository orderRepository = mock(OrderRepository.class);
    private final YooKassaClient client = mock(YooKassaClient.class);
    private final PromoCodeRedemptionRecorder recorder = mock(PromoCodeRedemptionRecorder.class);
    private PaymentService service;

    @BeforeEach
    void setUp() {
        var beans = new StaticListableBeanFactory();
        beans.addBean("yooKassaClient", client);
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

    @Test
    void createKeepsHoldWhilePendingAndReleasesOnConfirmedExpiry() {
        Order order = promoOrder();
        stubCreate(order, "pending");

        Payment payment = create(order);
        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.PENDING);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
        verify(orderRepository, never()).releasePromoCodeHold(any());

        stubRefresh(order, payment, "canceled");
        when(orderRepository.releasePromoCodeHold(order.getId())).thenReturn(1);
        var result = service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(result.payment().getStatus()).isEqualTo(PaymentStatus.CANCELLED);
        assertThat(order.getStatus()).isEqualTo("CANCELLED");
        assertThat(order.isPromoCodeHoldActive()).isFalse();
        verify(orderRepository).releasePromoCodeHold(order.getId());
    }

    @Test
    void otherPossiblyPayablePaymentKeepsHold() {
        Order order = promoOrder();
        Payment payment = pendingPayment(order);
        stubRefresh(order, payment, "canceled");
        when(paymentRepository.existsByOrderIdAndIdNotAndStatusIn(order.getId(), payment.getId(),
                Set.of(PaymentStatus.PENDING, PaymentStatus.COMPLETED, PaymentStatus.REFUNDED, PaymentStatus.FAILED)))
                .thenReturn(true);

        var result = service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(result.payment().getStatus()).isEqualTo(PaymentStatus.CANCELLED);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
        assertThat(order.getStatus()).isEqualTo("PENDING");
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void missingCreateStatusKeepsKnownProviderAttemptPending() {
        Order order = promoOrder();
        stubCreate(order, null);

        Payment payment = create(order);
        when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(order.getId())).thenReturn(Optional.of(payment));
        Payment replay = create(order);

        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.PENDING);
        assertThat(replay).isSameAs(payment);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
        verify(client).createPayment(any(), eq("order-" + order.getId()));
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void unknownRefreshStatusAndTransportFailureKeepHold() {
        Order order = promoOrder();
        Payment payment = pendingPayment(order);
        stubRefresh(order, payment, "new_unrecognized_status");

        assertThat(service.reconcileYooKassaPayment(PROVIDER_ID)).isNull();
        when(client.getPayment(PROVIDER_ID)).thenThrow(new IllegalStateException("provider timeout"));
        assertThat(service.reconcileYooKassaPayment(PROVIDER_ID)).isNull();

        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.PENDING);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void confirmedCompletionConsumesHoldEvenWhenAlreadyLocallyPaid() {
        Order order = promoOrder();
        order.setStatus("PAID");
        Payment payment = pendingPayment(order);
        payment.setStatus(PaymentStatus.COMPLETED);
        stubRefresh(order, payment, "succeeded");

        var result = service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(result.payment().getStatus()).isEqualTo(PaymentStatus.COMPLETED);
        assertThat(result.completedNow()).isFalse();
        verify(recorder).recordPaidOrder(order);
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void successOfOlderProviderAttemptConsumesLegacyHold() {
        Order order = promoOrder();
        Payment payment = pendingPayment(order);
        UUID currentPaymentId = UUID.randomUUID();
        order.setPaymentId(currentPaymentId);
        stubRefresh(order, payment, "succeeded");

        var result = service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(result.payment().getStatus()).isEqualTo(PaymentStatus.COMPLETED);
        assertThat(result.completedNow()).isFalse();
        assertThat(order.getPaymentId()).isEqualTo(currentPaymentId);
        verify(recorder).recordPaidOrder(order);
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void cancellationOfPeerCannotCancelOrderAfterItsPromoWasUsed() {
        Order order = promoOrder();
        order.setPromoCodeRedemptionRecorded(true);
        order.setPromoCodeHoldActive(false);
        Payment payment = pendingPayment(order);
        stubRefresh(order, payment, "canceled");

        service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.CANCELLED);
        assertThat(order.getStatus()).isEqualTo("PENDING");
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void confirmedCancellationReleasesLegacyReservationWithoutReversingFulfillment() {
        Order order = promoOrder();
        order.setStatus("DELIVERED");
        Payment payment = pendingPayment(order);
        stubRefresh(order, payment, "canceled");
        when(orderRepository.releasePromoCodeHold(order.getId())).thenReturn(1);

        service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.CANCELLED);
        assertThat(order.getStatus()).isEqualTo("DELIVERED");
        assertThat(order.isPromoCodeHoldActive()).isFalse();
        verify(orderRepository).releasePromoCodeHold(order.getId());
    }

    @Test
    void stalePendingResponsePreservesCanceledPaymentAndOrder() {
        Order order = promoOrder();
        order.setStatus("CANCELLED");
        order.setPromoCodeHoldActive(false);
        Payment payment = pendingPayment(order);
        payment.setStatus(PaymentStatus.CANCELLED);
        stubRefresh(order, payment, "pending");

        var result = service.refreshYooKassaPaymentWithResult(PROVIDER_ID);

        assertThat(result.payment().getStatus()).isEqualTo(PaymentStatus.CANCELLED);
        assertThat(order.getStatus()).isEqualTo("CANCELLED");
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void noNewPaymentAfterReservationRelease() {
        Order order = promoOrder();
        order.setStatus("CANCELLED");
        order.setPromoCodeHoldActive(false);
        when(orderRepository.findWithItemsById(order.getId())).thenReturn(Optional.of(order));

        assertThatThrownBy(() -> create(order)).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("start a new checkout");
        verifyNoInteractions(client);
    }

    @Test
    void explicitCancelRejectsResponseForDifferentProviderPayment() {
        Order order = promoOrder();
        Payment payment = pendingPayment(order);
        stubRefresh(order, payment, "waiting_for_capture");
        when(paymentRepository.findTopByOrderIdOrderByPaymentDateDesc(order.getId())).thenReturn(Optional.of(payment));
        var mismatch = response("canceled");
        mismatch.id = "different-provider-payment";
        when(client.cancelPayment(PROVIDER_ID, "cancel-" + PROVIDER_ID)).thenReturn(mismatch);

        assertThatThrownBy(() -> service.cancelYooKassaPayment(order.getId()))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("id mismatch");
        assertThat(payment.getStatus()).isEqualTo(PaymentStatus.PENDING);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
        verify(orderRepository, never()).releasePromoCodeHold(any());
    }

    @Test
    void locksOrderBeforeProviderCommand() {
        Order order = promoOrder();
        stubCreate(order, "pending");

        create(order);

        var ordered = inOrder(recorder, client);
        ordered.verify(recorder).lockOrderForPayment(order);
        ordered.verify(client).createPayment(any(), eq("order-" + order.getId()));
    }

    private Payment create(Order order) {
        return service.createYooKassaPayment(order.getId(), EMAIL, "https://example.test/return", "idem-1", false, null, "redirect");
    }

    private void stubCreate(Order order, String status) {
        when(orderRepository.findWithItemsById(order.getId())).thenReturn(Optional.of(order));
        when(client.createPayment(any(), eq("order-" + order.getId()))).thenReturn(response(status));
    }

    private Payment pendingPayment(Order order) {
        Payment payment = new Payment(order.getId(), order.getTotalAmount(), "YOOKASSA", PaymentStatus.PENDING);
        payment.setId(UUID.randomUUID());
        payment.setProviderPaymentId(PROVIDER_ID);
        order.setPaymentId(payment.getId());
        return payment;
    }

    private void stubRefresh(Order order, Payment payment, String status) {
        when(paymentRepository.findByProviderPaymentId(PROVIDER_ID)).thenReturn(Optional.of(payment));
        when(orderRepository.findById(order.getId())).thenReturn(Optional.of(order));
        when(client.getPayment(PROVIDER_ID)).thenReturn(response(status));
    }

    private YooKassaClient.CreatePaymentResponse response(String status) {
        var response = new YooKassaClient.CreatePaymentResponse();
        response.id = PROVIDER_ID;
        response.status = status;
        response.amount = YooKassaClient.Amount.of("100.00", "RUB");
        return response;
    }

    private Order promoOrder() {
        Order order = new Order(UUID.randomUUID(), "PENDING", Money.of(10_000, "RUB"));
        order.setId(UUID.randomUUID());
        order.setPublicToken("synthetic-public-token");
        order.setReceiptEmail(EMAIL);
        order.setAppliedPromoCodeId(UUID.randomUUID());
        order.setAppliedCartDiscountType("PROMO_CODE");
        order.setPromoCode(PROMO_CODE);
        order.setPromoCodeHoldActive(true);
        return order;
    }
}
