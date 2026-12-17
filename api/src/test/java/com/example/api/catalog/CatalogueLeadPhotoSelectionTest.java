package com.example.api.catalog;

import com.example.catalog.service.CatalogService;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import com.example.catalog.repository.BrandRepository;
import com.example.catalog.repository.CategoryRepository;
import com.example.catalog.repository.ProductImageRepository;
import com.example.catalog.repository.ProductRepository;
import com.example.catalog.repository.ProductVariantRepository;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class CatalogueLeadPhotoSelectionTest {

    @Test
    void selectsPreferredImageOnlyWhenItMatchesOwningProduct() {
        ProductRepository productRepository = mock(ProductRepository.class);
        ProductVariantRepository productVariantRepository = mock(ProductVariantRepository.class);
        BrandRepository brandRepository = mock(BrandRepository.class);
        CategoryRepository categoryRepository = mock(CategoryRepository.class);
        ProductImageRepository productImageRepository = mock(ProductImageRepository.class);

        CatalogService service = new CatalogService(
                productRepository,
                productVariantRepository,
                brandRepository,
                categoryRepository,
                productImageRepository
        );

        Product productWithOverride = new Product("Overridden", "Desc 1", "overridden");
        productWithOverride.setId(UUID.randomUUID());
        Product productWithStalePreference = new Product("Stale", "Desc 2", "stale");
        productWithStalePreference.setId(UUID.randomUUID());
        Product productWithWrongParentPreference = new Product("Wrong Parent", "Desc 3", "wrong-parent");
        productWithWrongParentPreference.setId(UUID.randomUUID());

        ProductImage initialImageForOverride = new ProductImage(productWithOverride, "http://img/1", "obj/1", 0);
        initialImageForOverride.setId(UUID.randomUUID());
        ProductImage preferredImageForOverride = new ProductImage(productWithOverride, "http://img/2", "obj/2", 1);
        preferredImageForOverride.setId(UUID.randomUUID());

        ProductImage initialImageForStale = new ProductImage(productWithStalePreference, "http://img/3", "obj/3", 0);
        initialImageForStale.setId(UUID.randomUUID());
        ProductImage otherImageForStale = new ProductImage(productWithStalePreference, "http://img/4", "obj/4", 1);
        otherImageForStale.setId(UUID.randomUUID());

        ProductImage initialImageForWrongParent = new ProductImage(productWithWrongParentPreference, "http://img/5", "obj/5", 0);
        initialImageForWrongParent.setId(UUID.randomUUID());
        ProductImage otherImageForWrongParent = new ProductImage(productWithWrongParentPreference, "http://img/6", "obj/6", 1);
        otherImageForWrongParent.setId(UUID.randomUUID());

        List<ProductImage> repositoryOrder = List.of(
                initialImageForOverride,
                preferredImageForOverride,
                initialImageForStale,
                otherImageForStale,
                initialImageForWrongParent,
                otherImageForWrongParent
        );
        when(productImageRepository.findByProduct_IdInOrderByPositionAscCreatedAtDesc(anyCollection()))
                .thenReturn(repositoryOrder);

        Map<UUID, UUID> preferredImageIds = Map.of(
                productWithOverride.getId(), preferredImageForOverride.getId(),
                productWithStalePreference.getId(), UUID.randomUUID(),
                productWithWrongParentPreference.getId(), otherImageForStale.getId()
        );

        Map<UUID, ProductImage> result = service.getPrimaryProductImages(
                List.of(
                        productWithOverride.getId(),
                        productWithStalePreference.getId(),
                        productWithWrongParentPreference.getId()
                ),
                preferredImageIds
        );

        assertThat(result.get(productWithOverride.getId())).isEqualTo(preferredImageForOverride);
        assertThat(result.get(productWithStalePreference.getId())).isEqualTo(initialImageForStale);
        assertThat(result.get(productWithWrongParentPreference.getId())).isEqualTo(initialImageForWrongParent);
    }
}
