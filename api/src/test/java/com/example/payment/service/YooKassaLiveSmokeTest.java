package com.example.payment.service;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.util.ReflectionUtils;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.lang.reflect.Field;
import java.math.BigDecimal;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

class YooKassaLiveSmokeTest {

    private static final String TEST_CARD_NO_3DS = "5555555555554444";
    private static final String DEFAULT_BASE_URL = "https://api.yookassa.ru/v3";

    @Test
    void liveTestContourPaymentReceiptAndPartialRefundReceipt() throws Exception {
        Assumptions.assumeTrue("true".equalsIgnoreCase(System.getenv("RUN_YOOKASSA_LIVE_TESTS")),
                "Set RUN_YOOKASSA_LIVE_TESTS=true to run the YooKassa test-contour smoke test.");
        String shopId = System.getenv("YOOKASSA_SHOP_ID");
        String secretKey = System.getenv("YOOKASSA_SECRET_KEY");
        String baseUrl = System.getenv("YOOKASSA_BASE_URL");
        YooKassaClient client = confirmedTestClient(newRestTemplate(),
                StringUtils.hasText(baseUrl) ? baseUrl : DEFAULT_BASE_URL, shopId, secretKey);

        String publicToken = UUID.randomUUID().toString();
        YooKassaClient.CreatePaymentRequest paymentRequest = new YooKassaClient.CreatePaymentRequest();
        paymentRequest.amount = YooKassaClient.Amount.of("2.00", "RUB");
        paymentRequest.capture = true;
        paymentRequest.description = "YooKassa live smoke " + publicToken;
        paymentRequest.paymentMethodData = YooKassaClient.PaymentMethodData.bankCard(
                YooKassaClient.BankCardData.of(TEST_CARD_NO_3DS, "2030", "12", "123", "YOO TEST")
        );
        paymentRequest.confirmation = YooKassaClient.Confirmation.redirect("https://example.test/yookassa-return");
        paymentRequest.metadata = YooKassaClient.Metadata.of(publicToken, publicToken);
        paymentRequest.receipt = receipt("YooKassa smoke item", "2.00");

        YooKassaClient.CreatePaymentResponse payment = createPayment(client, paymentRequest, "live-payment-" + publicToken);
        YooKassaClient.CreatePaymentResponse current = waitForTerminalPaymentStatus(client, payment.id);
        String paymentReceiptRegistration = firstText(payment.receiptRegistration, current.receiptRegistration);
        YooKassaClient.PaymentMethod paymentMethod = current.paymentMethod != null
                ? current.paymentMethod
                : payment.paymentMethod;

        assertThat(current.id).isEqualTo(payment.id);
        assertThat(Boolean.TRUE.equals(current.test) || Boolean.TRUE.equals(payment.test))
                .as("YooKassa must create this payment in test contour")
                .isTrue();
        assertThat(paymentReceiptRegistration)
                .as("Receipt registration must be present for payment %s (status %s). Check the YooKassa test shop Online-Kassa settings if this fails.",
                        current.id,
                        current.status)
                .isIn("pending", "succeeded");
        assertThat(paymentMethod).isNotNull();
        assertThat(paymentMethod.type).isEqualTo("bank_card");
        assertThat(paymentMethod.card).isNotNull();
        assertThat(paymentMethod.card.first6).isEqualTo("555555");
        assertThat(paymentMethod.card.last4).isEqualTo("4444");

        Assumptions.assumeTrue("succeeded".equalsIgnoreCase(current.status),
                "Payment did not finish synchronously; partial refund smoke is skipped for status " + current.status + ".");

        YooKassaClient.CreateRefundRequest refundRequest = new YooKassaClient.CreateRefundRequest();
        refundRequest.paymentId = current.id;
        refundRequest.amount = YooKassaClient.Amount.of("1.00", "RUB");
        refundRequest.metadata = YooKassaClient.Metadata.of(publicToken, publicToken);
        refundRequest.receipt = receipt("YooKassa smoke partial refund", "1.00");

        YooKassaClient.RefundResponse refund = createRefund(client, refundRequest, "live-refund-" + publicToken);
        YooKassaClient.RefundResponse currentRefund = waitForTerminalRefundStatus(client, refund.id);
        String refundReceiptRegistration = firstText(refund.receiptRegistration, currentRefund.receiptRegistration);
        assertThat(refund.id).isNotBlank();
        assertThat(currentRefund.paymentId).isEqualTo(current.id);
        assertThat(currentRefund.status.toLowerCase(Locale.ROOT)).isIn("pending", "succeeded");
        assertThat(refundReceiptRegistration)
                .as("Refund receipt registration must be present for refund %s (status %s). Check the YooKassa test shop Online-Kassa settings if this fails.",
                        currentRefund.id,
                        currentRefund.status)
                .isIn("pending", "succeeded");
    }

    static YooKassaClient confirmedTestClient(RestTemplate restTemplate, String baseUrl,
                                              String shopId, String secretKey) {
        if (!StringUtils.hasText(shopId) || !StringUtils.hasText(secretKey)) {
            throw new IllegalStateException("Set YOOKASSA_SHOP_ID and YOOKASSA_SECRET_KEY for the test shop.");
        }
        String accountId = shopId.trim();
        String key = secretKey.trim();
        String endpoint = normalizeBaseUrl(baseUrl);
        HttpHeaders headers = new HttpHeaders();
        headers.setBasicAuth(accountId, key);
        headers.setAccept(List.of(MediaType.APPLICATION_JSON));

        ResponseEntity<JsonNode> response;
        try {
            response = restTemplate.exchange(URI.create(endpoint + "/me"), HttpMethod.GET,
                    new HttpEntity<>(headers), JsonNode.class);
        } catch (RestClientResponseException error) {
            throw new IllegalStateException("YooKassa test-shop preflight returned HTTP " + error.getStatusCode().value());
        } catch (RestClientException error) {
            throw new IllegalStateException("YooKassa test-shop preflight request failed.");
        }
        JsonNode body = response.getBody();
        if (!response.getStatusCode().is2xxSuccessful() || body == null
                || !accountId.equals(body.path("account_id").textValue())
                || !body.path("test").isBoolean() || !body.path("test").booleanValue()) {
            throw new IllegalStateException("YooKassa preflight did not confirm the configured shop is a test shop.");
        }

        YooKassaClient client = new YooKassaClient(restTemplate);
        setClientField(client, "baseUrl", endpoint);
        setClientField(client, "shopId", accountId);
        setClientField(client, "secretKey", key);
        return client;
    }

    private static void setClientField(YooKassaClient client, String name, String value) {
        Field field = ReflectionUtils.findField(YooKassaClient.class, name);
        ReflectionUtils.makeAccessible(field);
        ReflectionUtils.setField(field, client, value);
    }

    private static RestTemplate newRestTemplate() {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory() {
            @Override
            protected void prepareConnection(HttpURLConnection connection, String httpMethod) throws IOException {
                super.prepareConnection(connection, httpMethod);
                connection.setInstanceFollowRedirects(false);
            }
        };
        factory.setConnectTimeout(10_000);
        factory.setReadTimeout(15_000);
        return new RestTemplate(factory);
    }

    private static String normalizeBaseUrl(String baseUrl) {
        String normalized = baseUrl.trim().replaceFirst("/+$", "");
        if (DEFAULT_BASE_URL.equals(normalized) || "https://api.yookassa.ru:443/v3".equals(normalized)) {
            return DEFAULT_BASE_URL;
        }
        URI uri;
        try {
            uri = URI.create(normalized);
        } catch (IllegalArgumentException error) {
            throw new IllegalStateException("Invalid YOOKASSA_BASE_URL.");
        }
        if ("http".equals(uri.getScheme()) && ("127.0.0.1".equals(uri.getHost()) || "[::1]".equals(uri.getHost()))
                && uri.getPort() > 0 && uri.getPort() <= 65535 && uri.getRawUserInfo() == null
                && uri.getRawQuery() == null && uri.getRawFragment() == null
                && uri.getRawPath().matches("(/[A-Za-z0-9_-]+)*")) {
            return normalized;
        }
        throw new IllegalStateException("YOOKASSA_BASE_URL must point to the official API or an HTTP loopback test server.");
    }

    private YooKassaClient.CreatePaymentResponse createPayment(YooKassaClient client,
                                                              YooKassaClient.CreatePaymentRequest request,
                                                              String idempotencyKey) {
        try {
            YooKassaClient.CreatePaymentResponse response = client.createPayment(request, idempotencyKey);
            assertThat(response).isNotNull();
            assertThat(response.id).isNotBlank();
            return response;
        } catch (RestClientResponseException error) {
            return fail("YooKassa test-contour payment creation returned HTTP " + error.getStatusCode().value());
        }
    }

    private YooKassaClient.RefundResponse createRefund(YooKassaClient client,
                                                       YooKassaClient.CreateRefundRequest request,
                                                       String idempotencyKey) {
        try {
            YooKassaClient.RefundResponse response = client.createRefund(request, idempotencyKey);
            assertThat(response).isNotNull();
            return response;
        } catch (RestClientResponseException error) {
            return fail("YooKassa test-contour refund creation returned HTTP " + error.getStatusCode().value());
        }
    }

    private YooKassaClient.CreatePaymentResponse waitForTerminalPaymentStatus(YooKassaClient client,
                                                                             String paymentId) throws InterruptedException {
        YooKassaClient.CreatePaymentResponse current = client.getPayment(paymentId);
        for (int attempt = 0; attempt < 10 && isPending(current); attempt++) {
            Thread.sleep(1_000L);
            current = client.getPayment(paymentId);
        }
        return current;
    }

    private YooKassaClient.RefundResponse waitForTerminalRefundStatus(YooKassaClient client,
                                                                      String refundId) throws InterruptedException {
        YooKassaClient.RefundResponse current = client.getRefund(refundId);
        for (int attempt = 0; attempt < 10 && current != null && "pending".equalsIgnoreCase(current.status); attempt++) {
            Thread.sleep(1_000L);
            current = client.getRefund(refundId);
        }
        return current;
    }

    private boolean isPending(YooKassaClient.CreatePaymentResponse payment) {
        return payment == null
                || payment.status == null
                || "pending".equalsIgnoreCase(payment.status)
                || "waiting_for_capture".equalsIgnoreCase(payment.status);
    }

    private String firstText(String first, String second) {
        if (StringUtils.hasText(first)) {
            return first.trim();
        }
        return StringUtils.hasText(second) ? second.trim() : null;
    }

    private YooKassaClient.Receipt receipt(String description, String value) {
        YooKassaClient.Receipt receipt = new YooKassaClient.Receipt();
        receipt.customer = new YooKassaClient.ReceiptCustomer();
        receipt.customer.email = "yookassa-smoke@example.test";
        receipt.taxSystemCode = 1;

        YooKassaClient.ReceiptItem item = new YooKassaClient.ReceiptItem();
        item.description = description;
        item.quantity = BigDecimal.ONE;
        item.amount = YooKassaClient.Amount.of(value, "RUB");
        item.vatCode = 1;
        item.paymentMode = "full_prepayment";
        item.paymentSubject = "commodity";
        receipt.items = List.of(item);
        return receipt;
    }
}
