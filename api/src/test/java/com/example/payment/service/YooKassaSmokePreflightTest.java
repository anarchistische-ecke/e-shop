package com.example.payment.service;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.client.ResponseActions;
import org.springframework.web.client.RestTemplate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class YooKassaSmokePreflightTest {

    private static final String BASE_URL = "http://127.0.0.1:18189/v3";
    private static final String SHOP_ID = "1000";
    private static final String SECRET = "test_fixture";
    private static final String AUTH = "Basic " + HttpHeaders.encodeBasicAuth(SHOP_ID, SECRET, null);
    private static final String TEST_SHOP = "{\"account_id\":\"1000\",\"test\":true}";

    private final RestTemplate transport = new RestTemplate();
    private final MockRestServiceServer server = MockRestServiceServer.bindTo(transport).build();

    @Test
    void matchingTestShopIsConfirmedBeforeCreatingPayment() {
        expectShopRead().andRespond(withSuccess(TEST_SHOP, MediaType.APPLICATION_JSON));
        server.expect(requestTo(BASE_URL + "/payments"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header(HttpHeaders.AUTHORIZATION, AUTH))
                .andExpect(header("Idempotence-Key", "smoke-idempotence"))
                .andRespond(withSuccess("{\"id\":\"fake-payment\",\"test\":true}", MediaType.APPLICATION_JSON));

        assertThat(createPayment().id).isEqualTo("fake-payment");
        server.verify();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "{\"account_id\":\"1000\",\"test\":false}",
            "{\"account_id\":\"1000\",\"test\":\"true\"}",
            "{\"account_id\":\"1000\"}",
            "{\"account_id\":\"2000\",\"test\":true}",
            "{\"account_id\":1000,\"test\":true}",
            "{\"test\":true}",
            "not-json",
            ""
    })
    void rejectsUnverifiedShopWithoutPostingPayment(String body) {
        expectShopRead().andRespond(withSuccess(body, MediaType.APPLICATION_JSON));

        assertThatThrownBy(this::createPayment).isInstanceOf(IllegalStateException.class);
        server.verify();
    }

    @Test
    void rejectsRedirectEvenWhenItsBodyLooksValid() {
        expectShopRead().andRespond(withStatus(HttpStatus.FOUND)
                .header(HttpHeaders.LOCATION, BASE_URL + "/other-account")
                .contentType(MediaType.APPLICATION_JSON).body(TEST_SHOP));

        assertThatThrownBy(this::createPayment).isInstanceOf(IllegalStateException.class);
        server.verify();
    }

    @Test
    void rejectsAuthenticationFailureWithoutExposingTheResponse() {
        expectShopRead().andRespond(withStatus(HttpStatus.UNAUTHORIZED)
                .contentType(MediaType.TEXT_PLAIN).body("synthetic provider error body"));

        assertThatThrownBy(this::createPayment).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("HTTP 401").hasMessageNotContaining("synthetic provider error body");
        server.verify();
    }

    @Test
    void rejectsMissingCredentialsAndUnapprovedHostBeforeAnyRequest() {
        assertThatThrownBy(() -> YooKassaLiveSmokeTest.confirmedTestClient(transport, BASE_URL, "", SECRET))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> YooKassaLiveSmokeTest.confirmedTestClient(transport, BASE_URL, SHOP_ID, ""))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> YooKassaLiveSmokeTest.confirmedTestClient(transport,
                "https://unexpected.example.test/v3", SHOP_ID, SECRET)).isInstanceOf(IllegalStateException.class);
        server.verify();
    }

    private ResponseActions expectShopRead() {
        return server.expect(requestTo(BASE_URL + "/me"))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header(HttpHeaders.AUTHORIZATION, AUTH));
    }

    private YooKassaClient.CreatePaymentResponse createPayment() {
        var request = new YooKassaClient.CreatePaymentRequest();
        request.amount = YooKassaClient.Amount.of("2.00", "RUB");
        return YooKassaLiveSmokeTest.confirmedTestClient(transport, BASE_URL, SHOP_ID, SECRET)
                .createPayment(request, "smoke-idempotence");
    }
}
