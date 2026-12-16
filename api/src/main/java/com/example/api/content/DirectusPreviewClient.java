package com.example.api.content;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.util.UriComponentsBuilder;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;

@Component
public class DirectusPreviewClient {

    private static final long MAX_MEDIA_BYTES = 20L * 1024 * 1024;
    private static final Set<String> MEDIA_TYPES = Set.of(
            "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif");

    private static final Map<String, String> FIELDS = Map.of(
            "page", String.join(",",
                    "id", "slug", "path", "title", "template", "nav_label", "summary",
                    "seo_title", "seo_description", "seo_image", "robots", "published_at",
                    "sections.*", "sections.storefront_collection.*",
                    "sections.items.*", "sections.items.storefront_collection.*",
                    "sections.faqs.*", "sections.faqs.faq.*",
                    "sections.legal_documents.*", "sections.legal_documents.legal_document.*",
                    "sections.banners.*", "sections.banners.banner.*"
            ),
            "campaign", String.join(",",
                    "id", "internal_name", "slug", "priority", "sort", "active_from", "active_to",
                    "operational_link_type", "promotion_id", "promo_code_id",
                    "landing_page.*", "storefront_collection.*", "banners.*"
            ),
            "banner", String.join(",",
                    "id", "campaign", "internal_name", "banner_type", "placement", "priority", "sort",
                    "short_text", "eyebrow", "title", "description", "image", "image_alt",
                    "mobile_image", "mobile_image_alt", "primary_cta_label", "primary_cta_url",
                    "secondary_cta_label", "secondary_cta_url", "style_variant", "layout_variant",
                    "active_from", "active_to"
            )
    );

    private final DirectusContentProperties properties;
    private final CmsObservabilityService observabilityService;
    private final RestClient restClient;

    public DirectusPreviewClient(
            RestClient.Builder restClientBuilder,
            DirectusContentProperties properties,
            CmsObservabilityService observabilityService
    ) {
        this.properties = properties;
        this.observabilityService = observabilityService;
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory() {
            @Override
            protected void prepareConnection(HttpURLConnection connection, String method) throws IOException {
                super.prepareConnection(connection, method);
                connection.setInstanceFollowRedirects(false);
            }
        };
        factory.setConnectTimeout(properties.getConnectTimeout());
        factory.setReadTimeout(properties.getReadTimeout());
        this.restClient = restClientBuilder.requestFactory(factory).build();
    }

    public JsonNode fetchItem(String collection, String id, String version) {
        String fields = FIELDS.get(collection);
        if (fields == null) {
            throw new CmsPreviewUnauthorizedException("Unsupported preview collection");
        }
        UriComponentsBuilder builder = UriComponentsBuilder.fromHttpUrl(baseUrl())
                .path("/items/{collection}/{id}")
                .queryParam("fields", fields);
        if (StringUtils.hasText(version)) {
            builder.queryParam("version", version.trim());
        }
        URI uri = builder.buildAndExpand(collection, id).encode().toUri();

        return observabilityService.recordDirectusRequest(
                "cms_preview_" + collection,
                ContentAccessMode.PREVIEW,
                uri,
                () -> {
                    RestClient.RequestHeadersSpec<?> request = restClient.get()
                            .uri(uri)
                            .accept(MediaType.APPLICATION_JSON)
                            .header(
                                    HttpHeaders.AUTHORIZATION,
                                    previewAuthorization()
                            );
                    PreviewResponse response = request.retrieve().body(PreviewResponse.class);
                    if (response == null || response.data() == null || response.data().isNull()) {
                        throw new ContentNotFoundException("Directus preview item not found");
                    }
                    return response.data();
                }
        );
    }

    void streamMedia(String fileId, boolean head, BiConsumer<MediaType, Long> headers, OutputStream output) {
        URI uri = UriComponentsBuilder.fromHttpUrl(baseUrl())
                .path("/assets/{id}").buildAndExpand(fileId).encode().toUri();
        (head ? restClient.head() : restClient.get()).uri(uri)
                .header(HttpHeaders.AUTHORIZATION, previewAuthorization())
                .header(HttpHeaders.ACCEPT_ENCODING, "identity")
                .exchange((request, response) -> {
                    int status = response.getStatusCode().value();
                    if (status == 401 || status == 403 || status == 404) {
                        throw new ContentNotFoundException("Preview image not found");
                    }
                    if (status != 200) throw new RestClientException("Preview image storage unavailable");

                    long size = response.getHeaders().getContentLength();
                    String type = response.getHeaders().getFirst(HttpHeaders.CONTENT_TYPE);
                    String encoding = response.getHeaders().getFirst(HttpHeaders.CONTENT_ENCODING);
                    if (type == null || !MEDIA_TYPES.contains(type) || size <= 0 || size > MAX_MEDIA_BYTES
                            || (encoding != null && !encoding.equals("identity"))) {
                        throw new ContentNotFoundException("Preview image not found");
                    }
                    headers.accept(MediaType.parseMediaType(type), size);
                    if (head) return null;

                    var input = response.getBody();
                    byte[] buffer = new byte[8192];
                    long remaining = size;
                    while (remaining > 0) {
                        int read = input.read(buffer, 0, (int) Math.min(remaining, buffer.length));
                        if (read < 0) throw new IOException("Truncated preview image stream");
                        output.write(buffer, 0, read);
                        remaining -= read;
                    }
                    return null;
                });
    }

    private String previewAuthorization() {
        if (!StringUtils.hasText(properties.getPreviewStaticToken())) {
            throw new IllegalStateException("DIRECTUS_PREVIEW_TOKEN is required for CMS preview");
        }
        return "Bearer " + properties.getPreviewStaticToken().trim();
    }

    private String baseUrl() {
        if (!StringUtils.hasText(properties.getBaseUrl())) {
            throw new IllegalStateException("DIRECTUS_BASE_URL is not configured");
        }
        return properties.getBaseUrl().replaceAll("/+$", "");
    }

    private record PreviewResponse(JsonNode data) {
    }
}
