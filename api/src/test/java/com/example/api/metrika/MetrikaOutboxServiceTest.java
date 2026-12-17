package com.example.api.metrika;

import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.payment.domain.CheckoutMethod;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class MetrikaOutboxServiceTest {
    @Test
    void paymentMethodGoalNeverCountsRevenueTwice() {
        var repo = mock(MetrikaOutboxRepository.class);
        var service = new MetrikaOutboxService(repo);
        var order = new Order(UUID.randomUUID(), "PAID", Money.of(1500000, "RUB"));
        order.setId(UUID.randomUUID());
        order.setMetrikaClientId("12345678");
        var payment = new Payment(order.getId(), order.getTotalAmount(), "YOOKASSA", PaymentStatus.COMPLETED);
        payment.setConfirmedMethod(CheckoutMethod.fromProvider("sberbank"));
        service.recordOrderPaid(order, payment);
        var captor = ArgumentCaptor.forClass(MetrikaOutbox.class);
        verify(repo, times(2)).save(captor.capture());
        var events = captor.getAllValues();
        assertThat(events.getFirst().getTarget()).isEqualTo("purchase_paid");
        assertThat(events.getFirst().getPayload()).endsWith(",15000.00,RUB");
        assertThat(events.getLast().getTarget()).isEqualTo("paid_method_sberpay");
        assertThat(events.getLast().getPayload()).endsWith(",,");
        assertThat(events.getLast().getEventKey()).isEqualTo("paid_method:" + order.getId());
        assertThat(CheckoutMethod.fromProvider("other")).isNull();
    }
}
