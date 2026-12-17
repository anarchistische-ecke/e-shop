package com.example.order.service;

import com.example.cart.domain.Cart;
import com.example.cart.domain.CartItem;
import com.example.cart.service.CartPricingSummary;
import com.example.cart.service.CartService;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.repository.ProductVariantRepository;
import com.example.common.domain.Money;
import com.example.catalog.service.InventoryService;
import com.example.order.domain.Order;
import com.example.order.repository.OrderCheckoutAttemptRepository;
import com.example.order.repository.OrderItemRepository;
import com.example.order.repository.OrderRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class OrderServicePromoReservationTest {

    private OrderRepository orderRepository;
    private OrderItemRepository orderItemRepository;
    private CartService cartService;
    private InventoryService inventoryService;
    private ProductVariantRepository variantRepository;
    private OrderCheckoutAttemptRepository checkoutAttemptRepository;
    private PromoCodeReservation promoCodeReservation;
    private OrderService orderService;

    private UUID cartId;
    private UUID variantId;
    private UUID promoCodeId;
    private Cart cart;

    @BeforeEach
    void setUp() {
        orderRepository = mock(OrderRepository.class);
        orderItemRepository = mock(OrderItemRepository.class);
        cartService = mock(CartService.class);
        inventoryService = mock(InventoryService.class);
        variantRepository = mock(ProductVariantRepository.class);
        checkoutAttemptRepository = mock(OrderCheckoutAttemptRepository.class);
        promoCodeReservation = mock(PromoCodeReservation.class);

        orderService = new OrderService(
                orderRepository,
                orderItemRepository,
                cartService,
                inventoryService,
                variantRepository,
                checkoutAttemptRepository,
                promoCodeReservation
        );

        cartId = UUID.randomUUID();
        variantId = UUID.randomUUID();
        promoCodeId = UUID.randomUUID();

        cart = new Cart(UUID.randomUUID());
        cart.setPromoCode("PROMO10");
        cart.addItem(new CartItem(variantId, 1, Money.of(1000L, "RUB")));

        when(cartService.getCartForCheckout(cartId)).thenReturn(cart);

        ProductVariant variant = new ProductVariant("SKU-1", "Variant One", Money.of(1000L, "RUB"), 10);
        when(variantRepository.findWithProductById(variantId)).thenReturn(Optional.of(variant));
    }

    @Test
    void locksPromoCodeBeforeFinalPricingAndMarksOrderHoldActiveWhenPromoApplied() {
        when(promoCodeReservation.lockForPricing("PROMO10")).thenReturn(promoCodeId);
        when(cartService.calculateCheckoutPricing(cart))
                .thenReturn(pricingSummary("PROMO_CODE", "APPLIED"));

        orderService.createOrderFromCart(cartId);

        InOrder order = inOrder(promoCodeReservation, cartService);
        order.verify(promoCodeReservation).lockForPricing("PROMO10");
        order.verify(cartService).calculateCheckoutPricing(cart);

        ArgumentCaptor<Order> savedOrder = ArgumentCaptor.forClass(Order.class);
        verify(orderRepository).save(savedOrder.capture());
        assertEquals(promoCodeId, savedOrder.getValue().getAppliedPromoCodeId());
        assertTrue(savedOrder.getValue().isPromoCodeHoldActive());
    }

    @Test
    void doesNotApplyPromoWhenFinalPricingTypeIsNotPromoCode() {
        when(promoCodeReservation.lockForPricing("PROMO10")).thenReturn(promoCodeId);
        when(cartService.calculateCheckoutPricing(cart))
                .thenReturn(pricingSummary("CART_THRESHOLD", null));

        orderService.createOrderFromCart(cartId);

        InOrder order = inOrder(promoCodeReservation, cartService);
        order.verify(promoCodeReservation).lockForPricing("PROMO10");
        order.verify(cartService).calculateCheckoutPricing(cart);

        ArgumentCaptor<Order> savedOrder = ArgumentCaptor.forClass(Order.class);
        verify(orderRepository).save(savedOrder.capture());
        assertNull(savedOrder.getValue().getAppliedPromoCodeId());
        assertFalse(savedOrder.getValue().isPromoCodeHoldActive());
    }

    @Test
    void failsBeforeInventoryAndSaveWhenPricingClaimsPromoButLockReturnedNull() {
        when(promoCodeReservation.lockForPricing("PROMO10")).thenReturn(null);
        when(cartService.calculateCheckoutPricing(cart))
                .thenReturn(pricingSummary("PROMO_CODE", "APPLIED"));

        assertThrows(IllegalStateException.class, () -> orderService.createOrderFromCart(cartId));

        verify(inventoryService, never()).adjustStock(any(), anyInt(), anyString(), anyString());
        verify(orderRepository, never()).save(any());
    }

    @Test
    void exhaustedAttachedPromoPreservesCartAndDoesNotCreateOrMutateOrder() {
        when(promoCodeReservation.lockForPricing("PROMO10")).thenReturn(promoCodeId);
        when(cartService.calculateCheckoutPricing(cart))
                .thenReturn(pricingSummary(null, "LIMIT_REACHED"));

        assertThrows(PromoCodeLimitReachedException.class, () -> orderService.createOrderFromCart(cartId));

        verify(inventoryService, never()).adjustStock(any(), anyInt(), anyString(), anyString());
        verify(orderRepository, never()).save(any());
        verify(cartService, never()).clearCart(cartId);
    }

    private CartPricingSummary pricingSummary(String type, String status) {
        Money subtotal = Money.of(1_000, "RUB");
        Money zero = Money.of(0, "RUB");
        Money discount = Money.of(100, "RUB");
        boolean promoApplied = "PROMO_CODE".equals(type);
        Money appliedDiscount = type == null ? zero : discount;

        return new CartPricingSummary(
                subtotal, subtotal, subtotal, zero,
                "CART_THRESHOLD".equals(type) ? discount : zero,
                promoApplied ? discount : zero,
                appliedDiscount, appliedDiscount,
                Money.of(subtotal.getAmount() - appliedDiscount.getAmount(), "RUB"),
                type, type, "PROMO10", status, promoApplied, List.of());
    }
}
