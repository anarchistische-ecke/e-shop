package com.example.api.payment;

import com.example.api.admincms.DirectusAdminService;
import com.example.payment.repository.PaymentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

@Service
@ConditionalOnProperty(prefix = "yookassa", name = "enabled", havingValue = "true")
public class YooKassaPromoHoldReconciler {
    private static final Logger log = LoggerFactory.getLogger(YooKassaPromoHoldReconciler.class);
    private static final int BATCH_SIZE = 25;
    private static final long BATCH_BUDGET_NANOS = TimeUnit.SECONDS.toNanos(10);

    private final PaymentRepository paymentRepository;
    private final DirectusAdminService directusAdminService;
    private UUID afterId;

    public YooKassaPromoHoldReconciler(PaymentRepository paymentRepository,
                                       DirectusAdminService directusAdminService) {
        this.paymentRepository = paymentRepository;
        this.directusAdminService = directusAdminService;
    }

    @Scheduled(
            initialDelayString = "${yookassa.promo-hold-reconciliation.initial-delay-ms:60000}",
            fixedDelayString = "${yookassa.promo-hold-reconciliation.fixed-delay-ms:60000}"
    )
    public void scheduledReconcile() {
        reconcileBatch(System::nanoTime);
    }

    void reconcileBatch(LongSupplier nanoTime) {
        var candidates =
                paymentRepository.findHeldYooKassaPaymentsAfter(afterId, PageRequest.of(0, BATCH_SIZE));
        long started = nanoTime.getAsLong();
        for (int index = 0; index < candidates.size(); index++) {
            if (index > 0 && nanoTime.getAsLong() - started >= BATCH_BUDGET_NANOS) {
                return;
            }
            PaymentRepository.HeldYooKassaPayment candidate = candidates.get(index);
            UUID paymentId = candidate.getId();
            afterId = paymentId;
            try {
                directusAdminService.reconcileYooKassaPayment(candidate.getProviderPaymentId());
            } catch (RuntimeException e) {
                log.warn("YooKassa promo hold reconciliation failed for local payment {} ({})",
                        paymentId, e.getClass().getSimpleName());
            }
        }
        if (candidates.size() < BATCH_SIZE) {
            afterId = null;
        }
    }
}
