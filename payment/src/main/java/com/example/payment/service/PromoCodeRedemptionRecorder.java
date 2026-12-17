package com.example.payment.service;

import com.example.order.domain.Order;

public interface PromoCodeRedemptionRecorder {
    void recordPaidOrder(Order order);

    default void lockOrderForPayment(Order order) {
        // no-op for implementations that do not support promo order locking
    }
}
