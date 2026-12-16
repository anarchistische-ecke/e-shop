package com.example.api.content;

import com.example.api.catalog.DirectusBridgeSecurity;
import com.example.catalog.domain.Category;
import com.example.catalog.service.CatalogService;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class CatalogueMediaOwnerBridgeControllerTest {

    private CatalogService catalogService;
    private DirectusBridgeSecurity bridgeSecurity;
    private HttpServletRequest request;
    private CatalogueMediaOwnerBridgeController controller;

    @BeforeEach
    void setUp() {
        catalogService = Mockito.mock(CatalogService.class);
        bridgeSecurity = Mockito.mock(DirectusBridgeSecurity.class);
        request = Mockito.mock(HttpServletRequest.class);
        controller = new CatalogueMediaOwnerBridgeController(catalogService, bridgeSecurity);
    }

    @Test
    void authorizesBeforeReadsWhenAuthorizationThrows() {
        Mockito.doThrow(new ResponseStatusException(HttpStatus.UNAUTHORIZED))
                .when(bridgeSecurity).authorize(request);

        assertThrows(ResponseStatusException.class,
                () -> controller.active(new CatalogueMediaOwnerBridgeController.ActiveRequest(
                        List.of(new CatalogueMediaOwnerBridgeController.Owner("product", "slug"))), request));

        verifyNoInteractions(catalogService);
    }

    @Test
    void returnsFalseForInactiveOrMissing() {
        when(catalogService.hasActiveProductSlug("inactive")).thenReturn(false);
        when(catalogService.getBySlug("missing")).thenReturn(Optional.empty());

        ResponseEntity<CatalogueMediaOwnerBridgeController.ActiveResponse> response = controller.active(
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("product", "inactive"),
                        new CatalogueMediaOwnerBridgeController.Owner("category", "missing"))),
                request);

        assertFalse(response.getBody().active());
        assertTrue(response.getHeaders().getCacheControl().contains("no-store"));
    }

    @Test
    void returnsTrueWhenAnyActive() {
        when(catalogService.hasActiveProductSlug("p1")).thenReturn(false);
        Category category = Mockito.mock(Category.class);
        when(category.isIsActive()).thenReturn(true);
        when(catalogService.getBySlug("c1")).thenReturn(Optional.of(category));

        ResponseEntity<CatalogueMediaOwnerBridgeController.ActiveResponse> response = controller.active(
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("product", "p1"),
                        new CatalogueMediaOwnerBridgeController.Owner("category", "c1"))),
                request);

        assertTrue(response.getBody().active());
    }

    @Test
    void kindIsolationSameSlug() {
        Category category = Mockito.mock(Category.class);
        when(category.isIsActive()).thenReturn(false);
        when(catalogService.getBySlug("shared")).thenReturn(Optional.of(category));
        when(catalogService.hasActiveProductSlug("shared")).thenReturn(true);

        ResponseEntity<CatalogueMediaOwnerBridgeController.ActiveResponse> response = controller.active(
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("category", "shared"),
                        new CatalogueMediaOwnerBridgeController.Owner("product", "shared"))),
                request);

        assertTrue(response.getBody().active());
        verify(catalogService).hasActiveProductSlug("shared");
        verify(catalogService).getBySlug("shared");
    }

    @Test
    void rejectsCapEvenIfFirstActive() {
        when(catalogService.hasActiveProductSlug("p0")).thenReturn(true);
        List<CatalogueMediaOwnerBridgeController.Owner> owners = new java.util.ArrayList<>();
        owners.add(new CatalogueMediaOwnerBridgeController.Owner("product", "p0"));
        for (int i = 1; i < 33; i++) {
            owners.add(new CatalogueMediaOwnerBridgeController.Owner("product", "p" + i));
        }

        ResponseStatusException ex = assertThrows(ResponseStatusException.class,
                () -> controller.active(new CatalogueMediaOwnerBridgeController.ActiveRequest(owners), request));

        assertEquals(HttpStatus.BAD_REQUEST, ex.getStatusCode());
        verify(catalogService, never()).hasActiveProductSlug(Mockito.anyString());
    }

    @Test
    void rejectsMalformedWithoutLookups() {
        List<CatalogueMediaOwnerBridgeController.ActiveRequest> requests = List.of(
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("Product", "slug"))),
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("product", " Slug"))),
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("product", "slug\n"))),
                new CatalogueMediaOwnerBridgeController.ActiveRequest(List.of(
                        new CatalogueMediaOwnerBridgeController.Owner("product", " "))),
                new CatalogueMediaOwnerBridgeController.ActiveRequest(java.util.Collections.singletonList(null)));

        for (CatalogueMediaOwnerBridgeController.ActiveRequest req : requests) {
            assertThrows(ResponseStatusException.class, () -> controller.active(req, request));
        }
        verify(catalogService, never()).hasActiveProductSlug(Mockito.anyString());
        verify(catalogService, never()).getBySlug(Mockito.anyString());
    }
}
