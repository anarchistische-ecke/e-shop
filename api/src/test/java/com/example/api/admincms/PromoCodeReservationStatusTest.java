package com.example.api.admincms;

import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PromoCodeReservationStatusTest {

    private static final UUID ORDER_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID CUSTOMER_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID PROMO_ID = UUID.fromString("33333333-3333-3333-3333-333333333333");

    @Mock
    private PromoCodeRepository promoCodeRepository;

    @Mock
    private PaymentRepository paymentRepository;

    @Mock
    private OrderRepository orderRepository;

    @Mock
    private EntityManager entityManager;

    private PromoCodeRedemptionService service;

    @BeforeEach
    void setUp() {
        service = new PromoCodeRedemptionService(promoCodeRepository, paymentRepository, orderRepository);
        ReflectionTestUtils.setField(service, "entityManager", entityManager);
    }

    private Order order(String status, boolean holdActive, boolean recorded) {
        Order order = new Order(CUSTOMER_ID, status, Money.of(10_000, "RUB"));
        order.setId(ORDER_ID);
        order.setAppliedPromoCodeId(PROMO_ID);
        order.setPromoCodeHoldActive(holdActive);
        order.setPromoCodeRedemptionRecorded(recorded);
        return order;
    }

    @ParameterizedTest
    @ValueSource(strings = {"PROCESSING", "PAID", "SHIPPED"})
    void activePendingHoldCannotTransitionToFulfillment(String target) {
        Order order = order("PENDING", true, false);

        assertThatThrownBy(() -> service.beforeOrderStatusChange(order, target))
                .isInstanceOf(IllegalStateException.class);

        verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        verify(orderRepository, never()).releasePromoCodeHold(ORDER_ID);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
    }

    @Test
    void activeAlreadyProcessingIsHarmlessWhenHoldActive() {
        Order order = order("PROCESSING", true, false);

        service.beforeOrderStatusChange(order, "PROCESSING");

        verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        verifyNoInteractions(paymentRepository);
        verifyNoInteractions(orderRepository);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
    }

    @Test
    void activeCancellationWithExistingNonCancelledPaymentThrowsAndKeepsHold() {
        Order order = order("PENDING", true, false);
        when(paymentRepository.existsByOrderIdAndStatusNot(ORDER_ID, PaymentStatus.CANCELLED)).thenReturn(true);

        assertThatThrownBy(() -> service.beforeOrderStatusChange(order, "CANCELLED"))
                .isInstanceOf(IllegalStateException.class);

        InOrder inOrder = inOrder(entityManager, paymentRepository, orderRepository);
        inOrder.verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        inOrder.verify(paymentRepository).existsByOrderIdAndStatusNot(ORDER_ID, PaymentStatus.CANCELLED);
        inOrder.verify(orderRepository, never()).releasePromoCodeHold(ORDER_ID);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
    }

    @Test
    void activeRefundedWithExistingNonCancelledPaymentThrowsAndKeepsHold() {
        Order order = order("PAID", true, false);
        when(paymentRepository.existsByOrderIdAndStatusNot(ORDER_ID, PaymentStatus.CANCELLED)).thenReturn(true);

        assertThatThrownBy(() -> service.beforeOrderStatusChange(order, "REFUNDED"))
                .isInstanceOf(IllegalStateException.class);

        verify(orderRepository, never()).releasePromoCodeHold(ORDER_ID);
        assertThat(order.isPromoCodeHoldActive()).isTrue();
    }

    @Test
    void activeCancellationWithoutExtantPayableReleasesHoldAfterReRead() {
        Order order = order("PENDING", true, false);
        when(paymentRepository.existsByOrderIdAndStatusNot(ORDER_ID, PaymentStatus.CANCELLED)).thenReturn(false);
        when(orderRepository.releasePromoCodeHold(ORDER_ID)).thenReturn(1);

        service.beforeOrderStatusChange(order, "CANCELLED");

        InOrder inOrder = inOrder(entityManager, paymentRepository, orderRepository);
        inOrder.verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        inOrder.verify(paymentRepository).existsByOrderIdAndStatusNot(ORDER_ID, PaymentStatus.CANCELLED);
        inOrder.verify(orderRepository).releasePromoCodeHold(ORDER_ID);
        assertThat(order.isPromoCodeHoldActive()).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"PENDING", "PROCESSING"})
    void releasedUnrecordedPromoCannotReopenAfterAnIntermediateStatus(String target) {
        Order order = order("SHIPPED", false, false);

        assertThatThrownBy(() -> service.beforeOrderStatusChange(order, target))
                .isInstanceOf(IllegalStateException.class);

        verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        verifyNoInteractions(paymentRepository, orderRepository);
    }

    @Test
    void recordedInactivePromoCanAdvanceFulfillment() {
        Order order = order("PAID", false, true);

        service.beforeOrderStatusChange(order, "SHIPPED");

        verify(entityManager).refresh(order, LockModeType.PESSIMISTIC_WRITE);
        verifyNoInteractions(paymentRepository);
        verifyNoInteractions(orderRepository);
    }
}
