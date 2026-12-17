package com.example.payment.domain;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/** Redirect methods enabled on this merchant account, in storefront order. */
public enum CheckoutMethod {
    SBP("sbp"), CARD("bank_card"), SBERPAY("sberbank"), YOOMONEY("yoo_money");

    private final String providerType;

    CheckoutMethod(String providerType) {
        this.providerType = providerType;
    }

    public String providerType() {
        return providerType;
    }

    @JsonCreator
    public static CheckoutMethod fromCode(String code) {
        return valueOf(code);
    }

    public static CheckoutMethod fromProvider(String type) {
        return Arrays.stream(values()).filter(method -> method.providerType.equals(type)).findFirst().orElse(null);
    }

    public static List<String> codes() {
        return Arrays.stream(values()).map(Enum::name).toList();
    }

    public String analyticsCode() {
        return name().toLowerCase(Locale.ROOT);
    }
}
