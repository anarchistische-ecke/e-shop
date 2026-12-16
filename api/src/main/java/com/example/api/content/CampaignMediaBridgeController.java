package com.example.api.content;

import com.example.api.catalog.DirectusBridgeSecurity;
import com.example.api.content.MarketingContentService.OperationalMediaReference;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
public class CampaignMediaBridgeController {
    private final MarketingContentService marketingContentService;
    private final DirectusBridgeSecurity bridgeSecurity;

    public CampaignMediaBridgeController(
            MarketingContentService marketingContentService,
            DirectusBridgeSecurity bridgeSecurity
    ) {
        this.marketingContentService = marketingContentService;
        this.bridgeSecurity = bridgeSecurity;
    }

    @PostMapping("/internal/directus/content/campaign-media/eligible")
    public ResponseEntity<ActiveResponse> eligible(
            @RequestBody(required = false) ActiveRequest body, HttpServletRequest request
    ) {
        bridgeSecurity.authorize(request);
        UUID mediaId = parseMediaId(body == null ? null : body.mediaId());
        List<OperationalMediaReference> references = body.references();
        if (references == null || references.isEmpty()
                || references.size() > MarketingContentService.MAX_MEDIA_CANDIDATES
                || references.stream().anyMatch(this::invalidReference)
                || references.stream().map(OperationalMediaReference::creativeId).distinct().count() != references.size()) {
            throw new IllegalArgumentException("Invalid campaign media references");
        }
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(new ActiveResponse(marketingContentService.isPublishedOperationalMedia(mediaId, references)));
    }

    private boolean invalidReference(OperationalMediaReference reference) {
        return reference == null || reference.creativeId() <= 0 || reference.campaignId() <= 0
                || reference.definitionId() == null
                || !("promotion".equals(reference.kind()) || "promo_code".equals(reference.kind()));
    }

    private UUID parseMediaId(String input) {
        try {
            if (input != null) {
                UUID parsed = UUID.fromString(input);
                if (parsed.toString().equalsIgnoreCase(input)) return parsed;
            }
        } catch (IllegalArgumentException ignored) {
            // Return the same validation error for all invalid UUIDs.
        }
        throw new IllegalArgumentException("mediaId must be a canonical UUID");
    }

    public record ActiveRequest(String mediaId, List<OperationalMediaReference> references) {
    }

    public record ActiveResponse(boolean active) {
    }
}
