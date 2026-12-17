package com.example.api.content;

import com.example.api.content.CatalogueContentModels.StorefrontCollectionRuleItem;
import com.example.api.content.DirectusCatalogueClient.DirectusStorefrontCollection;
import com.example.api.content.DirectusCatalogueClient.DirectusStorefrontCollectionItem;
import com.fasterxml.jackson.core.type.TypeReference;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.function.Supplier;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class DirectusCatalogueContentServiceTest {

    @Test
    void curatedCollectionUsesMatchingPickerKeyAndKeepsLegacyFallback() {
        DirectusCatalogueClient client = mock(DirectusCatalogueClient.class);
        DirectusStorefrontCollection collection = mock(DirectusStorefrontCollection.class);
        when(collection.id()).thenReturn(1);
        when(client.fetchStorefrontCollection("curated", ContentAccessMode.PREVIEW)).thenReturn(collection);
        when(client.fetchStorefrontCollectionItems(1, ContentAccessMode.PREVIEW)).thenReturn(List.of(
                new DirectusStorefrontCollectionItem(
                        1, 1, " PRODUCT ", "legacy-product", " Product-Slug ", "wrong-category", "pin", 1, "published", null),
                new DirectusStorefrontCollectionItem(
                        2, 1, "category", "legacy-category", "wrong-product", "category-slug", "pin", 2, "published", null),
                new DirectusStorefrontCollectionItem(
                        3, 1, "product", "legacy-only-product", null, "wrong-category", "pin", 3, "published", null),
                new DirectusStorefrontCollectionItem(
                        4, 1, "category", null, "wrong-product", "typed-only-category", "exclude", 4, "published", null)
        ));

        DirectusCatalogueContentService service = new DirectusCatalogueContentService(client, mock(DirectusContentCacheService.class));

        assertEquals(List.of(
                new StorefrontCollectionRuleItem("product", "product-slug", "pin", 1),
                new StorefrontCollectionRuleItem("category", "category-slug", "pin", 2),
                new StorefrontCollectionRuleItem("product", "legacy-only-product", "pin", 3),
                new StorefrontCollectionRuleItem("category", "typed-only-category", "exclude", 4)
        ), service.getPreviewStorefrontCollection("curated").rules());
    }

    @Test
    void publishedCollectionGatewaysAssetsWhilePreviewKeepsUntouchedUrls() {
        DirectusCatalogueClient client = mock(DirectusCatalogueClient.class);
        DirectusStorefrontCollection collection = mock(DirectusStorefrontCollection.class);
        DirectusContentCacheService cache = mock(DirectusContentCacheService.class);
        doAnswer(invocation -> ((Supplier<?>) invocation.getArgument(2)).get())
                .when(cache).getOrLoad(anyString(), any(TypeReference.class), any(Supplier.class));

        when(collection.id()).thenReturn(10);
        when(collection.seoImage()).thenReturn("seo-id");
        when(collection.heroImage()).thenReturn("hero-id");
        when(collection.heroMobileImage()).thenReturn("mobile-id");
        when(client.fetchStorefrontCollection("curated", ContentAccessMode.PUBLISHED)).thenReturn(collection);
        when(client.fetchStorefrontCollection("curated", ContentAccessMode.PREVIEW)).thenReturn(collection);
        when(client.fetchStorefrontCollectionItems(10, ContentAccessMode.PUBLISHED)).thenReturn(List.of());
        when(client.fetchStorefrontCollectionItems(10, ContentAccessMode.PREVIEW)).thenReturn(List.of());
        when(client.publishedAssetUrl(anyString())).thenAnswer(i -> "https://gateway.example/" + i.getArgument(0));
        when(client.assetUrl(anyString())).thenAnswer(i -> "/assets/" + i.getArgument(0));

        DirectusCatalogueContentService service = new DirectusCatalogueContentService(client, cache);

        var published = service.getStorefrontCollection("curated");
        assertEquals("https://gateway.example/seo-id", published.seoImage().url());
        assertEquals("https://gateway.example/hero-id", published.hero().image().url());
        assertEquals("https://gateway.example/mobile-id", published.hero().mobileImage().url());

        var preview = service.getPreviewStorefrontCollection("curated");
        assertEquals("/assets/seo-id", preview.seoImage().url());
        assertEquals("/assets/hero-id", preview.hero().image().url());
        assertEquals("/assets/mobile-id", preview.hero().mobileImage().url());
    }
}
