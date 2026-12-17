package com.example.api.catalog;

import com.example.catalog.domain.Brand;
import com.example.catalog.domain.Category;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.service.CatalogService;
import com.example.common.domain.Money;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.hamcrest.Matchers.hasLength;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@ExtendWith(MockitoExtension.class)
class CatalogueListingControllerTest {

    @Mock
    private CatalogService catalogService;

    @Mock
    private CatalogueResponseFactory responseFactory;

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(
                new CatalogueListingController(catalogService, responseFactory, new CatalogueLeadPhotoProperties())
        ).build();
    }

    @Test
    void returnsOneCompactPageWithPreFilterFacets() throws Exception {
        Category category = new Category("КПБ", "", "kpb", null);
        category.setId(UUID.randomUUID());
        category.setFullPath("kpb");
        Brand brand = new Brand("Cozy", "", "cozy");
        brand.setId(UUID.randomUUID());

        Product first = product("Сатиновый комплект", "satin-set", brand, category, 320_000L, 7);
        first.setDescription("<p>" + "мягкий сатин ".repeat(30) + "</p>");
        Product second = product("Льняной комплект", "linen-set", brand, category, 590_000L, 0);
        ProductImage image = new ProductImage(first, "https://cdn.example/first.jpg", "first", 0);
        image.setId(UUID.randomUUID());

        when(catalogService.getProducts("kpb", null)).thenReturn(List.of(first, second));
        when(catalogService.getPrimaryProductImages(List.of(first.getId(), second.getId()), java.util.Map.of()))
                .thenReturn(java.util.Map.of(first.getId(), image));
        when(catalogService.listAllInCategory()).thenReturn(List.of(category));
        when(catalogService.getBySlug("kpb")).thenReturn(java.util.Optional.of(category));
        when(responseFactory.catalogueVariantMapper()).thenReturn(this::variantResponse);
        when(responseFactory.toImageResponse(image)).thenReturn(imageResponse(image));
        when(responseFactory.deserializeSpecifications(any())).thenReturn(List.of());

        mockMvc.perform(get("/catalogue/listing")
                        .param("category", "kpb")
                        .param("inStock", "true")
                        .param("page", "0")
                        .param("size", "1"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=60, public"))
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].name").value("Сатиновый комплект"))
                .andExpect(jsonPath("$.items[0].images.length()").value(1))
                .andExpect(jsonPath("$.items[0].variants.length()").value(1))
                .andExpect(jsonPath("$.items[0].summary").value(hasLength(160)))
                .andExpect(jsonPath("$.items[0].badges[0]").value("in_stock"))
                .andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.facets.price.minMinor").value(320_000L))
                .andExpect(jsonPath("$.facets.price.maxMinor").value(590_000L))
                .andExpect(jsonPath("$.facets.brands[0].count").value(2));
    }

    @Test
    void sameVariantMustSatisfySizePriceAndStockFilters() throws Exception {
        Category category = new Category("КПБ", "", "kpb", null);
        category.setId(UUID.randomUUID());
        category.setFullPath("kpb");
        Brand brand = new Brand("Cozy", "", "cozy");
        brand.setId(UUID.randomUUID());

        Product matching = product("Евро комплект", "euro-set", brand, category, 300_000L, 0);
        matching.getVariants().clear();
        ProductVariant matchingEuro = variant("Евро", 450_000L, 4);
        ProductVariant matchingCheap = variant("Полуторный", 250_000L, 9);
        matching.addVariant(matchingEuro);
        matching.addVariant(matchingCheap);

        Product mismatched = product("Евро разнесённый", "euro-split", brand, category, 0, 0);
        mismatched.getVariants().clear();
        ProductVariant expensiveEuro = variant("Евро", 450_000L, 0);
        ProductVariant cheapInStock = variant("Полуторный", 250_000L, 9);
        mismatched.addVariant(expensiveEuro);
        mismatched.addVariant(cheapInStock);

        when(catalogService.getProducts("kpb", null)).thenReturn(List.of(matching, mismatched));
        when(catalogService.getPrimaryProductImages(any(), any())).thenReturn(java.util.Map.of());
        when(catalogService.listAllInCategory()).thenReturn(List.of(category));
        when(catalogService.getBySlug("kpb")).thenReturn(java.util.Optional.of(category));
        when(responseFactory.catalogueVariantMapper()).thenReturn(this::variantResponse);
        when(responseFactory.deserializeSpecifications(any())).thenReturn(List.of());

        mockMvc.perform(get("/catalogue/listing")
                        .param("category", "kpb")
                        .param("bedSize", "euro")
                        .param("minPriceMinor", "400000")
                        .param("maxPriceMinor", "500000")
                        .param("inStock", "true")
                        .param("page", "0")
                        .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].name").value("Евро комплект"))
                .andExpect(jsonPath("$.items[0].price.amount").value(450_000L))
                .andExpect(jsonPath("$.items[0].variants[0].name").value("Евро"))
                .andExpect(jsonPath("$.totalItems").value(1));
    }

    @Test
    void aliasKazanovoUsesKazanovBrandMapping() throws Exception {
        Category category = new Category("КПБ", "", "kpb", null);
        category.setId(UUID.randomUUID());
        category.setFullPath("kpb");
        Brand kazanov = new Brand("KAZANOV.A", "", "kazanov-a");
        kazanov.setId(UUID.randomUUID());

        Product matching = product("Сатиновый комплект", "kazanova-set", kazanov, category, 320_000L, 5);

        when(catalogService.getProducts("kpb", null)).thenReturn(List.of(matching));
        when(catalogService.getPrimaryProductImages(any(), any())).thenReturn(java.util.Map.of());
        when(catalogService.listAllInCategory()).thenReturn(List.of(category));
        when(catalogService.getBySlug("kpb")).thenReturn(java.util.Optional.of(category));
        when(responseFactory.catalogueVariantMapper()).thenReturn(this::variantResponse);
        when(responseFactory.deserializeSpecifications(any())).thenReturn(List.of());

        mockMvc.perform(get("/catalogue/listing")
                        .param("category", "kpb")
                        .param("q", "Казанова")
                        .param("page", "0")
                        .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].name").value("Сатиновый комплект"))
                .andExpect(jsonPath("$.items[0].badges[0]").value("in_stock"));
    }

    @Test
    void recommendedOrderAvoidsConsecutiveSameCollectionForParenthesizedColors() throws Exception {
        Category category = new Category("КПБ", "", "kpb", null);
        category.setId(UUID.randomUUID());
        category.setFullPath("kpb");
        Brand brand = new Brand("Cozy", "", "cozy");
        brand.setId(UUID.randomUUID());

        Product first = product("Blamange (жемчуг) ЕВРО", "blamange-zhemchug", brand, category, 320_000L, 7);
        Product second = product("Blamange (капучино)", "blamange-kapuchino", brand, category, 320_000L, 7);
        Product third = product("Corsica Village", "corsica-village", brand, category, 320_000L, 7);

        when(catalogService.getProducts("kpb", null)).thenReturn(List.of(first, second, third));
        when(catalogService.getPrimaryProductImages(any(), any())).thenReturn(java.util.Map.of());
        when(catalogService.listAllInCategory()).thenReturn(List.of(category));
        when(catalogService.getBySlug("kpb")).thenReturn(java.util.Optional.of(category));
        when(responseFactory.catalogueVariantMapper()).thenReturn(this::variantResponse);
        when(responseFactory.deserializeSpecifications(any())).thenReturn(List.of());

        mockMvc.perform(get("/catalogue/listing")
                        .param("category", "kpb")
                        .param("page", "0")
                        .param("size", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(3))
                .andExpect(jsonPath("$.items[0].name").value("Blamange (жемчуг) ЕВРО"))
                .andExpect(jsonPath("$.items[1].name").value("Corsica Village"))
                .andExpect(jsonPath("$.items[2].name").value("Blamange (капучино)"));
    }

    private ProductVariant variant(String name, long amount, int stock) {
        ProductVariant variant = new ProductVariant(
                name,
                name,
                Money.of(amount, "RUB"),
                stock
        );
        variant.setId(UUID.randomUUID());
        return variant;
    }

    private Product product(
            String name,
            String slug,
            Brand brand,
            Category category,
            long amount,
            int stock
    ) {
        Product product = new Product(name, name, slug);
        product.setId(UUID.randomUUID());
        product.setBrand(brand);
        product.setCategories(Set.of(category));
        ProductVariant variant = new ProductVariant(
                slug.toUpperCase(),
                "Основной",
                Money.of(amount, "RUB"),
                stock
        );
        variant.setId(UUID.randomUUID());
        product.addVariant(variant);
        return product;
    }

    private CatalogController.VariantResponse variantResponse(ProductVariant variant) {
        CatalogController.VariantResponse response = new CatalogController.VariantResponse();
        response.setId(variant.getId());
        response.setName(variant.getName());
        response.setPrice(variant.getPrice());
        response.setStock(variant.getStockQuantity());
        return response;
    }

    private CatalogController.ImageResponse imageResponse(ProductImage image) {
        CatalogController.ImageResponse response = new CatalogController.ImageResponse();
        response.setId(image.getId());
        response.setUrl(image.getUrl());
        return response;
    }
}
