package com.example.api.order;

import com.example.api.admincms.DirectusAdminService;
import com.example.api.auth.MagicLinkService;
import com.example.api.notification.EmailService;
import com.example.api.notification.NotificationOrchestrator;
import com.example.common.domain.Money;
import com.example.customer.domain.Customer;
import com.example.customer.service.CustomerService;
import com.example.order.domain.Order;
import com.example.order.service.OrderService;
import com.example.payment.domain.CheckoutMethod;
import com.example.payment.domain.Payment;
import com.example.payment.domain.PaymentStatus;
import com.example.payment.service.PaymentService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.Instant;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class OrderControllerCheckoutTest {

    @Test
    void publicPaymentAcceptsAnExplicitMethodAndRejectsUnsupportedValues() throws Exception {
        var mapper = new ObjectMapper();
        assertThat(mapper.readValue("{\"paymentMethod\":\"SBERPAY\"}",
                OrderController.PublicPayRequest.class).paymentMethod()).isEqualTo(CheckoutMethod.SBERPAY);
        assertThat(mapper.readValue("{}", OrderController.PublicPayRequest.class).paymentMethod()).isNull();
        for (String value : java.util.List.of("1", "\"unsupported\"")) {
            assertThatThrownBy(() -> mapper.readValue("{\"paymentMethod\":" + value + "}",
                    OrderController.CheckoutRequest.class)).isInstanceOf(com.fasterxml.jackson.core.JsonProcessingException.class);
        }
    }

    @Test
    void publicOrderOnlyShowsTrackingForItsOwnShipment() {
        OrderService orders = mock(OrderService.class);
        NotificationOrchestrator notices = mock(NotificationOrchestrator.class);
        var shipments = mock(com.example.shipment.repository.ShipmentRepository.class);
        var controller = new OrderController(orders, mock(CustomerService.class), mock(PaymentService.class),
                mock(EmailService.class), mock(DirectusAdminService.class), notices);
        controller.setShipmentRepository(shipments);
        Order order = new Order(UUID.randomUUID(), "SHIPPED", Money.of(4200, "RUB"));
        order.setId(UUID.randomUUID());
        order.setShipmentId(UUID.randomUUID());
        when(orders.findByPublicToken("token")).thenReturn(order);
        var shipment = new com.example.shipment.domain.Shipment(UUID.randomUUID(), "carrier", "number");
        when(shipments.findById(order.getShipmentId())).thenReturn(java.util.Optional.of(shipment));
        assertThat(controller.getOrderByToken("token").getBody().getShipping()).isNull();
        shipment.setOrderId(order.getId());
        when(notices.trackingUrl("carrier", "number")).thenReturn("https://example.test/track/number");
        assertThat(controller.getOrderByToken("token").getBody().getShipping())
                .isEqualTo(new Order.ShippingSummary("carrier", "number", "https://example.test/track/number"));
    }

    @Test
    void checkoutNormalizesLocalNumbersAndValidatesOptionalPostalCode() {
        try (var factory = jakarta.validation.Validation.buildDefaultValidatorFactory()) {
            var validator = factory.getValidator();
            for (String input : java.util.List.of("9991234567", "+7 999 123-45-67", "8 (999) 123-45-67")) {
                var request = new OrderController.CheckoutRequest(UUID.randomUUID(), "buyer@example.test",
                        "Customer", input, "Москва, пункт выдачи", null, null, null, null, null, null,
                        new OrderController.AddressPartsRequest("", "Москва", "Пункт выдачи", ""), null, null);
                assertThat(request.phone()).isEqualTo("+79991234567");
                assertThat(validator.validate(request)).isEmpty();
            }
            assertThat(validator.validateValue(OrderController.CheckoutRequest.class, "phone", "1")).isNotEmpty();
            assertThat(validator.validateValue(OrderController.AddressPartsRequest.class, "postalCode", "555")).isNotEmpty();
        }
    }

    @Test
    void checkoutAcceptsIdempotencyKeyFromBodyWhenHeaderIsAbsent() {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                mock(EmailService.class),
                mock(DirectusAdminService.class),
                mock(NotificationOrchestrator.class)
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        Payment payment = new Payment(orderId, Money.of(150000L, "RUB"), "YOOKASSA", PaymentStatus.PENDING);
        payment.setId(UUID.randomUUID());
        payment.setConfirmationUrl("https://yookassa.test/pay");

        when(customerService.findOrCreateByEmail("customer@example.test", null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(
                eq(customer),
                eq("Customer"),
                eq("+79990000000"),
                any(CustomerService.CheckoutAddressSpec.class)
        )).thenReturn(customer);
        when(orderService.acquireCheckoutAttempt(eq("body-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.reserved());
        when(orderService.createOrderFromCartAndCompleteCheckoutAttempt(
                eq("body-key-1"),
                anyString(),
                eq(cartId),
                eq(customerId),
                eq("customer@example.test"),
                isNull(),
                any(OrderService.ContactSpec.class),
                isNull()
        )).thenReturn(order);
        when(paymentService.createYooKassaPayment(
                eq(orderId),
                eq("customer@example.test"),
                eq("https://yug-postel.ru/order/public-token"),
                eq("order-" + orderId),
                eq(false),
                eq(customerId.toString()),
                eq("REDIRECT"), eq(CheckoutMethod.SBP)
        )).thenReturn(payment);

        ResponseEntity<OrderController.OrderCheckoutResponse> response = controller.checkout(
                new OrderController.CheckoutRequest(
                        cartId,
                        "customer@example.test",
                        "Customer",
                        "+79990000000",
                        "Address",
                        "https://yug-postel.ru/order/{token}",
                        "https://yug-postel.ru/order/{token}",
                        "REDIRECT",
                        false,
                        null,
                        "https://yug-postel.ru/account?order={orderId}#orders",
                        new OrderController.AddressPartsRequest("350000", "Krasnodar", "Street 1", "Flat 2"),
                        "body-key-1", CheckoutMethod.SBP
                ),
                null,
                null
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().payment().confirmationUrl()).isEqualTo("https://yookassa.test/pay");
        verify(orderService, never()).completeCheckoutAttempt(anyString(), anyString(), any());
    }

    @Test
    void checkoutReturnsAccountMetadataAndSendsMagicLink() {
        String metrikaClientId = "1786560123456789012";
        String yclid = "12345678901234567890";
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        MagicLinkService magicLinkService = mock(MagicLinkService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                mock(EmailService.class),
                mock(DirectusAdminService.class),
                mock(NotificationOrchestrator.class),
                magicLinkService,
                null,
                new ObjectMapper()
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        customer.setEmail("Customer@Example.Test");
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        Payment payment = new Payment(orderId, Money.of(150000L, "RUB"), "YOOKASSA", PaymentStatus.PENDING);
        payment.setId(UUID.randomUUID());
        payment.setConfirmationUrl("https://yookassa.test/pay");

        when(customerService.findOrCreateByEmail("customer@example.test", null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(
                eq(customer),
                eq("Customer"),
                eq("+79990000000"),
                any(CustomerService.CheckoutAddressSpec.class)
        )).thenReturn(customer);
        when(orderService.acquireCheckoutAttempt(eq("body-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.reserved());
        ArgumentCaptor<OrderService.AnalyticsAttribution> attributionCaptor =
                ArgumentCaptor.forClass(OrderService.AnalyticsAttribution.class);
        when(orderService.createOrderFromCartAndCompleteCheckoutAttempt(
                eq("body-key-1"),
                anyString(),
                eq(cartId),
                eq(customerId),
                eq("customer@example.test"),
                isNull(),
                any(OrderService.ContactSpec.class),
                attributionCaptor.capture()
        )).thenReturn(order);
        when(paymentService.createYooKassaPayment(
                eq(orderId),
                eq("customer@example.test"),
                eq("https://yug-postel.ru/order/public-token"),
                eq("order-" + orderId),
                eq(false),
                eq(customerId.toString()),
                eq("REDIRECT"), eq(CheckoutMethod.SBP)
        )).thenReturn(payment);
        when(magicLinkService.requestMagicLink(
                eq("customer@example.test"),
                eq("https://yug-postel.ru/account?order=" + orderId + "#orders")
        )).thenReturn(MagicLinkService.MagicLinkResult.accepted());

        ResponseEntity<OrderController.OrderCheckoutResponse> response = controller.checkout(
                new OrderController.CheckoutRequest(
                        cartId,
                        "customer@example.test",
                        "Customer",
                        "+79990000000",
                        "Address",
                        "https://yug-postel.ru/order/{token}",
                        "https://yug-postel.ru/order/{token}",
                        "REDIRECT",
                        false,
                        new OrderController.AnalyticsAttributionRequest(
                                metrikaClientId, null, yclid, Map.of("utm_term", "+79990000000"),
                                null, null, null, null, null, null, null, null
                        ),
                        "https://yug-postel.ru/account?order={orderId}#orders",
                        new OrderController.AddressPartsRequest("350000", "Krasnodar", "Street 1", "Flat 2"),
                        "body-key-1", CheckoutMethod.SBP
                ),
                null,
                null
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().account()).isNotNull();
        assertThat(response.getBody().account().status()).isEqualTo(OrderController.CheckoutAccountStatus.MAGIC_LINK_SENT);
        assertThat(response.getBody().account().redirectPath()).isEqualTo("/account?order=" + orderId + "#orders");
        assertThat(response.getBody().account().email()).isEqualTo("customer@example.test");
        OrderService.AnalyticsAttribution attribution = attributionCaptor.getValue();
        assertThat(attribution.metrikaClientId()).isEqualTo(metrikaClientId);
        assertThat(attribution.yclid()).isEqualTo(yclid);
        assertThat(attribution.utmTerm()).isEmpty();
        assertThat(attribution.payloadJson()).contains(metrikaClientId, yclid).doesNotContain("+79990000000");
        verify(customerService).applyCheckoutContact(
                eq(customer),
                eq("Customer"),
                eq("+79990000000"),
                argThat(spec ->
                        "350000".equals(spec.postalCode())
                                && "Krasnodar".equals(spec.city())
                                && "Street 1".equals(spec.street())
                                && "Flat 2".equals(spec.address2())
                )
        );
    }

    @Test
    void checkoutDoesNotReleaseBoundAttemptWhenPaymentCreationFails() {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                mock(EmailService.class),
                mock(DirectusAdminService.class),
                mock(NotificationOrchestrator.class)
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");

        when(customerService.findOrCreateByEmail("customer@example.test", null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(
                eq(customer),
                eq("Customer"),
                eq("+79990000000"),
                any(CustomerService.CheckoutAddressSpec.class)
        )).thenReturn(customer);
        when(orderService.acquireCheckoutAttempt(eq("body-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.reserved());
        when(orderService.createOrderFromCartAndCompleteCheckoutAttempt(
                eq("body-key-1"),
                anyString(),
                eq(cartId),
                eq(customerId),
                eq("customer@example.test"),
                isNull(),
                any(OrderService.ContactSpec.class),
                isNull()
        )).thenReturn(order);
        when(paymentService.createYooKassaPayment(
                eq(orderId),
                eq("customer@example.test"),
                eq("https://yug-postel.ru/order/public-token"),
                eq("order-" + orderId),
                eq(false),
                eq(customerId.toString()),
                eq("REDIRECT"), eq(CheckoutMethod.SBP)
        )).thenThrow(new IllegalStateException("payment unavailable"));

        assertThatThrownBy(() -> controller.checkout(
                new OrderController.CheckoutRequest(
                        cartId,
                        "customer@example.test",
                        "Customer",
                        "+79990000000",
                        "Address",
                        "https://yug-postel.ru/order/{token}",
                        "https://yug-postel.ru/order/{token}",
                        "REDIRECT",
                        false,
                        null,
                        "https://yug-postel.ru/account?order={orderId}#orders",
                        new OrderController.AddressPartsRequest("350000", "Krasnodar", "Street 1", "Flat 2"),
                        "body-key-1", CheckoutMethod.SBP
                ),
                null,
                null
        )).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("payment unavailable");

        verify(orderService, never()).releaseCheckoutAttemptIfUnbound(anyString(), anyString());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void checkoutReplayUsesExistingBoundOrderOnlyWhenTheCartIsEmpty(boolean cartHasItems) {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                mock(EmailService.class),
                mock(DirectusAdminService.class),
                mock(NotificationOrchestrator.class)
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        Payment payment = new Payment(orderId, Money.of(150000L, "RUB"), "YOOKASSA", PaymentStatus.PENDING);
        payment.setConfirmationUrl("https://yookassa.test/pay");

        when(customerService.findOrCreateByEmail("customer@example.test", null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(
                eq(customer),
                eq("Customer"),
                eq("+79990000000"),
                any(CustomerService.CheckoutAddressSpec.class)
        )).thenReturn(customer);
        when(orderService.acquireCheckoutAttempt(eq("body-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.completed(orderId));
        when(orderService.hasUnsubmittedCheckoutItems(cartId)).thenReturn(cartHasItems);
        when(orderService.findOrderByCheckoutAttempt(eq("body-key-1"), anyString())).thenReturn(order);
        when(paymentService.createYooKassaPayment(
                eq(orderId),
                eq("customer@example.test"),
                eq("https://yug-postel.ru/order/public-token"),
                eq("order-" + orderId),
                eq(false),
                eq(customerId.toString()),
                eq("REDIRECT"), eq(CheckoutMethod.SBP)
        )).thenReturn(payment);

        OrderController.CheckoutRequest request = new OrderController.CheckoutRequest(
                cartId,
                "customer@example.test",
                "Customer",
                "+79990000000",
                "Address",
                "https://yug-postel.ru/order/{token}",
                "https://yug-postel.ru/order/{token}",
                "REDIRECT",
                false,
                null,
                "https://yug-postel.ru/account?order={orderId}#orders",
                new OrderController.AddressPartsRequest("350000", "Krasnodar", "Street 1", "Flat 2"),
                "body-key-1", CheckoutMethod.SBP
        );

        if (cartHasItems) {
            assertThatThrownBy(() -> controller.checkout(request, null, null))
                    .isInstanceOf(OrderController.CheckoutCartChangedException.class);
            verify(orderService, never()).findOrderByCheckoutAttempt(anyString(), anyString());
            verify(paymentService, never()).createYooKassaPayment(any(), any(), any(), any(), any(), any(), any(), any());
            return;
        }

        ResponseEntity<OrderController.OrderCheckoutResponse> response = controller.checkout(request, null, null);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().order().getId()).isEqualTo(orderId);
        verify(orderService, never()).createOrderFromCartAndCompleteCheckoutAttempt(
                anyString(),
                anyString(),
                any(),
                any(),
                anyString(),
                any(),
                any(),
                any()
        );
    }

    @Test
    void managerLinkCreatesOrderWithIdempotencyAndCopyOnlyStatus() {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        EmailService emailService = mock(EmailService.class);
        DirectusAdminService directusAdminService = mock(DirectusAdminService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                emailService,
                directusAdminService,
                mock(NotificationOrchestrator.class)
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");

        when(orderService.acquireCheckoutAttempt(eq("manager-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.reserved());
        when(customerService.findOrCreateByEmail("customer@example.test", null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(customer, "Customer", "+79990000000")).thenReturn(customer);
        when(orderService.createOrderFromCartAndCompleteCheckoutAttempt(
                eq("manager-key-1"),
                anyString(),
                eq(cartId),
                eq(customerId),
                eq("customer@example.test"),
                eq("manager-subject"),
                any(OrderService.ContactSpec.class)
        )).thenReturn(order);

        ResponseEntity<OrderController.OrderLinkResponse> response = controller.createManagerLink(
                new OrderController.ManagerLinkRequest(
                        cartId,
                        "customer@example.test",
                        "Customer",
                        "+79990000000",
                        "Address",
                        "https://yug-postel.ru/order/{token}",
                        false,
                        "manager-key-1"
                ),
                managerJwt()
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().orderId()).isEqualTo(orderId);
        assertThat(response.getBody().publicToken()).isEqualTo("public-token");
        assertThat(response.getBody().orderUrl()).isEqualTo("https://yug-postel.ru/order/public-token");
        assertThat(response.getBody().emailSent()).isFalse();
        verify(emailService, never()).sendOrderCreatedEmail(any(), anyString(), any());
        verify(directusAdminService).recordManagerPaymentLink(order, "manager-subject", "manager@example.test", false);
    }

    @Test
    void managerLinkReplayDoesNotSendDuplicateEmail() {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        PaymentService paymentService = mock(PaymentService.class);
        EmailService emailService = mock(EmailService.class);
        DirectusAdminService directusAdminService = mock(DirectusAdminService.class);
        OrderController controller = new OrderController(
                orderService,
                customerService,
                paymentService,
                emailService,
                directusAdminService,
                mock(NotificationOrchestrator.class)
        );
        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");

        when(orderService.acquireCheckoutAttempt(eq("manager-key-1"), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.completed(orderId));
        when(orderService.findOrderByCheckoutAttempt(eq("manager-key-1"), anyString())).thenReturn(order);
        when(directusAdminService.isManagerPaymentLinkSent(orderId)).thenReturn(true);

        ResponseEntity<OrderController.OrderLinkResponse> response = controller.createManagerLink(
                new OrderController.ManagerLinkRequest(
                        cartId,
                        "customer@example.test",
                        "Customer",
                        "+79990000000",
                        "Address",
                        "https://yug-postel.ru/order/{token}",
                        true,
                        "manager-key-1"
                ),
                managerJwt()
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().emailSent()).isTrue();
        verify(emailService, never()).sendOrderCreatedEmail(any(), anyString(), any());
        verify(directusAdminService).recordManagerPaymentLink(order, "manager-subject", "manager@example.test", true);
        verify(orderService, never()).createOrderFromCartAndCompleteCheckoutAttempt(
                anyString(),
                anyString(),
                any(),
                any(),
                anyString(),
                anyString(),
                any()
        );
    }

    @Test
    void managerLinkKeepsTheOrderAndReportsFailedEmailOnCreateAndReplay() {
        OrderService orderService = mock(OrderService.class);
        CustomerService customerService = mock(CustomerService.class);
        DirectusAdminService directusAdminService = mock(DirectusAdminService.class);
        JavaMailSender mailSender = mock(JavaMailSender.class);
        when(mailSender.createMimeMessage()).thenAnswer(invocation ->
                new MimeMessage(Session.getInstance(new Properties())));
        doThrow(new MailSendException("synthetic SMTP refusal")).when(mailSender).send(any(MimeMessage.class));
        EmailService emailService = new EmailService(mailSender);
        ReflectionTestUtils.setField(emailService, "fromAddress", "shop@example.test");
        OrderController controller = new OrderController(orderService, customerService, mock(PaymentService.class),
                emailService, directusAdminService, mock(NotificationOrchestrator.class));

        UUID cartId = UUID.randomUUID();
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Customer customer = new Customer();
        customer.setId(customerId);
        Order order = new Order(customerId, "PENDING", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        String customerEmail = "customer@example.test";
        String phone = "+79990000000";
        String key = "manager-key-mail-refused";
        when(orderService.acquireCheckoutAttempt(eq(key), anyString()))
                .thenReturn(OrderService.CheckoutAttemptState.reserved(), OrderService.CheckoutAttemptState.completed(orderId));
        when(customerService.findOrCreateByEmail(customerEmail, null, null)).thenReturn(customer);
        when(customerService.applyCheckoutContact(customer, "Customer", phone)).thenReturn(customer);
        when(orderService.createOrderFromCartAndCompleteCheckoutAttempt(eq(key), anyString(), eq(cartId),
                eq(customerId), eq(customerEmail), eq("manager-subject"), any(OrderService.ContactSpec.class)))
                .thenReturn(order);
        when(orderService.findOrderByCheckoutAttempt(eq(key), anyString())).thenReturn(order);

        var request = new OrderController.ManagerLinkRequest(cartId, customerEmail, "Customer", phone,
                "Address", "https://example.test/order/{token}", true, key);
        var created = controller.createManagerLink(request, managerJwt());
        var replay = controller.createManagerLink(request, managerJwt());

        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(replay.getStatusCode()).isEqualTo(HttpStatus.OK);
        var expected = new OrderController.OrderLinkResponse(orderId, "public-token",
                "https://example.test/order/public-token", false);
        assertThat(created.getBody()).isEqualTo(expected);
        assertThat(replay.getBody()).isEqualTo(expected);
        verify(mailSender, times(2)).send(any(MimeMessage.class));
        verify(directusAdminService, times(2)).recordManagerPaymentLink(order, "manager-subject", "manager@example.test", false);
        verify(directusAdminService, never()).recordManagerPaymentLink(any(), anyString(), anyString(), eq(true));
        verify(orderService).createOrderFromCartAndCompleteCheckoutAttempt(eq(key), anyString(), eq(cartId),
                eq(customerId), eq(customerEmail), eq("manager-subject"), any(OrderService.ContactSpec.class));
    }

    @Test
    void publicPaymentRefreshMarksManagerPaymentLinkPaidWhenPaymentCompletes() {
        OrderService orderService = mock(OrderService.class);
        PaymentService paymentService = mock(PaymentService.class);
        DirectusAdminService directusAdminService = mock(DirectusAdminService.class);
        OrderController controller = new OrderController(
                orderService,
                mock(CustomerService.class),
                paymentService,
                mock(EmailService.class),
                directusAdminService,
                mock(NotificationOrchestrator.class)
        );
        UUID customerId = UUID.randomUUID();
        UUID orderId = UUID.randomUUID();
        Order order = new Order(customerId, "PAID", Money.of(150000L, "RUB"));
        order.setId(orderId);
        order.setPublicToken("public-token");
        Payment payment = new Payment(orderId, Money.of(150000L, "RUB"), "YOOKASSA", PaymentStatus.COMPLETED);

        when(orderService.findByPublicToken("public-token")).thenReturn(order);
        when(paymentService.refreshLatestYooKassaPaymentForOrder(orderId))
                .thenReturn(new PaymentService.PaymentUpdateResult(payment, true));

        ResponseEntity<Order> response = controller.refreshPaymentByToken("public-token");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        verify(directusAdminService).markManagerPaymentLinkPaid(orderId);
    }

    private Jwt managerJwt() {
        return new Jwt(
                "token",
                Instant.parse("2026-05-11T00:00:00Z"),
                Instant.parse("2026-05-11T01:00:00Z"),
                Map.of("alg", "none"),
                Map.of(
                        "sub", "manager-subject",
                        "email", "manager@example.test",
                        "preferred_username", "manager@example.test"
                )
        );
    }
}
