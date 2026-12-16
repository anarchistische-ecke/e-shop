package com.example.api.content;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;

import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

class DirectusCatalogueClientHttpTest {

    private MockWebServer server;
    private DirectusContentProperties properties;
    private DirectusCatalogueClient client;

    @BeforeEach
    void setUp() throws IOException {
        server = new MockWebServer();
        server.start();

        properties = new DirectusContentProperties();
        properties.setBaseUrl(server.url("/").toString());
        properties.setStaticToken("published-reader-token");
        properties.setPreviewStaticToken("preview-reader-token");
        properties.setConnectTimeout(Duration.ofSeconds(2));
        properties.setReadTimeout(Duration.ofSeconds(2));

        client = new DirectusCatalogueClient(
                RestClient.builder(),
                properties,
                new CmsObservabilityService(new SimpleMeterRegistry(), properties)
        );
    }

    @AfterEach
    void tearDown() throws IOException {
        server.close();
    }

    @Test
    void previewCategoryOverlayRecords_usePreviewCredentialAndNonArchivedFilter() throws Exception {
        enqueueEmptyList();

        client.fetchCategoryOverlays(List.of("synthetic-category"), ContentAccessMode.PREVIEW);

        RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS);
        assertThat(request).isNotNull();
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer preview-reader-token");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_neq]")).isEqualTo("archived");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_eq]")).isNull();
    }

    @Test
    void previewProductOverlayRecords_usePreviewCredentialAndNonArchivedFilter() throws Exception {
        enqueueEmptyList();

        client.fetchProductOverlays(List.of("synthetic-product"), ContentAccessMode.PREVIEW);

        RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS);
        assertThat(request).isNotNull();
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer preview-reader-token");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_neq]")).isEqualTo("archived");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_eq]")).isNull();
    }

    @Test
    void publishedRequests_usePublishedCredentialAndPublishedFilterEvenWithPreviewConfigured() throws Exception {
        enqueueEmptyList();

        client.fetchCategoryOverlays(List.of("synthetic-category"), ContentAccessMode.PUBLISHED);

        RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS);
        assertThat(request).isNotNull();
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer published-reader-token");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_eq]")).isEqualTo("published");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_neq]")).isNull();
    }

    @Test
    void previewWithoutConfiguredToken_fallsBackToPublishedQueryAndCredential() throws Exception {
        properties.setPreviewStaticToken(" ");
        enqueueEmptyList();

        client.fetchCategoryOverlays(List.of("synthetic-category"), ContentAccessMode.PREVIEW);

        RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS);
        assertThat(request).isNotNull();
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer published-reader-token");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_eq]")).isEqualTo("published");
        assertThat(request.getRequestUrl().queryParameter("filter[status][_neq]")).isNull();
    }

    private void enqueueEmptyList() {
        server.enqueue(new MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("{\"data\":[]}"));
    }
}