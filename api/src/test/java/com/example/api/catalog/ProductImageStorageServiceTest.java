package com.example.api.catalog;

import com.example.api.catalog.media.MediaObjectStorageService;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.services.s3.S3Client;

import java.util.List;

import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

class ProductImageStorageServiceTest {

    @Test
    void deleteAfterProductRemovalContinuesAfterStorageFailure() {
        S3Client s3 = mock(S3Client.class);
        MediaObjectStorageService storage = mock(MediaObjectStorageService.class);
        ProductImageStorageService service =
                new ProductImageStorageService(s3, "local", "http://localhost:9000", storage);

        Product product = new Product("Synthetic product", "", "synthetic-product");
        ProductImage first = new ProductImage(product, "http://localhost:9000/first-key", "first-key");
        ProductImage second = new ProductImage(product, "http://localhost:9000/second-key", "second-key");

        doThrow(SdkClientException.create("boom")).when(storage).deleteOriginalAndDerivatives("first-key");

        service.deleteAfterProductRemoval(List.of(first, second));

        verify(storage).deleteOriginalAndDerivatives("first-key");
        verify(storage).deleteOriginalAndDerivatives("second-key");
    }
}
