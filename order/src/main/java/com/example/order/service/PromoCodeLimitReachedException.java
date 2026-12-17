package com.example.order.service;

public class PromoCodeLimitReachedException extends IllegalStateException {

    public PromoCodeLimitReachedException() {
        super("Promo code usage limit reached. Refresh checkout totals before continuing.");
    }
}
