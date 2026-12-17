package com.example.api.notification;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.domain.Pageable;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.mail.javamail.MimeMessagePreparator;
import org.springframework.test.util.ReflectionTestUtils;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class NotificationDispatcherSmokeTest {
    private static final String MAILPIT = "http://127.0.0.1:18025/api/v1";
    private static final List<String> EXPECTED_SUBJECTS = List.of(
            "Заказ order-1 оплачен",
            "Заказ order-1 отгружен",
            "Решение по возврату RMA-1: Отклонен",
            "Статус заказа order-1: Доставлен",
            "Статус заказа order-1: Получен"
    );
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void dispatchesFiveNtfTemplatesThroughCapturedMailSender() throws Exception {
        List<NotificationOutbox> outboxRows = fiveOutboxFixtures();
        NotificationOutboxRepository repository = mock(NotificationOutboxRepository.class);
        when(repository.findDue(anyCollection(), any(OffsetDateTime.class), eq(3), any(Pageable.class)))
                .thenReturn(outboxRows);
        CapturingMailSender mailSender = new CapturingMailSender();
        EmailService emailService = new EmailService(mailSender);
        ReflectionTestUtils.setField(emailService, "fromAddress", "shop@example.test");

        NotificationDispatcher dispatcher = new NotificationDispatcher(
                repository,
                new NotificationTemplateService(objectMapper),
                emailService,
                new NotificationProperties(),
                new SimpleMeterRegistry()
        );

        assertThat(dispatcher.dispatchDue()).isEqualTo(5);
        assertThat(mailSender.sentMessages).hasSize(5);
        assertThat(mailSender.sentMessages)
                .extracting(message -> {
                    try {
                        return message.getSubject();
                    } catch (Exception ex) {
                        throw new AssertionError(ex);
                    }
                })
                .containsExactlyElementsOf(EXPECTED_SUBJECTS);
        assertThat(outboxRows).allMatch(row -> row.getStatus() == NotificationOutboxStatus.SENT);
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "CMS_NOTIFICATION_SMTP_AUDIT", matches = "1")
    void dispatchesFiveNtfTemplatesToMailpitAndVerifiesSentState() throws Exception {
        List<NotificationOutbox> outboxRows = fiveOutboxFixtures();
        String recipient = "buyer-" + UUID.randomUUID() + "@example.test";
        outboxRows.forEach(row -> row.setRecipient(recipient));
        NotificationOutboxRepository repository = mock(NotificationOutboxRepository.class);
        when(repository.findDue(anyCollection(), any(OffsetDateTime.class), eq(3), any(Pageable.class)))
                .thenAnswer(invocation -> outboxRows.stream()
                        .filter(row -> row.getStatus() == NotificationOutboxStatus.PENDING)
                        .toList());
        JavaMailSenderImpl mailSender = new JavaMailSenderImpl();
        mailSender.setHost("127.0.0.1");
        mailSender.setPort(11025);
        Properties mailProperties = mailSender.getJavaMailProperties();
        mailProperties.put("mail.smtp.connectiontimeout", "5000");
        mailProperties.put("mail.smtp.timeout", "5000");
        mailProperties.put("mail.smtp.writetimeout", "5000");
        EmailService emailService = new EmailService(mailSender);
        ReflectionTestUtils.setField(emailService, "fromAddress", "shop@example.test");

        NotificationDispatcher dispatcher = new NotificationDispatcher(
                repository,
                new NotificationTemplateService(objectMapper),
                emailService,
                new NotificationProperties(),
                new SimpleMeterRegistry()
        );

        assertThat(dispatcher.dispatchDue()).isEqualTo(5);
        assertThat(outboxRows).allMatch(row ->
                row.getStatus() == NotificationOutboxStatus.SENT && row.getSentAt() != null);
        assertThat(dispatcher.dispatchDue()).isZero();

        try (HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build()) {
            JsonNode messages = mailpitGet(client, "/messages?limit=250");
            List<String> subjects = new ArrayList<>();
            for (JsonNode message : messages.path("messages")) {
                if (!recipient.equals(message.at("/To/0/Address").asText())) {
                    continue;
                }
                String id = message.path("ID").asText();
                assertThat(id).matches("[a-zA-Z0-9_-]+");
                JsonNode detail = mailpitGet(client, "/message/" + id);
                String subject = detail.path("Subject").asText();
                subjects.add(subject);
                assertThat(detail.path("To")).hasSize(1);
                assertThat(detail.at("/To/0/Address").asText()).isEqualTo(recipient);
                assertThat(detail.at("/From/Address").asText()).isEqualTo("shop@example.test");
                String marker = subject.contains("RMA-1") ? "RMA-1" : "order-1";
                assertThat(detail.path("Text").asText()).contains(marker);
                assertThat(detail.path("HTML").asText()).contains(marker);
            }
            assertThat(subjects).containsExactlyInAnyOrderElementsOf(EXPECTED_SUBJECTS);
        }
    }

    private JsonNode mailpitGet(HttpClient client, String path) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(MAILPIT + path))
                .timeout(Duration.ofSeconds(5))
                .GET()
                .build();
        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(200);
        return objectMapper.readTree(response.body());
    }

    private List<NotificationOutbox> fiveOutboxFixtures() throws Exception {
        return List.of(
                outbox(NotificationType.ORDER_PAID, "paid", Map.of(
                        "orderId", "order-1",
                        "status", "PAID",
                        "amountFormatted", "100.00 RUB",
                        "receiptRegistration", "succeeded",
                        "items", List.of(Map.of("name", "Комплект", "quantity", 1, "unitAmountFormatted", "100.00 RUB"))
                )),
                outbox(NotificationType.ORDER_SHIPPED, "shipped", Map.of(
                        "orderId", "order-1",
                        "status", "SHIPPED",
                        "amountFormatted", "100.00 RUB",
                        "carrier", "CDEK",
                        "trackingNumber", "TRACK-1",
                        "trackingUrl", "https://track.example.test/TRACK-1"
                )),
                outbox(NotificationType.RMA_DECISION, "rma", Map.of(
                        "orderId", "order-1",
                        "rmaNumber", "RMA-1",
                        "decisionStatus", "REJECTED",
                        "decisionStatusLabel", "Отклонен",
                        "managerComment", "Недостаточно фото"
                )),
                outbox(NotificationType.ORDER_DELIVERED, "delivered", Map.of(
                        "orderId", "order-1",
                        "status", "DELIVERED",
                        "amountFormatted", "100.00 RUB"
                )),
                outbox(NotificationType.ORDER_RECEIVED, "received", Map.of(
                        "orderId", "order-1",
                        "status", "RECEIVED",
                        "amountFormatted", "100.00 RUB"
                ))
        );
    }

    private NotificationOutbox outbox(NotificationType type, String key, Map<String, Object> payload) throws Exception {
        NotificationOutbox outbox = new NotificationOutbox();
        outbox.setType(type);
        outbox.setEventKey(key);
        outbox.setRecipient("buyer@example.test");
        outbox.setStatus(NotificationOutboxStatus.PENDING);
        outbox.setPayloadJson(objectMapper.writeValueAsString(payload));
        outbox.setNextAttemptAt(OffsetDateTime.now().minusSeconds(1));
        return outbox;
    }

    private static class CapturingMailSender implements JavaMailSender {
        private final List<MimeMessage> sentMessages = new ArrayList<>();

        @Override
        public MimeMessage createMimeMessage() {
            return new MimeMessage(Session.getInstance(new Properties()));
        }

        @Override
        public MimeMessage createMimeMessage(InputStream contentStream) throws MailException {
            try {
                return new MimeMessage(Session.getInstance(new Properties()), contentStream);
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
        }

        @Override
        public void send(MimeMessage mimeMessage) throws MailException {
            sentMessages.add(mimeMessage);
        }

        @Override
        public void send(MimeMessage... mimeMessages) throws MailException {
            sentMessages.addAll(List.of(mimeMessages));
        }

        @Override
        public void send(MimeMessagePreparator mimeMessagePreparator) throws MailException {
            MimeMessage message = createMimeMessage();
            try {
                mimeMessagePreparator.prepare(message);
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
            send(message);
        }

        @Override
        public void send(MimeMessagePreparator... mimeMessagePreparators) throws MailException {
            for (MimeMessagePreparator preparator : mimeMessagePreparators) {
                send(preparator);
            }
        }

        @Override
        public void send(SimpleMailMessage simpleMessage) throws MailException {
            throw new UnsupportedOperationException("Simple messages are not used by transactional notifications");
        }

        @Override
        public void send(SimpleMailMessage... simpleMessages) throws MailException {
            throw new UnsupportedOperationException("Simple messages are not used by transactional notifications");
        }
    }
}
