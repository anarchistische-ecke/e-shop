package com.example.api.catalog;

import com.example.api.config.GlobalExceptionHandler;
import com.example.catalog.domain.Product;
import com.example.catalog.service.CatalogService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.Optional;
import java.util.UUID;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class CatalogControllerProductLookupTest {

    @Mock
    private CatalogService catalogService;

    @Mock
    private ProductImageStorageService imageStorageService;

    @Mock
    private CatalogueResponseFactory responseFactory;

    @Mock
    private CataloguePresentationService presentationService;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(new CatalogController(
                catalogService,
                imageStorageService,
                responseFactory,
                presentationService
        )).setControllerAdvice(new GlobalExceptionHandler()).build();
    }

    @Test
    void malformedIdReturnsNotFound() throws Exception {
        mockMvc.perform(get("/products/not-a-uuid"))
                .andExpect(status().isNotFound());
    }

    @Test
    void shortUuidIdReturnsNotFound() throws Exception {
        mockMvc.perform(get("/products/1-1-1-1-1"))
                .andExpect(status().isNotFound());
    }

    @Test
    void missingProductReturnsNotFound() throws Exception {
        UUID id = UUID.fromString("33333333-3333-4333-8333-333333333333");
        when(catalogService.getProduct(id)).thenReturn(Optional.empty());

        mockMvc.perform(get("/products/" + id))
                .andExpect(status().isNotFound());
    }

    @Test
    void inactiveProductReturnsNotFoundByDefault() throws Exception {
        UUID id = UUID.fromString("44444444-4444-4444-8444-444444444444");
        Product product = new Product();
        product.setIsActive(false);
        when(catalogService.getProduct(id)).thenReturn(Optional.of(product));

        mockMvc.perform(get("/products/" + id))
                .andExpect(status().isNotFound());
    }
}
