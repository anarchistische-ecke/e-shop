package com.example.api.catalog;

import com.example.api.content.CatalogueContentModels;
import com.example.cart.service.CartPricingService;
import com.example.cart.service.VariantPricing;
import com.example.catalog.domain.Category;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.service.CatalogService;
import com.example.common.domain.Money;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

@Component
public class CatalogueResponseFactory {

    private final CatalogService catalogService;
    private final ObjectMapper objectMapper;
    private final CartPricingService pricingService;
    private final StorefrontMediaService mediaService;

    public CatalogueResponseFactory(CatalogService catalogService,
                                    ObjectMapper objectMapper,
                                    ObjectProvider<CartPricingService> pricingServiceProvider,
                                    StorefrontMediaService mediaService) {
        this.catalogService = catalogService;
        this.objectMapper = objectMapper;
        this.pricingService = pricingServiceProvider.getIfAvailable(() -> new CartPricingService() {
        });
        this.mediaService = mediaService;
    }

    public CatalogController.ProductResponse toProductResponse(Product product) {
        return toProductResponse(product, null);
    }

    public CatalogController.ProductResponse toProductResponse(Product product, CatalogueContentModels.CataloguePresentation presentation) {
        CatalogController.ProductResponse response = new CatalogController.ProductResponse();
        response.setId(product.getId());
        response.setName(product.getName());
        response.setDescription(product.getDescription());
        response.setSlug(product.getSlug());
        response.setSpecifications(deserializeSpecifications(product.getSpecifications()));
        List<CatalogController.CategorySummary> categories = mapCategories(product.getCategories());
        response.setCategories(categories);
        response.setCategory(categories.isEmpty() ? null : categories.getFirst().getSlug());
        response.setBrand(product.getBrand() != null ? product.getBrand().getSlug() : null);
        response.setIsActive(product.isIsActive());
        List<ProductImage> images = catalogService.getProductImages(product.getId());
        response.setImages(images != null
                ? images.stream().map(this::toImageResponse).collect(Collectors.toList())
                : List.of());
        response.setCreatedAt(product.getCreatedAt());
        response.setUpdatedAt(product.getUpdatedAt());
        response.setPresentation(presentation);
        if (product.getVariants() != null) {
            List<CatalogController.VariantResponse> variants = product.getVariants().stream()
                    .sorted(Comparator
                            .comparing((ProductVariant variant) -> Optional.ofNullable(variant.getSortOrder()).orElse(Integer.MAX_VALUE))
                            .thenComparing(variant -> Optional.ofNullable(variant.getSizeLabel()).orElse(""))
                            .thenComparing(variant -> Optional.ofNullable(variant.getName()).orElse("")))
                    .map(this::toVariantResponse)
                    .toList();
            response.setVariants(variants);
            variants.stream()
                    .min(Comparator.comparing(variant -> variant.getPrice() != null ? variant.getPrice().getAmount() : Long.MAX_VALUE))
                    .ifPresent(primaryPrice -> {
                        response.setPrice(primaryPrice.getPrice());
                        response.setOldPrice(primaryPrice.getOldPrice());
                        response.setOnSale(primaryPrice.isOnSale());
                        response.setDiscountPercent(primaryPrice.getDiscountPercent());
                    });
        } else {
            response.setVariants(List.of());
        }
        return response;
    }

    public CategoryController.CategoryResponse toCategoryResponse(Category category) {
        return toCategoryResponse(category, null);
    }

    public CategoryController.CategoryResponse toCategoryResponse(
            Category category,
            CatalogueContentModels.CataloguePresentation presentation
    ) {
        UUID parentId = category.getParent() != null ? category.getParent().getId() : null;
        return new CategoryController.CategoryResponse(
                category.getId(),
                category.getName(),
                category.getSlug(),
                category.getDescription(),
                category.getImageUrl(),
                parentId,
                category.getPosition(),
                category.isIsActive(),
                category.getFullPath(),
                mediaService.imageUrl(category.getImageUrl(), category.getName()),
                presentation
        );
    }

    public CatalogController.VariantResponse toVariantResponse(ProductVariant variant) {
        return toVariantResponse(variant, pricingService.resolveVariantPricing(variant));
    }

    Function<ProductVariant, CatalogController.VariantResponse> catalogueVariantMapper() {
        var pricing = pricingService.catalogueVariantPricing();
        return variant -> toVariantResponse(variant, pricing.apply(variant));
    }

    private CatalogController.VariantResponse toVariantResponse(ProductVariant variant, VariantPricing pricing) {
        CatalogController.VariantResponse response = new CatalogController.VariantResponse();
        response.setId(variant.getId());
        response.setSku(variant.getSku());
        response.setName(variant.getName());
        response.setPrice(pricing.unitPrice());
        response.setOldPrice(pricing.saleApplied() ? pricing.originalUnitPrice() : null);
        response.setOnSale(pricing.saleApplied());
        response.setDiscountPercent(discountPercent(pricing.originalUnitPrice(), pricing.unitPrice()));
        response.setSalePromotionName(pricing.salePromotionName());
        response.setStock(variant.getStockQuantity());
        response.setWeightGrossG(variant.getWeightGrossG());
        response.setLengthMm(variant.getLengthMm());
        response.setWidthMm(variant.getWidthMm());
        response.setHeightMm(variant.getHeightMm());
        response.setColorCode(variant.getColorCode());
        response.setColorLabel(variant.getColorLabel());
        response.setColorHex(variant.getColorHex());
        response.setSizeCode(variant.getSizeCode());
        response.setSizeLabel(variant.getSizeLabel());
        response.setSortOrder(variant.getSortOrder());
        return response;
    }

    private Integer discountPercent(Money original, Money current) {
        if (original == null || current == null || original.getAmount() <= current.getAmount() || original.getAmount() <= 0L) {
            return null;
        }
        return (int) Math.round((original.getAmount() - current.getAmount()) * 100.0d / original.getAmount());
    }

    public CatalogController.ImageResponse toImageResponse(ProductImage image) {
        CatalogController.ImageResponse response = new CatalogController.ImageResponse();
        response.setId(image.getId());
        response.setUrl(image.getUrl());
        response.setPosition(image.getPosition());
        response.setVariantId(image.getVariant() != null ? image.getVariant().getId() : null);
        response.setMedia(mediaService.productImage(
                image,
                image.getProduct() != null ? image.getProduct().getName() : ""
        ));
        return response;
    }

    public MediaModels.MediaManifest toMediaManifest(ProductImage image, String alt) {
        return mediaService.productImage(image, alt);
    }

    public MediaModels.MediaManifest toMediaManifest(String imageUrl, String alt) {
        return mediaService.imageUrl(imageUrl, alt);
    }

    public Set<Category> resolveCategories(CatalogController.ProductRequest request) {
        Set<Category> categories = new HashSet<>();
        if (request == null) {
            return categories;
        }
        List<String> refs = request.getCategories();
        if (refs != null) {
            refs.forEach(ref -> resolveCategoryRef(ref).ifPresent(categories::add));
            return categories;
        }
        if (request.getCategory() != null) {
            resolveCategoryRef(request.getCategory()).ifPresent(categories::add);
        }
        return categories;
    }

    public String serializeSpecifications(List<CatalogController.SpecificationSection> sections) {
        if (sections == null) {
            return null;
        }
        try {
            return objectMapper.writeValueAsString(sections);
        } catch (Exception error) {
            throw new IllegalArgumentException("Invalid specifications payload");
        }
    }

    public List<CatalogController.SpecificationSection> deserializeSpecifications(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        try {
            return objectMapper.readValue(raw, new TypeReference<List<CatalogController.SpecificationSection>>() {
            });
        } catch (Exception error) {
            return List.of();
        }
    }

    private List<CatalogController.CategorySummary> mapCategories(Set<Category> categories) {
        if (categories == null || categories.isEmpty()) {
            return List.of();
        }
        return categories.stream()
                .filter(cat -> cat != null)
                .sorted(Comparator.comparing(cat -> Optional.ofNullable(cat.getFullPath()).orElse(cat.getSlug())))
                .map(cat -> new CatalogController.CategorySummary(cat.getId(), cat.getName(), cat.getSlug(), cat.getFullPath()))
                .toList();
    }

    private Optional<Category> resolveCategoryRef(String reference) {
        if (reference == null || reference.isBlank()) {
            return Optional.empty();
        }
        Optional<Category> bySlug = catalogService.getBySlug(reference);
        if (bySlug.isPresent()) {
            return bySlug;
        }
        try {
            return catalogService.getByCategoryId(UUID.fromString(reference));
        } catch (IllegalArgumentException ignored) {
            return Optional.empty();
        }
    }
}
