package com.example.api.marketing;

import com.example.api.notification.NotificationService;
import com.example.api.notification.NotificationType;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.util.HexFormat;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class MarketingSubscriptionServiceTest {

    @Test
    void signupStoresOnlyTokenHashesAndEnqueuesDurableConfirmation() {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription inserted = new MarketingSubscription();
        inserted.setId(UUID.randomUUID());
        inserted.setEmail("buyer@example.com");
        when(repository.findByEmail("buyer@example.com")).thenReturn(Optional.empty(), Optional.of(inserted));
        when(repository.save(inserted)).thenReturn(inserted);
        MarketingSubscriptionService service = new MarketingSubscriptionService(
                repository,
                notifications,
                "https://shop.example"
        );

        service.requestSubscription("  Buyer@Example.COM ", true, "home_newsletter");

        verify(repository).insertIfAbsent(any(UUID.class), eq("buyer@example.com"), eq("2026-07-v1"));
        ArgumentCaptor<MarketingSubscription> captor =
                ArgumentCaptor.forClass(MarketingSubscription.class);
        verify(repository).save(captor.capture());
        MarketingSubscription saved = captor.getValue();
        assertThat(saved.getEmail()).isEqualTo("buyer@example.com");
        assertThat(saved.getStatus()).isEqualTo(MarketingSubscriptionStatus.PENDING);
        assertThat(saved.getConsentVersion()).isEqualTo("2026-07-v1");
        assertThat(saved.getConfirmationTokenHash()).hasSize(64);
        assertThat(saved.getUnsubscribeTokenHash()).hasSize(64);
        assertThat(saved.getConfirmationExpiresAt())
                .isAfter(saved.getRequestedAt().plusHours(23));
        verify(notifications).enqueueOnceInCurrentTransaction(
                eq(NotificationType.MARKETING_CONFIRMATION),
                any(String.class),
                eq("marketing_subscription"),
                eq(saved.getId()),
                eq("buyer@example.com"),
                any()
        );
    }

    @Test
    void duplicatePendingSignupHonorsTenMinuteCooldownWithoutDisclosureWork() {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription pending = new MarketingSubscription();
        pending.setEmail("buyer@example.com");
        pending.setStatus(MarketingSubscriptionStatus.PENDING);
        pending.setRequestedAt(OffsetDateTime.now().minusMinutes(2));
        when(repository.findByEmail("buyer@example.com")).thenReturn(Optional.of(pending));
        MarketingSubscriptionService service = new MarketingSubscriptionService(
                repository,
                notifications,
                "https://shop.example"
        );

        service.requestSubscription("buyer@example.com", true, "footer");

        verify(repository, never()).save(any());
        verify(notifications, never()).enqueueOnceInCurrentTransaction(
                any(), any(), any(), any(), any(), any()
        );
    }

    @Test
    void confirmationHandlesExpiryAndIsIdempotentAfterActivation() {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription subscription = new MarketingSubscription();
        subscription.setStatus(MarketingSubscriptionStatus.PENDING);
        subscription.setConfirmationExpiresAt(OffsetDateTime.now().minusMinutes(1));
        when(repository.findByConfirmationTokenHash(any(String.class)))
                .thenReturn(Optional.of(subscription));
        MarketingSubscriptionService service = new MarketingSubscriptionService(
                repository,
                notifications,
                "https://shop.example"
        );

        assertThat(service.confirm("expired-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.EXPIRED);
        verify(repository, never()).save(any());

        subscription.setConfirmationExpiresAt(OffsetDateTime.now().plusHours(2));
        assertThat(service.confirm("valid-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.CONFIRMED);
        assertThat(subscription.getStatus()).isEqualTo(MarketingSubscriptionStatus.ACTIVE);
        verify(repository).save(subscription);

        assertThat(service.confirm("valid-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.CONFIRMED);
    }

    @Test
    void unsubscribeIsIdempotentAndEnqueuesOneConfirmationMessage() {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription subscription = new MarketingSubscription();
        subscription.setId(UUID.randomUUID());
        subscription.setEmail("buyer@example.com");
        subscription.setStatus(MarketingSubscriptionStatus.ACTIVE);
        subscription.setConfirmationTokenHash("old-confirmation-hash");
        subscription.setConfirmationExpiresAt(OffsetDateTime.now().plusHours(2));
        subscription.setUnsubscribeTokenHash("unsubscribe-hash");
        when(repository.findByUnsubscribeTokenHash(any(String.class)))
                .thenReturn(Optional.of(subscription));
        when(repository.save(subscription)).thenReturn(subscription);
        MarketingSubscriptionService service = new MarketingSubscriptionService(
                repository,
                notifications,
                "https://shop.example"
        );

        assertThat(service.unsubscribe("unsubscribe-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.UNSUBSCRIBED);
        assertThat(subscription.getConfirmationTokenHash()).isNull();
        assertThat(subscription.getConfirmationExpiresAt()).isNull();
        assertThat(subscription.getUnsubscribeTokenHash()).isEqualTo("unsubscribe-hash");
        OffsetDateTime unsubscribedAt = subscription.getUnsubscribedAt();
        assertThat(service.unsubscribe("unsubscribe-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.UNSUBSCRIBED);
        assertThat(subscription.getUnsubscribedAt()).isEqualTo(unsubscribedAt);

        verify(repository).save(subscription);
        verify(notifications).enqueueOnceInCurrentTransaction(
                eq(NotificationType.MARKETING_UNSUBSCRIBE),
                any(String.class),
                eq("marketing_subscription"),
                eq(subscription.getId()),
                eq(subscription.getEmail()),
                any()
        );
    }

    @Test
    void legacyUnsubscribedAddressWithUnexpiredConfirmationStaysUnsubscribed() {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription subscription = new MarketingSubscription();
        subscription.setStatus(MarketingSubscriptionStatus.UNSUBSCRIBED);
        subscription.setConfirmationExpiresAt(OffsetDateTime.now().plusHours(2));
        OffsetDateTime unsubscribedAt = OffsetDateTime.now().minusMinutes(2);
        subscription.setUnsubscribedAt(unsubscribedAt);
        when(repository.findByConfirmationTokenHash(any(String.class))).thenReturn(Optional.of(subscription));
        MarketingSubscriptionService service = new MarketingSubscriptionService(repository, notifications, "https://shop.example");

        assertThat(service.confirm("legacy-confirmation-token"))
                .isEqualTo(MarketingSubscriptionService.TokenResult.INVALID);
        assertThat(subscription.getStatus()).isEqualTo(MarketingSubscriptionStatus.UNSUBSCRIBED);
        assertThat(subscription.getUnsubscribedAt()).isEqualTo(unsubscribedAt);
        verify(repository, never()).save(any());
        verify(notifications, never()).enqueueOnceInCurrentTransaction(any(), any(), any(), any(), any(), any());
    }

    @Test
    void freshConsentRequiresTheNewConfirmationToken() throws Exception {
        MarketingSubscriptionRepository repository = mock(MarketingSubscriptionRepository.class);
        NotificationService notifications = mock(NotificationService.class);
        MarketingSubscription subscription = new MarketingSubscription();
        subscription.setId(UUID.randomUUID());
        subscription.setEmail("buyer@example.com");
        subscription.setStatus(MarketingSubscriptionStatus.UNSUBSCRIBED);
        subscription.setConfirmationTokenHash(hashToken("old-confirmation-token"));
        when(repository.findByEmail(subscription.getEmail())).thenReturn(Optional.of(subscription));
        when(repository.save(subscription)).thenReturn(subscription);
        when(repository.findByConfirmationTokenHash(any(String.class))).thenAnswer(invocation ->
                Optional.of(subscription).filter(row ->
                        invocation.<String>getArgument(0).equals(row.getConfirmationTokenHash())));
        MarketingSubscriptionService service = new MarketingSubscriptionService(repository, notifications, "https://shop.example");

        service.requestSubscription(subscription.getEmail(), true, "home_newsletter");

        assertThat(subscription.getStatus()).isEqualTo(MarketingSubscriptionStatus.PENDING);
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(notifications).enqueueOnceInCurrentTransaction(eq(NotificationType.MARKETING_CONFIRMATION), any(),
                eq("marketing_subscription"), eq(subscription.getId()), eq(subscription.getEmail()), payload.capture());
        String confirmationUrl = (String) ((Map<?, ?>) payload.getValue()).get("confirmationUrl");
        String newToken = URI.create(confirmationUrl).getQuery().substring("token=".length());
        assertThat(subscription.getConfirmationTokenHash()).isEqualTo(hashToken(newToken));
        assertThat(service.confirm("old-confirmation-token")).isEqualTo(MarketingSubscriptionService.TokenResult.INVALID);
        assertThat(subscription.getStatus()).isEqualTo(MarketingSubscriptionStatus.PENDING);
        assertThat(service.confirm(newToken)).isEqualTo(MarketingSubscriptionService.TokenResult.CONFIRMED);
        assertThat(subscription.getStatus()).isEqualTo(MarketingSubscriptionStatus.ACTIVE);
    }

    private static String hashToken(String token) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.getBytes(StandardCharsets.UTF_8)));
    }
}
