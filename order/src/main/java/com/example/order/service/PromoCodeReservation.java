package com.example.order.service;

import com.example.order.domain.Order;

import java.util.UUID;

public interface PromoCodeReservation {
    UUID lockForPricing(String code);

    default void beforeOrderStatusChange(Order order, String target) {
    }
}
