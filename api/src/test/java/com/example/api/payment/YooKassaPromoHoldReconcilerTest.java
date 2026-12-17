package com.example.api.payment;

import com.example.api.admincms.DirectusAdminService;
import com.example.payment.repository.PaymentRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.data.domain.PageRequest;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class YooKassaPromoHoldReconcilerTest {
    private static final PageRequest BATCH = PageRequest.of(0, 25);

    @Mock
    private PaymentRepository paymentRepository;
    @Mock
    private DirectusAdminService directusAdminService;

    @Test
    void advancesKeysetAfterFullBatchEvenWhenLastProviderCallbackThrows() {
        YooKassaPromoHoldReconciler reconciler =
                new YooKassaPromoHoldReconciler(paymentRepository, directusAdminService);
        List<PaymentRepository.HeldYooKassaPayment> page = candidates(25);
        UUID lastPaymentId = page.getLast().getId();
        String lastProviderId = page.getLast().getProviderPaymentId();

        when(paymentRepository.findHeldYooKassaPaymentsAfter(null, BATCH)).thenReturn(page);
        doThrow(new RuntimeException("provider failure"))
                .when(directusAdminService).reconcileYooKassaPayment(lastProviderId);

        reconciler.scheduledReconcile();

        verify(paymentRepository).findHeldYooKassaPaymentsAfter(null, BATCH);
        verify(directusAdminService, times(25)).reconcileYooKassaPayment(any());
        verify(directusAdminService).reconcileYooKassaPayment(lastProviderId);

        when(paymentRepository.findHeldYooKassaPaymentsAfter(lastPaymentId, BATCH))
                .thenReturn(List.of());

        reconciler.scheduledReconcile();

        verify(paymentRepository).findHeldYooKassaPaymentsAfter(lastPaymentId, BATCH);
        verify(directusAdminService, times(25)).reconcileYooKassaPayment(any());
    }

    @Test
    void wrapsToBeginningAfterSubsequentShortPage() {
        YooKassaPromoHoldReconciler reconciler =
                new YooKassaPromoHoldReconciler(paymentRepository, directusAdminService);
        List<PaymentRepository.HeldYooKassaPayment> fullPage = candidates(25);
        UUID lastPaymentId = fullPage.getLast().getId();
        PaymentRepository.HeldYooKassaPayment shortPageCandidate =
                candidate(UUID.fromString("00000000-0000-0000-0000-000000000099"), "yk-short-99");

        when(paymentRepository.findHeldYooKassaPaymentsAfter(null, BATCH)).thenReturn(fullPage);
        when(paymentRepository.findHeldYooKassaPaymentsAfter(lastPaymentId, BATCH))
                .thenReturn(List.of(shortPageCandidate));

        reconciler.scheduledReconcile();
        reconciler.scheduledReconcile();
        reconciler.scheduledReconcile();

        verify(directusAdminService).reconcileYooKassaPayment("yk-short-99");
        verify(paymentRepository, times(2)).findHeldYooKassaPaymentsAfter(null, BATCH);
    }

    @Test
    void doesNotInvokeProviderCallbackForEmptyPage() {
        YooKassaPromoHoldReconciler reconciler =
                new YooKassaPromoHoldReconciler(paymentRepository, directusAdminService);
        when(paymentRepository.findHeldYooKassaPaymentsAfter(null, BATCH)).thenReturn(List.of());

        reconciler.scheduledReconcile();

        verify(paymentRepository).findHeldYooKassaPaymentsAfter(null, BATCH);
        verifyNoInteractions(directusAdminService);
    }

    @Test
    void resumesFromLastAttemptedPaymentWhenBudgetEndsPartwayThroughShortPage() {
        YooKassaPromoHoldReconciler reconciler =
                new YooKassaPromoHoldReconciler(paymentRepository, directusAdminService);
        var shortPage = candidates(3);
        var lastAttempted = shortPage.get(1);
        var deferred = shortPage.get(2);
        AtomicLong nanoTime = new AtomicLong();
        when(paymentRepository.findHeldYooKassaPaymentsAfter(null, BATCH)).thenReturn(shortPage);
        when(paymentRepository.findHeldYooKassaPaymentsAfter(lastAttempted.getId(), BATCH))
                .thenReturn(List.of(deferred));
        doAnswer(invocation -> {
            nanoTime.addAndGet(TimeUnit.SECONDS.toNanos(10));
            return null;
        }).when(directusAdminService).reconcileYooKassaPayment(lastAttempted.getProviderPaymentId());

        reconciler.reconcileBatch(nanoTime::get);

        verify(directusAdminService, times(2)).reconcileYooKassaPayment(any());
        verify(directusAdminService, never()).reconcileYooKassaPayment(deferred.getProviderPaymentId());

        reconciler.reconcileBatch(nanoTime::get);

        verify(paymentRepository).findHeldYooKassaPaymentsAfter(lastAttempted.getId(), BATCH);
        verify(directusAdminService).reconcileYooKassaPayment(deferred.getProviderPaymentId());
    }

    @Test
    void conditionalBeanIsDisabledWhenPropertyIsFalse() {
        contextRunner()
                .withPropertyValues("yookassa.enabled=false")
                .run(context -> assertThat(context).doesNotHaveBean(YooKassaPromoHoldReconciler.class));
    }

    @Test
    void conditionalBeanIsDisabledWhenPropertyIsMissing() {
        contextRunner()
                .run(context -> assertThat(context).doesNotHaveBean(YooKassaPromoHoldReconciler.class));
    }

    @Test
    void conditionalBeanIsEnabledWhenPropertyIsTrue() {
        contextRunner()
                .withPropertyValues("yookassa.enabled=true")
                .run(context -> assertThat(context).hasSingleBean(YooKassaPromoHoldReconciler.class));
    }

    private static ApplicationContextRunner contextRunner() {
        return new ApplicationContextRunner()
                .withBean(PaymentRepository.class, () -> mock(PaymentRepository.class))
                .withBean(DirectusAdminService.class, () -> mock(DirectusAdminService.class))
                .withUserConfiguration(YooKassaPromoHoldReconciler.class);
    }

    private static List<PaymentRepository.HeldYooKassaPayment> candidates(int count) {
        List<PaymentRepository.HeldYooKassaPayment> result = new ArrayList<>(count);
        for (int i = 0; i < count; i++) {
            UUID id = UUID.fromString(String.format("00000000-0000-0000-0000-%012d", i + 1));
            result.add(candidate(id, "yk-provider-" + (i + 1)));
        }
        return result;
    }

    private static PaymentRepository.HeldYooKassaPayment candidate(UUID id, String providerId) {
        return new PaymentRepository.HeldYooKassaPayment() {
            @Override
            public UUID getId() {
                return id;
            }

            @Override
            public String getProviderPaymentId() {
                return providerId;
            }
        };
    }
}
