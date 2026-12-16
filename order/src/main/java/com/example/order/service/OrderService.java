package com.example.order.service;

import com.example.cart.domain.Cart;
import com.example.cart.domain.CartItem;
import com.example.cart.service.CartPricingSummary;
import com.example.cart.service.CartService;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.service.InventoryService;
import com.example.catalog.repository.ProductVariantRepository;
import com.example.common.domain.Money;
import com.example.order.domain.OrderCheckoutAttempt;
import com.example.order.domain.Order;
import com.example.order.domain.OrderItem;
import com.example.order.repository.OrderCheckoutAttemptRepository;
import com.example.order.repository.OrderItemRepository;
import com.example.order.repository.OrderRepository;
import jakarta.transaction.Transactional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@Transactional
public class OrderService {
    private final OrderRepository orderRepository;
    private final OrderItemRepository orderItemRepository;
    private final CartService cartService;
    private final InventoryService inventoryService;
    private final ProductVariantRepository variantRepository;
    private final OrderCheckoutAttemptRepository checkoutAttemptRepository;
    @Nullable
    private final PromoCodeReservation promoCodeReservation;

    public OrderService(OrderRepository orderRepository,
                        OrderItemRepository orderItemRepository,
                        CartService cartService,
                        InventoryService inventoryService,
                        ProductVariantRepository variantRepository,
                        OrderCheckoutAttemptRepository checkoutAttemptRepository) {
        this(orderRepository, orderItemRepository, cartService, inventoryService, variantRepository,
                checkoutAttemptRepository, null);
    }

    @Autowired
    public OrderService(OrderRepository orderRepository,
                        OrderItemRepository orderItemRepository,
                        CartService cartService,
                        InventoryService inventoryService,
                        ProductVariantRepository variantRepository,
                        OrderCheckoutAttemptRepository checkoutAttemptRepository,
                        @Nullable PromoCodeReservation promoCodeReservation) {
        this.orderRepository = orderRepository;
        this.orderItemRepository = orderItemRepository;
        this.cartService = cartService;
        this.inventoryService = inventoryService;
        this.variantRepository = variantRepository;
        this.checkoutAttemptRepository = checkoutAttemptRepository;
        this.promoCodeReservation = promoCodeReservation;
    }

    public Order createOrderFromCart(UUID cartId) {
        return createOrderFromCart(cartId, null, null, null, null);
    }

    public Order createOrderFromCart(UUID cartId, UUID customerIdOverride, String receiptEmail) {
        return createOrderFromCart(cartId, customerIdOverride, receiptEmail, null, null);
    }

    public Order createOrderFromCart(UUID cartId,
                                     UUID customerIdOverride,
                                     String receiptEmail,
                                     String managerSubject) {
        return createOrderFromCart(cartId, customerIdOverride, receiptEmail, managerSubject, null);
    }

    public Order createOrderFromCart(UUID cartId,
                                     UUID customerIdOverride,
                                     String receiptEmail,
                                     String managerSubject,
                                     ContactSpec contactSpec) {
        return createOrderFromCart(cartId, customerIdOverride, receiptEmail, managerSubject, contactSpec, null);
    }

    public Order createOrderFromCart(UUID cartId,
                                     UUID customerIdOverride,
                                     String receiptEmail,
                                     String managerSubject,
                                     ContactSpec contactSpec,
                                     AnalyticsAttribution analyticsAttribution) {
        Cart cart = promoCodeReservation != null ? cartService.getCartForCheckout(cartId) : cartService.getCartById(cartId);
        if (cart.getItems() == null || cart.getItems().isEmpty()) {
            throw new IllegalArgumentException("Cart is empty");
        }
        UUID lockedPromoCodeId = promoCodeReservation != null && StringUtils.hasText(cart.getPromoCode())
                ? promoCodeReservation.lockForPricing(cart.getPromoCode())
                : null;
        CartPricingSummary pricing = promoCodeReservation != null
                ? cartService.calculateCheckoutPricing(cart)
                : cartService.calculateCartPricing(cartId);
        if (StringUtils.hasText(cart.getPromoCode()) && "LIMIT_REACHED".equals(pricing.promoCodeStatus())) {
            throw new PromoCodeLimitReachedException();
        }
        String currency = pricing.finalTotal().getCurrency();
        Money totalMoney = pricing.finalTotal();
        String baseKey = "order-cart-" + cartId;

        UUID customerId = customerIdOverride != null
                ? customerIdOverride
                : cart.getCustomerId();
        if (customerId == null) {
            throw new IllegalArgumentException("Customer is required to create an order");
        }
        Order order = new Order(customerId, "PENDING", totalMoney);
        applyPricingSummary(order, pricing);
        if (promoCodeReservation != null && "PROMO_CODE".equals(pricing.appliedCartDiscountType())) {
            if (lockedPromoCodeId == null) {
                throw new IllegalStateException("Applied promo code could not be reserved");
            }
            order.setAppliedPromoCodeId(lockedPromoCodeId);
            order.setPromoCodeHoldActive(true);
        }
        order.setReceiptEmail(receiptEmail);
        if (contactSpec != null) {
            order.setContactName(contactSpec.customerName());
            order.setContactPhone(contactSpec.phone());
            order.setHomeAddress(contactSpec.homeAddress());
        }
        order.setPublicToken(generatePublicToken());
        order.setManagerSubject(managerSubject);
        applyAnalyticsAttribution(order, analyticsAttribution);

        Map<UUID, CartPricingSummary.CartPricingLine> pricingLines = pricing.items().stream()
                .collect(Collectors.toMap(
                        CartPricingSummary.CartPricingLine::variantId,
                        line -> line,
                        (left, right) -> left
                ));
        for (CartItem ci : cart.getItems()) {
            String itemKey = baseKey + "-" + (ci.getId() != null ? ci.getId() : ci.getVariantId());
            inventoryService.adjustStock(ci.getVariantId(), -ci.getQuantity(), itemKey, "ORDER");
            CartPricingSummary.CartPricingLine pricingLine = pricingLines.get(ci.getVariantId());
            Money unitPrice = pricingLine != null && pricingLine.unitPrice() != null
                    ? pricingLine.unitPrice()
                    : ci.getUnitPrice();
            OrderItem oi = new OrderItem(ci.getVariantId(), ci.getQuantity(), unitPrice);
            if (pricingLine != null) {
                oi.setOriginalUnitPrice(pricingLine.originalUnitPrice());
                oi.setProductSaleDiscount(pricingLine.productSaleDiscount());
                oi.setCartDiscount(pricingLine.cartDiscount());
                oi.setPayableAmount(pricingLine.payableTotal());
                oi.setSalePromotionId(pricingLine.salePromotionId());
                oi.setSalePromotionName(pricingLine.salePromotionName());
            }
            ProductVariant variant = variantRepository.findWithProductById(ci.getVariantId())
                    .orElseThrow(() -> new IllegalArgumentException("Variant not found: " + ci.getVariantId()));
            oi.setVariantName(variant.getName());
            oi.setSku(variant.getSku());
            if (variant.getProduct() != null) {
                oi.setProductName(variant.getProduct().getName());
            }
            order.addItem(oi);
        }

        order = orderRepository.save(order);
        cartService.clearCart(cartId);
        return order;
    }

    private void applyAnalyticsAttribution(Order order, AnalyticsAttribution attribution) {
        if (order == null || attribution == null) {
            return;
        }
        order.setMetrikaClientId(truncate(attribution.metrikaClientId(), 128));
        order.setMetrikaUserId(truncate(attribution.metrikaUserId(), 128));
        order.setYclid(truncate(attribution.yclid(), 256));
        order.setUtmSource(truncate(attribution.utmSource(), 255));
        order.setUtmMedium(truncate(attribution.utmMedium(), 255));
        order.setUtmCampaign(truncate(attribution.utmCampaign(), 255));
        order.setUtmContent(truncate(attribution.utmContent(), 255));
        order.setUtmTerm(truncate(attribution.utmTerm(), 255));
        order.setUtmId(truncate(attribution.utmId(), 255));
        order.setAnalyticsLandingPage(truncate(attribution.landingPage(), 1024));
        order.setAnalyticsCurrentPath(truncate(attribution.currentPath(), 1024));
        order.setAnalyticsReferrer(truncate(attribution.referrer(), 1024));
        order.setAnalyticsSessionStartedAt(attribution.sessionStartedAt());
        order.setAnalyticsPurchaseId(truncate(attribution.purchaseId(), 128));
        order.setAnalyticsPayloadJson(truncate(attribution.payloadJson(), 8192));
    }

    public Order updateAnalyticsAttribution(UUID orderId, AnalyticsAttribution analyticsAttribution) {
        if (orderId == null || analyticsAttribution == null) {
            return orderId == null ? null : findById(orderId);
        }
        Order order = orderRepository.findWithItemsById(orderId)
                .orElseThrow(() -> new IllegalArgumentException("Order not found: " + orderId));
        applyAnalyticsAttribution(order, analyticsAttribution);
        return orderRepository.save(order);
    }

    private String truncate(String value, int maxLength) {
        if (!StringUtils.hasText(value)) {
            return null;
        }
        String normalized = value.trim();
        return normalized.length() > maxLength ? normalized.substring(0, maxLength) : normalized;
    }

    private void applyPricingSummary(Order order, CartPricingSummary pricing) {
        if (order == null || pricing == null) {
            return;
        }
        order.setOriginalSubtotal(pricing.originalSubtotal());
        order.setSaleSubtotal(pricing.saleSubtotal());
        order.setEligibleDiscountSubtotal(pricing.eligibleDiscountSubtotal());
        order.setProductSaleDiscount(pricing.productSaleDiscount());
        order.setCartDiscount(pricing.cartDiscount());
        order.setPromoCodeDiscount(pricing.promoCodeDiscount());
        order.setTotalDiscount(pricing.totalDiscount());
        order.setPromoCode(pricing.promoCode());
        order.setAppliedCartDiscountType(pricing.appliedCartDiscountType());
        order.setAppliedCartDiscountLabel(pricing.appliedCartDiscountLabel());
        order.setDiscountSummary(buildDiscountSummary(pricing));
    }

    private String buildDiscountSummary(CartPricingSummary pricing) {
        return "originalSubtotal=" + amount(pricing.originalSubtotal())
                + ";saleSubtotal=" + amount(pricing.saleSubtotal())
                + ";eligibleDiscountSubtotal=" + amount(pricing.eligibleDiscountSubtotal())
                + ";productSaleDiscount=" + amount(pricing.productSaleDiscount())
                + ";cartDiscount=" + amount(pricing.cartDiscount())
                + ";promoCode=" + nullToEmpty(pricing.promoCode())
                + ";promoCodeStatus=" + nullToEmpty(pricing.promoCodeStatus())
                + ";appliedCartDiscountType=" + nullToEmpty(pricing.appliedCartDiscountType())
                + ";finalTotal=" + amount(pricing.finalTotal());
    }

    private String amount(Money money) {
        return money == null ? "0" : money.getAmount() + " " + money.getCurrency();
    }

    private String nullToEmpty(String value) {
        return value == null ? "" : value;
    }

    public Order updateOrderStatus(UUID orderId, String status) {
        Order order = orderRepository.findWithItemsById(orderId)
                .orElseThrow(() -> new IllegalArgumentException("Order not found: " + orderId));
        String normalizedStatus = normalizeStatusAlias(status);
        if (promoCodeReservation != null) {
            promoCodeReservation.beforeOrderStatusChange(order, normalizedStatus);
        }
        String previousStatus = order.getStatus();
        order.setStatus(normalizedStatus);
        order = orderRepository.save(order);
        if (shouldRestock(previousStatus, normalizedStatus)) {
            restockOrderItems(order, "ORDER_STATUS_" + normalizedStatus, "restock-" + orderId + "-" + normalizedStatus.toLowerCase(Locale.ROOT));
        }
        return order;
    }

    public void restockOrderItems(UUID orderId, String reason, String idempotencyPrefix) {
        if (orderId == null) {
            return;
        }
        Order order = orderRepository.findWithItemsById(orderId)
                .orElseThrow(() -> new IllegalArgumentException("Order not found: " + orderId));
        restockOrderItems(order, reason, idempotencyPrefix);
    }

    private void restockOrderItems(Order order, String reason, String idempotencyPrefix) {
        if (order == null || order.getItems() == null || order.getItems().isEmpty()) {
            return;
        }
        String baseKey = idempotencyPrefix != null && !idempotencyPrefix.isBlank()
                ? idempotencyPrefix
                : "restock-" + order.getId();
        for (OrderItem item : order.getItems()) {
            String key = baseKey + "-" + item.getVariantId();
            inventoryService.adjustStock(item.getVariantId(), item.getQuantity(), key, reason);
        }
    }

    private boolean shouldRestock(String previousStatus, String nextStatus) {
        if (nextStatus == null) {
            return false;
        }
        if (!"CANCELLED".equalsIgnoreCase(nextStatus) && !"REFUNDED".equalsIgnoreCase(nextStatus)) {
            return false;
        }
        if (previousStatus == null) {
            return true;
        }
        return !previousStatus.equalsIgnoreCase(nextStatus);
    }

    private String normalizeStatusAlias(String status) {
        if (!StringUtils.hasText(status)) {
            return status;
        }
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        return "COMPLETED".equals(normalized) ? "RECEIVED" : normalized;
    }

    public List<Order> getOrdersByCustomerId(UUID customerId) {
        return orderRepository.findByCustomerId(customerId);
    }

    public List<Order> getAllOrders() {
        return orderRepository.findAllByOrderByOrderDateDesc();
    }

    public Order findById(UUID id) {
        return orderRepository.findWithItemsById(id)
                .orElseThrow(() -> new IllegalArgumentException("Order not found: " + id));
    }

    public Order findByPublicToken(String token) {
        if (token == null || token.isBlank()) {
            throw new IllegalArgumentException("Order token is required");
        }
        return orderRepository.findByPublicToken(token)
                .orElseThrow(() -> new IllegalArgumentException("Order not found"));
    }

    public CheckoutAttemptState acquireCheckoutAttempt(String keyValue, String requestHash) {
        validateCheckoutAttemptInput(keyValue, requestHash);
        OrderCheckoutAttempt existing = checkoutAttemptRepository.findByKeyValue(keyValue).orElse(null);
        if (existing != null) {
            assertCheckoutAttemptHash(existing, requestHash);
            return existing.getOrderId() == null
                    ? CheckoutAttemptState.inProgress()
                    : CheckoutAttemptState.completed(existing.getOrderId());
        }

        try {
            checkoutAttemptRepository.save(new OrderCheckoutAttempt(keyValue, requestHash));
            return CheckoutAttemptState.reserved();
        } catch (DataIntegrityViolationException ex) {
            OrderCheckoutAttempt raceWinner = checkoutAttemptRepository.findByKeyValue(keyValue)
                    .orElseThrow(() -> new IllegalStateException("Checkout idempotency key conflict"));
            assertCheckoutAttemptHash(raceWinner, requestHash);
            return raceWinner.getOrderId() == null
                    ? CheckoutAttemptState.inProgress()
                    : CheckoutAttemptState.completed(raceWinner.getOrderId());
        }
    }

    public boolean hasUnsubmittedCheckoutItems(UUID cartId) {
        return cartService.hasItems(cartId);
    }

    public void completeCheckoutAttempt(String keyValue, String requestHash, UUID orderId) {
        validateCheckoutAttemptInput(keyValue, requestHash);
        if (orderId == null) {
            throw new IllegalArgumentException("Order id is required to complete checkout attempt");
        }
        OrderCheckoutAttempt attempt = checkoutAttemptRepository.findByKeyValue(keyValue)
                .orElseThrow(() -> new IllegalStateException("Checkout idempotency key is not reserved"));
        assertCheckoutAttemptHash(attempt, requestHash);
        if (attempt.getOrderId() != null && !attempt.getOrderId().equals(orderId)) {
            throw new IllegalArgumentException("Idempotency key is already linked to another order");
        }
        attempt.setOrderId(orderId);
        checkoutAttemptRepository.save(attempt);
    }

    public Order createOrderFromCartAndCompleteCheckoutAttempt(String keyValue,
                                                               String requestHash,
                                                               UUID cartId,
                                                               UUID customerIdOverride,
                                                               String receiptEmail,
                                                               String managerSubject,
                                                               ContactSpec contactSpec) {
        return createOrderFromCartAndCompleteCheckoutAttempt(
                keyValue,
                requestHash,
                cartId,
                customerIdOverride,
                receiptEmail,
                managerSubject,
                contactSpec,
                null
        );
    }

    public Order createOrderFromCartAndCompleteCheckoutAttempt(String keyValue,
                                                               String requestHash,
                                                               UUID cartId,
                                                               UUID customerIdOverride,
                                                               String receiptEmail,
                                                               String managerSubject,
                                                               ContactSpec contactSpec,
                                                               AnalyticsAttribution analyticsAttribution) {
        validateCheckoutAttemptInput(keyValue, requestHash);
        OrderCheckoutAttempt attempt = checkoutAttemptRepository.findByKeyValue(keyValue)
                .orElseThrow(() -> new IllegalStateException("Checkout idempotency key is not reserved"));
        assertCheckoutAttemptHash(attempt, requestHash);
        if (attempt.getOrderId() != null) {
            return findById(attempt.getOrderId());
        }

        Order order = createOrderFromCart(cartId, customerIdOverride, receiptEmail, managerSubject, contactSpec, analyticsAttribution);
        attempt.setOrderId(order.getId());
        checkoutAttemptRepository.save(attempt);
        return order;
    }

    public void releaseCheckoutAttemptIfUnbound(String keyValue, String requestHash) {
        if (!StringUtils.hasText(keyValue) || !StringUtils.hasText(requestHash)) {
            return;
        }
        OrderCheckoutAttempt attempt = checkoutAttemptRepository.findByKeyValue(keyValue).orElse(null);
        if (attempt == null) {
            return;
        }
        assertCheckoutAttemptHash(attempt, requestHash);
        if (attempt.getOrderId() == null) {
            checkoutAttemptRepository.deleteUnboundAttempt(attempt.getId(), requestHash);
        }
    }

    public Order findOrderByCheckoutAttempt(String keyValue, String requestHash) {
        validateCheckoutAttemptInput(keyValue, requestHash);
        OrderCheckoutAttempt attempt = checkoutAttemptRepository.findByKeyValue(keyValue)
                .orElseThrow(() -> new IllegalArgumentException("Checkout idempotency key not found"));
        assertCheckoutAttemptHash(attempt, requestHash);
        if (attempt.getOrderId() == null) {
            throw new IllegalStateException("Checkout request is already being processed");
        }
        return findById(attempt.getOrderId());
    }

    private void validateCheckoutAttemptInput(String keyValue, String requestHash) {
        if (!StringUtils.hasText(keyValue)) {
            throw new IllegalArgumentException("Idempotency key is required");
        }
        if (!StringUtils.hasText(requestHash)) {
            throw new IllegalArgumentException("Checkout request hash is required");
        }
    }

    private void assertCheckoutAttemptHash(OrderCheckoutAttempt attempt, String requestHash) {
        if (attempt == null) {
            return;
        }
        if (!Objects.equals(attempt.getRequestHash(), requestHash)) {
            throw new IllegalArgumentException("Idempotency key is already used with a different payload");
        }
    }

    private String generatePublicToken() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    public record ContactSpec(String customerName, String phone, String homeAddress) {}

    public record AnalyticsAttribution(
            String metrikaClientId,
            String metrikaUserId,
            String yclid,
            String utmSource,
            String utmMedium,
            String utmCampaign,
            String utmContent,
            String utmTerm,
            String utmId,
            String landingPage,
            String currentPath,
            String referrer,
            OffsetDateTime sessionStartedAt,
            String purchaseId,
            String payloadJson
    ) {}

    public record CheckoutAttemptState(CheckoutAttemptStatus status, UUID orderId) {
        public static CheckoutAttemptState reserved() {
            return new CheckoutAttemptState(CheckoutAttemptStatus.RESERVED, null);
        }

        public static CheckoutAttemptState inProgress() {
            return new CheckoutAttemptState(CheckoutAttemptStatus.IN_PROGRESS, null);
        }

        public static CheckoutAttemptState completed(UUID orderId) {
            return new CheckoutAttemptState(CheckoutAttemptStatus.COMPLETED, orderId);
        }
    }

    public enum CheckoutAttemptStatus {
        RESERVED,
        IN_PROGRESS,
        COMPLETED
    }
}
