package com.example.payment.repository;

import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PaymentRepository extends JpaRepository<Payment, UUID> {
    Optional<Payment> findByProviderPaymentId(String providerPaymentId);

    Optional<Payment> findTopByOrderIdOrderByPaymentDateDesc(UUID orderId);

    boolean existsByOrderIdAndIdNotAndStatusIn(UUID orderId, UUID paymentId, Collection<PaymentStatus> statuses);

    boolean existsByOrderIdAndStatusNot(UUID orderId, PaymentStatus status);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<Payment> findTopForRefundByOrderIdOrderByPaymentDateDesc(UUID orderId);

    @Query("""
            select p.providerPaymentId
            from Payment p
            where p.status = :status
              and lower(p.receiptRegistration) = 'pending'
              and p.providerPaymentId is not null
              and p.providerPaymentId <> ''
            order by p.paymentDate asc
            """)
    List<String> findProviderPaymentIdsWithPendingReceipt(@Param("status") PaymentStatus status,
                                                          Pageable pageable);

    @Query(value = """
            select p.id as id, p.provider_payment_id as "providerPaymentId"
            from payment p
            join customer_order o on o.id = p.order_id
            where o.promo_code_hold_active = true
              and p.method = 'YOOKASSA'
              and p.status in ('PENDING', 'FAILED', 'CANCELLED')
              and p.provider_payment_id is not null
              and btrim(p.provider_payment_id) <> ''
              and (cast(:afterId as uuid) is null or p.id > cast(:afterId as uuid))
            order by p.id asc
            """, nativeQuery = true)
    List<HeldYooKassaPayment> findHeldYooKassaPaymentsAfter(@Param("afterId") UUID afterId, Pageable pageable);

    interface HeldYooKassaPayment {
        UUID getId();

        String getProviderPaymentId();
    }
}
