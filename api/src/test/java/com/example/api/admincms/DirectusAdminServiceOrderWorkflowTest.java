package com.example.api.admincms;

import com.example.api.catalog.DirectusBridgeSecurity;
import com.example.api.admincms.DirectusAdminModels.PromoCodeView;
import com.example.api.notification.NotificationOrchestrator;
import com.example.catalog.repository.ProductRepository;
import com.example.catalog.repository.ProductVariantRepository;
import com.example.catalog.service.CatalogService;
import com.example.catalog.service.InventoryService;
import com.example.common.domain.Money;
import com.example.order.domain.Order;
import com.example.order.repository.OrderRepository;
import com.example.order.service.OrderService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Sort;
import org.springframework.security.access.AccessDeniedException;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DirectusAdminServiceOrderWorkflowTest {

    @Mock
    private OrderRepository orderRepository;
    @Mock
    private OrderService orderService;
    @Mock
    private OrderStatusHistoryRepository orderStatusHistoryRepository;
    @Mock
    private DirectusAdminRoleGuard roleGuard;
    @Mock
    private CatalogueImportJobRepository importJobRepository;
    @Mock
    private CatalogueImportRowRepository importRowRepository;
    @Mock
    private PromotionRepository promotionRepository;
    @Mock
    private PromoCodeRepository promoCodeRepository;
    @Mock
    private TaxConfigurationRepository taxConfigurationRepository;
    @Mock
    private ManagerPaymentLinkRepository managerPaymentLinkRepository;
    @Mock
    private StockAlertSettingsRepository stockAlertSettingsRepository;
    @Mock
    private ProductRepository productRepository;
    @Mock
    private ProductVariantRepository variantRepository;
    @Mock
    private CatalogService catalogService;
    @Mock
    private InventoryService inventoryService;
    @Mock
    private NotificationOrchestrator notificationOrchestrator;

    private DirectusAdminService service;

    @BeforeEach
    void setUp() {
        service = new DirectusAdminService(
                orderRepository,
                orderService,
                orderStatusHistoryRepository,
                roleGuard,
                importJobRepository,
                importRowRepository,
                promotionRepository,
                promoCodeRepository,
                taxConfigurationRepository,
                managerPaymentLinkRepository,
                stockAlertSettingsRepository,
                productRepository,
                variantRepository,
                catalogService,
                inventoryService,
                new ObjectMapper(),
                null,
                notificationOrchestrator,
                null
        );
    }

    @Test
    void listPromoCodesReturnsPaidAndHeldCountsInListOrder() {
        PromoCode held = promoCode("HELD", 4);
        PromoCode available = promoCode("AVAILABLE", 1);
        PromoCodeRepository.ActiveHoldCount count = mock(PromoCodeRepository.ActiveHoldCount.class);
        when(count.getPromoCodeId()).thenReturn(held.getId());
        when(count.getActiveHoldCount()).thenReturn(2L);
        when(promoCodeRepository.findAll(Sort.by(Sort.Direction.DESC, "createdAt")))
                .thenReturn(List.of(held, available));
        when(promoCodeRepository.countActiveHoldsByPromoCode()).thenReturn(List.of(count));

        assertThat(service.listPromoCodes())
                .extracting(PromoCodeView::code, PromoCodeView::redemptionCount, PromoCodeView::activeHoldCount)
                .containsExactly(tuple("HELD", 4, 2L), tuple("AVAILABLE", 1, 0L));
        verify(promoCodeRepository).countActiveHoldsByPromoCode();
        verify(promoCodeRepository, never()).countActiveHolds(any());
    }

    @Test
    void getPromoCodeReturnsItsActiveHoldCount() {
        PromoCode promo = promoCode("HELD", 4);
        when(promoCodeRepository.findById(promo.getId())).thenReturn(Optional.of(promo));
        when(promoCodeRepository.countActiveHolds(promo.getId())).thenReturn(2L);

        PromoCodeView view = service.getPromoCode(promo.getId());

        assertThat(view.redemptionCount()).isEqualTo(4);
        assertThat(view.activeHoldCount()).isEqualTo(2);
        verify(promoCodeRepository, never()).countActiveHoldsByPromoCode();
    }

    private static PromoCode promoCode(String code, int redemptionCount) {
        PromoCode promoCode = new PromoCode();
        promoCode.setId(UUID.randomUUID());
        promoCode.setCode(code);
        promoCode.setRedemptionCount(redemptionCount);
        return promoCode;
    }

    @Test
    void claimOrder_assignsDirectusManagerAndWritesAuditEvent() {
        UUID orderId = UUID.randomUUID();
        Order unassigned = order(orderId, "PENDING", null, null, null);
        Order assigned = order(orderId, "PENDING", "manager@example.test", "manager-user-1", "manager@example.test");
        assigned.setManagerClaimedAt(OffsetDateTime.now());
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(unassigned, assigned);
        when(roleGuard.isManager(principal)).thenReturn(true);
        when(orderRepository.claimDirectusManager(any(), any(), any(), any(), any())).thenReturn(1);
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.claimOrder(orderId, principal);

        assertThat(detail.order().getManagerSubject()).isEqualTo("manager@example.test");
        assertThat(detail.order().getManagerEmail()).isEqualTo("manager@example.test");
        assertThat(detail.order().getManagerDirectusUserId()).isEqualTo("manager-user-1");
        assertThat(detail.order().getManagerClaimedAt()).isNotNull();

        verify(orderRepository).claimDirectusManager(
                any(UUID.class),
                any(String.class),
                any(String.class),
                any(String.class),
                any(OffsetDateTime.class)
        );

        ArgumentCaptor<OrderStatusHistory> eventCaptor = ArgumentCaptor.forClass(OrderStatusHistory.class);
        verify(orderStatusHistoryRepository).save(eventCaptor.capture());
        OrderStatusHistory event = eventCaptor.getValue();
        assertThat(event.getOrderId()).isEqualTo(orderId);
        assertThat(event.getPreviousStatus()).isEqualTo("PENDING");
        assertThat(event.getNextStatus()).isEqualTo("PENDING");
        assertThat(event.getActor()).isEqualTo("manager@example.test");
        assertThat(event.getActorRole()).isEqualTo("manager-role");
        assertThat(event.getNote()).isEqualTo("claimed");
    }

    @Test
    void claimOrder_bySameDirectusUserIsIdempotent() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PENDING", "manager@example.test", "manager-user-1", "manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(order);
        when(roleGuard.isManager(principal)).thenReturn(true);
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.claimOrder(orderId, principal);

        assertThat(detail.order()).isSameAs(order);
        verify(orderRepository, never()).save(any());
        verify(orderStatusHistoryRepository, never()).save(any());
    }

    @Test
    void claimOrder_whenConcurrentClaimWinsReturnsConflict() {
        UUID orderId = UUID.randomUUID();
        Order unassigned = order(orderId, "PENDING", null, null, null);
        Order alreadyClaimed = order(orderId, "PENDING", "other@example.test", "other-user", "other@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(unassigned, alreadyClaimed);
        when(roleGuard.isManager(principal)).thenReturn(true);
        when(orderRepository.claimDirectusManager(any(), any(), any(), any(), any())).thenReturn(0);

        assertThatThrownBy(() -> service.claimOrder(orderId, principal))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("other@example.test");

        verify(orderStatusHistoryRepository, never()).save(any());
    }

    @Test
    void claimOrder_byDifferentManagerReturnsConflict() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PENDING", "other@example.test", "other-user", "other@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(order);
        when(roleGuard.isManager(principal)).thenReturn(true);

        assertThatThrownBy(() -> service.claimOrder(orderId, principal))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("other@example.test");

        verify(orderRepository, never()).save(any());
        verify(orderStatusHistoryRepository, never()).save(any());
    }

    @Test
    void searchOrders_forManagerReturnsOwnAndUnassignedOnly() {
        Order own = order(UUID.randomUUID(), "PENDING", "manager@example.test", "manager-user-1", "manager@example.test");
        Order unassigned = order(UUID.randomUUID(), "PENDING", null, null, null);
        Order other = order(UUID.randomUUID(), "PENDING", "other@example.test", "other-user", "other@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(roleGuard.isManager(principal)).thenReturn(true);
        when(orderRepository.findAllByOrderByOrderDateDesc()).thenReturn(List.of(own, unassigned, other));

        DirectusAdminModels.OrderSearchResponse response = service.searchOrders(null, null, null, null, null, null, principal);

        assertThat(response.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(own.getId(), unassigned.getId());
    }

    @Test
    void claimOrder_rejectsPickerRole() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PAID", null, null, null);
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = pickerPrincipal();

        when(orderService.findById(orderId)).thenReturn(order);
        when(roleGuard.isPicker(principal)).thenReturn(true);

        assertThatThrownBy(() -> service.claimOrder(orderId, principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("cannot claim");

        verify(orderRepository, never()).save(any());
        verify(orderStatusHistoryRepository, never()).save(any());
    }

    @Test
    void updateOrderStatus_allowsPickerQueueTransitionButRejectsCancellation() {
        UUID orderId = UUID.randomUUID();
        Order before = order(orderId, "PAID", null, null, null);
        Order updated = order(orderId, "PROCESSING", null, null, null);
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = pickerPrincipal();

        when(orderService.findById(orderId)).thenReturn(before);
        when(roleGuard.isPicker(principal)).thenReturn(true);
        when(orderService.updateOrderStatus(orderId, "PROCESSING")).thenReturn(updated);
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.updateOrderStatus(orderId, "processing", null, principal);

        assertThat(detail.order().getStatus()).isEqualTo("PROCESSING");

        assertThatThrownBy(() -> service.updateOrderStatus(orderId, "CANCELLED", null, principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Picker can only advance");
    }

    @Test
    void updateOrderStatus_rejectsUnknownStatus() {
        UUID orderId = UUID.randomUUID();
        Order before = order(orderId, "PAID", "manager@example.test", "manager-user-1", "manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(before);

        assertThatThrownBy(() -> service.updateOrderStatus(orderId, "lost", null, principal))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Unsupported order status");

        verify(orderService, never()).updateOrderStatus(any(), any());
    }

    @Test
    void updateOrderStatus_acceptsCompletedAsReceivedAlias() {
        UUID orderId = UUID.randomUUID();
        Order before = order(orderId, "SHIPPED", "manager@example.test", "manager-user-1", "manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderService.findById(orderId)).thenReturn(before);
        when(roleGuard.isManager(principal)).thenReturn(true);
        when(orderService.updateOrderStatus(orderId, "RECEIVED")).thenAnswer(invocation -> {
            before.setStatus("RECEIVED");
            return before;
        });
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.updateOrderStatus(orderId, "completed", null, principal);

        assertThat(detail.order().getStatus()).isEqualTo("RECEIVED");
        verify(orderService).updateOrderStatus(orderId, "RECEIVED");
        ArgumentCaptor<OrderStatusHistory> eventCaptor = ArgumentCaptor.forClass(OrderStatusHistory.class);
        verify(orderStatusHistoryRepository).save(eventCaptor.capture());
        OrderStatusHistory event = eventCaptor.getValue();
        assertThat(event.getPreviousStatus()).isEqualTo("SHIPPED");
        assertThat(event.getNextStatus()).isEqualTo("RECEIVED");
        verify(notificationOrchestrator).orderStatusChanged(before, "SHIPPED");
    }

    @Test
    void clearOrderClaim_isAdminOnlyAndClearsAssignment() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PENDING", "manager@example.test", "manager-user-1", "manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = new DirectusBridgeSecurity.DirectusBridgePrincipal(
                "admin-user-1",
                "admin@example.test",
                "admin@example.test",
                "admin",
                "admin"
        );

        when(roleGuard.isAdmin(admin)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order);
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.clearOrderClaim(orderId, admin);

        assertThat(detail.order().getManagerSubject()).isNull();
        assertThat(detail.order().getManagerEmail()).isNull();
        assertThat(detail.order().getManagerDirectusUserId()).isNull();
        assertThat(detail.order().getManagerClaimedAt()).isNull();
    }

    @Test
    void clearOrderClaim_rejectsManagerRole() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(roleGuard.isAdmin(principal)).thenReturn(false);

        assertThatThrownBy(() -> service.clearOrderClaim(orderId, principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Only administrators");

        verify(orderService, never()).findById(any());
        verify(orderRepository, never()).save(any());
    }

    @Test
    void archiveOrder_isAdminOnlyAndPreservesOrderDetail() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PAID", null, null, null);
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(roleGuard.isAdmin(admin)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order);
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.archiveOrder(orderId, "duplicate test", admin);

        assertThat(detail.order().getArchivedAt()).isNotNull();
        assertThat(detail.order().getArchivedBy()).isEqualTo("admin@example.test");
        assertThat(detail.order().getArchiveReason()).isEqualTo("duplicate test");
        assertThat(detail.order().getStatus()).isEqualTo("PAID");
        verify(orderRepository).save(order);

        ArgumentCaptor<OrderStatusHistory> eventCaptor = ArgumentCaptor.forClass(OrderStatusHistory.class);
        verify(orderStatusHistoryRepository).save(eventCaptor.capture());
        assertThat(eventCaptor.getValue().getNote()).isEqualTo("archived");
        assertThat(eventCaptor.getValue().getNextStatus()).isEqualTo("PAID");
    }

    @Test
    void archiveOrder_rejectsManagerRole() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = managerPrincipal("manager-user-1", "manager@example.test");

        when(roleGuard.isAdmin(principal)).thenReturn(false);

        assertThatThrownBy(() -> service.archiveOrder(orderId, "test", principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Only administrators");

        verify(orderService, never()).findById(any());
        verify(orderRepository, never()).save(any());
    }

    @Test
    void restoreOrder_isAdminOnlyAndClearsArchiveMetadata() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PAID", null, null, null);
        order.setArchivedAt(OffsetDateTime.now());
        order.setArchivedBy("admin@example.test");
        order.setArchiveReason("duplicate test");
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(roleGuard.isAdmin(admin)).thenReturn(true);
        when(orderService.findById(orderId)).thenReturn(order);
        when(orderRepository.save(any(Order.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(orderStatusHistoryRepository.findByOrderIdOrderByCreatedAtAsc(orderId)).thenReturn(List.of());

        DirectusAdminModels.OrderDetail detail = service.restoreOrder(orderId, admin);

        assertThat(detail.order().getArchivedAt()).isNull();
        assertThat(detail.order().getArchivedBy()).isNull();
        assertThat(detail.order().getArchiveReason()).isNull();

        ArgumentCaptor<OrderStatusHistory> eventCaptor = ArgumentCaptor.forClass(OrderStatusHistory.class);
        verify(orderStatusHistoryRepository).save(eventCaptor.capture());
        assertThat(eventCaptor.getValue().getNote()).isEqualTo("archive-restored");
    }

    @Test
    void restoreOrder_rejectsPickerRole() {
        UUID orderId = UUID.randomUUID();
        DirectusBridgeSecurity.DirectusBridgePrincipal principal = pickerPrincipal();

        when(roleGuard.isAdmin(principal)).thenReturn(false);

        assertThatThrownBy(() -> service.restoreOrder(orderId, principal))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Only administrators");

        verify(orderService, never()).findById(any());
        verify(orderRepository, never()).save(any());
    }

    @Test
    void searchOrders_acceptsCommaSeparatedStatusesIncludingRussianAliasesAndCompletedAlias() {
        Order paid = order(UUID.randomUUID(), "PAID", null, null, null);
        Order waitingPayment = order(UUID.randomUUID(), "PENDING", null, null, null);
        Order received = order(UUID.randomUUID(), "RECEIVED", null, null, null);
        Order cancelled = order(UUID.randomUUID(), "CANCELLED", null, null, null);
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(orderRepository.findAllByOrderByOrderDateDesc())
                .thenReturn(List.of(paid, waitingPayment, received, cancelled));
        when(roleGuard.isAdmin(admin)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse all = service.searchOrders(
                "Оплачен, Ожидает оплаты, COMPLETED", null, null, null, null, "all", admin);
        assertThat(all.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(paid.getId(), waitingPayment.getId(), received.getId());
    }

    @Test
    void searchOrders_managerUnassignedAliasMatchesOnlyOrdersWithoutManager() {
        Order noManager = order(UUID.randomUUID(), "PENDING", null, null, null);
        Order directusIdOnly = order(UUID.randomUUID(), "PENDING", null, "directus-user-1", null);
        Order assigned = order(UUID.randomUUID(), "PENDING", "manager-user-1", null, "manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(orderRepository.findAllByOrderByOrderDateDesc()).thenReturn(List.of(noManager, directusIdOnly, assigned));
        when(roleGuard.isAdmin(admin)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse response = service.searchOrders(
                null, "Не назначен", null, null, null, "all", admin);
        assertThat(response.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(noManager.getId());

        DirectusAdminModels.OrderSearchResponse aliasResponse = service.searchOrders(
                null, "__unassigned__", null, null, null, "all", admin);
        assertThat(aliasResponse.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(noManager.getId());
    }

    @Test
    void searchOrders_managerMineAndEmailSubstringFilters() {
        Order mine = order(UUID.randomUUID(), "PENDING", "manager-user-1", "admin-user-1", "manager@example.test");
        Order colleague = order(UUID.randomUUID(), "PENDING", "manager-user-2", null, "colleague@example.test");
        Order sameEmailSubstring = order(UUID.randomUUID(), "PENDING", "manager-user-3", null, "sub.manager@example.test");
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(orderRepository.findAllByOrderByOrderDateDesc()).thenReturn(List.of(mine, colleague, sameEmailSubstring));
        when(roleGuard.isAdmin(admin)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse mineResponse = service.searchOrders(
                null, "__mine__", null, null, null, "all", admin);
        assertThat(mineResponse.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(mine.getId());

        DirectusAdminModels.OrderSearchResponse emailResponse = service.searchOrders(
                null, "manager@example.test", null, null, null, "all", admin);
        assertThat(emailResponse.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(mine.getId(), sameEmailSubstring.getId());
    }

    @Test
    void searchOrders_exactManagerIdPrefixMustNotMatchLongerId() {
        Order exact = order(UUID.randomUUID(), "PENDING", null, "abc", null);
        Order longer = order(UUID.randomUUID(), "PENDING", null, "abcd", null);
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(orderRepository.findAllByOrderByOrderDateDesc()).thenReturn(List.of(exact, longer));
        when(roleGuard.isAdmin(admin)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse response = service.searchOrders(
                null, "id:abc", null, null, null, "all", admin);
        assertThat(response.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(exact.getId());
    }

    @Test
    void searchOrders_combinesStatusManagerActiveAndDateRangeFilters() {
        OffsetDateTime now = OffsetDateTime.now();
        OffsetDateTime from = now.minusDays(5);
        OffsetDateTime to = now.plusDays(1);

        Order match = order(UUID.randomUUID(), "PAID", "manager-user-1", null, "manager@example.test");
        match.setOrderDate(now.minusDays(1));
        Order wrongStatus = order(UUID.randomUUID(), "PENDING", "manager-user-1", null, "manager@example.test");
        wrongStatus.setOrderDate(now.minusDays(1));
        Order wrongManager = order(UUID.randomUUID(), "PAID", "manager-user-2", null, "other@example.test");
        wrongManager.setOrderDate(now.minusDays(1));
        Order outOfRange = order(UUID.randomUUID(), "PAID", "manager-user-1", null, "manager@example.test");
        outOfRange.setOrderDate(now.minusDays(30));
        Order archived = order(UUID.randomUUID(), "PAID", "manager-user-1", null, "manager@example.test");
        archived.setOrderDate(now.minusDays(1));
        archived.setArchivedAt(now);

        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();
        when(orderRepository.findAllByOrderByOrderDateDesc())
                .thenReturn(List.of(match, wrongStatus, wrongManager, outOfRange, archived));
        when(roleGuard.isAdmin(admin)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse response = service.searchOrders(
                "PAID", "manager-user-1", from, to, "customer@example.test", "active", admin);
        assertThat(response.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(match.getId());
    }

    @Test
    void searchOrders_reversedDateRangeThrowsIllegalArgument() {
        OffsetDateTime now = OffsetDateTime.now();
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();
        assertThatThrownBy(() -> service.searchOrders(
                null, null, now, now.minusDays(1), null, "all", admin))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void searchOrders_adminCanSeeArchivedButManagerCannot() {
        Order active = order(UUID.randomUUID(), "PENDING", null, null, null);
        Order archived = order(UUID.randomUUID(), "PAID", null, null, null);
        archived.setArchivedAt(OffsetDateTime.now());
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();
        DirectusBridgeSecurity.DirectusBridgePrincipal manager = managerPrincipal("manager-user-1", "manager@example.test");

        when(orderRepository.findAllByOrderByOrderDateDesc()).thenReturn(List.of(active, archived));
        when(roleGuard.isAdmin(admin)).thenReturn(true);
        when(roleGuard.isAdmin(manager)).thenReturn(false);
        when(roleGuard.isManager(manager)).thenReturn(true);

        DirectusAdminModels.OrderSearchResponse adminResponse = service.searchOrders(null, null, null, null, null, "all", admin);
        DirectusAdminModels.OrderSearchResponse managerResponse = service.searchOrders(null, null, null, null, null, "all", manager);

        assertThat(adminResponse.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(active.getId(), archived.getId());
        assertThat(managerResponse.items())
                .extracting(DirectusAdminModels.OrderSummary::id)
                .containsExactly(active.getId());
    }

    @Test
    void archivedOrderRejectsOperationalMutations() {
        UUID orderId = UUID.randomUUID();
        Order order = order(orderId, "PAID", null, null, null);
        order.setArchivedAt(OffsetDateTime.now());
        DirectusBridgeSecurity.DirectusBridgePrincipal admin = adminPrincipal();

        when(orderService.findById(orderId)).thenReturn(order);

        assertThatThrownBy(() -> service.updateOrderStatus(orderId, "PROCESSING", null, admin))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Archived orders are read-only");
        assertThatThrownBy(() -> service.claimOrder(orderId, admin))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Archived orders are read-only");

        verify(orderRepository, never()).save(any());
    }

    private Order order(UUID id, String status, String managerSubject, String managerDirectusUserId, String managerEmail) {
        Order order = new Order(UUID.randomUUID(), status, Money.of(10_000, "RUB"));
        order.setId(id);
        order.setReceiptEmail("customer@example.test");
        order.setOrderDate(OffsetDateTime.now());
        order.setManagerSubject(managerSubject);
        order.setManagerDirectusUserId(managerDirectusUserId);
        order.setManagerEmail(managerEmail);
        return order;
    }

    private DirectusBridgeSecurity.DirectusBridgePrincipal managerPrincipal(String userId, String email) {
        return new DirectusBridgeSecurity.DirectusBridgePrincipal(userId, email, email, "manager-role", "manager-role");
    }

    private DirectusBridgeSecurity.DirectusBridgePrincipal pickerPrincipal() {
        return new DirectusBridgeSecurity.DirectusBridgePrincipal(
                "picker-user-1",
                "picker@example.test",
                "picker@example.test",
                "picker-role",
                "picker-role"
        );
    }

    private DirectusBridgeSecurity.DirectusBridgePrincipal adminPrincipal() {
        return new DirectusBridgeSecurity.DirectusBridgePrincipal(
                "admin-user-1",
                "admin@example.test",
                "admin@example.test",
                "admin",
                "admin"
        );
    }
}
