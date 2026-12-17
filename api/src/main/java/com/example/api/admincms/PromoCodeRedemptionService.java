package com.example.api.admincms;

import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.order.service.PromoCodeReservation;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.repository.PaymentRepository;
import com.example.payment.service.PromoCodeRedemptionRecorder;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;
import jakarta.transaction.Transactional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.util.Set;
import java.util.UUID;

@Service
public class PromoCodeRedemptionService implements PromoCodeRedemptionRecorder, PromoCodeReservation {

    private static final Set<String> PAID_OR_FULFILLMENT_STATUSES = Set.of(
            "PAID", "PROCESSING", "READY_FOR_PICKUP", "SHIPPED", "DELIVERED", "RECEIVED");

    private final PromoCodeRepository promoCodeRepository;
    private final PaymentRepository paymentRepository;
    private final OrderRepository orderRepository;

    @PersistenceContext
    private EntityManager entityManager;

    public PromoCodeRedemptionService(PromoCodeRepository promoCodeRepository) {
        this(promoCodeRepository, null, null);
    }

    @Autowired
    public PromoCodeRedemptionService(PromoCodeRepository promoCodeRepository,
                                      PaymentRepository paymentRepository,
                                      OrderRepository orderRepository) {
        this.promoCodeRepository = promoCodeRepository;
        this.paymentRepository = paymentRepository;
        this.orderRepository = orderRepository;
    }

    @Override
    @Transactional
    public void recordPaidOrder(Order order) {
        // The order snapshot can retain a typed code that did not determine the checkout discount.
        if (order == null || order.isPromoCodeRedemptionRecorded()
                || order.getId() == null
                || !StringUtils.hasText(order.getPromoCode())
                || !"PROMO_CODE".equals(order.getAppliedCartDiscountType())) {
            return;
        }
        int recorded = promoCodeRepository.recordOrderRedemption(order.getId(), order.getPromoCode());
        if (recorded > 0) {
            order.setPromoCodeRedemptionRecorded(true);
            order.setPromoCodeHoldActive(false);
        }
    }

    @Override
    @Transactional
    public UUID lockForPricing(String code) {
        return promoCodeRepository.lockByCodeForPricing(code);
    }

    @Override
    @Transactional
    public void lockOrderForPayment(Order order) {
        if (order != null && order.getAppliedPromoCodeId() != null) {
            entityManager.refresh(order, LockModeType.PESSIMISTIC_WRITE);
        }
    }

    @Override
    @Transactional
    public void beforeOrderStatusChange(Order order, String targetStatus) {
        if (order == null || order.getAppliedPromoCodeId() == null) {
            return;
        }
        lockOrderForPayment(order);

        if (("PENDING".equals(targetStatus) || "PROCESSING".equals(targetStatus))
                && !order.isPromoCodeRedemptionRecorded()
                && !order.isPromoCodeHoldActive()) {
            throw new IllegalStateException(
                    "Резерв промокода снят. Создайте новый заказ, чтобы применить промокод.");
        }

        if (order.isPromoCodeHoldActive() && targetStatus != null
                && !targetStatus.equals(order.getStatus()) && PAID_OR_FULFILLMENT_STATUSES.contains(targetStatus)) {
            throw new IllegalStateException(
                    "Дождитесь подтверждения оплаты, прежде чем передавать заказ в обработку.");
        }

        if (!order.isPromoCodeHoldActive()
                || !("CANCELLED".equals(targetStatus) || "REFUNDED".equals(targetStatus))) {
            return;
        }

        boolean hasPayment = paymentRepository.existsByOrderIdAndStatusNot(order.getId(), PaymentStatus.CANCELLED);
        if (hasPayment) {
            throw new IllegalStateException(
                    "Сначала завершите или отмените текущий платёж. Промокод пока зарезервирован.");
        }
        int released = orderRepository.releasePromoCodeHold(order.getId());
        if (released > 0) {
            order.setPromoCodeHoldActive(false);
        }
    }
}
