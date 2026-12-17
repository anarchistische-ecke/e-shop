package com.example.api.content;

import com.example.api.catalog.DirectusBridgeSecurity;
import com.example.catalog.domain.Category;
import com.example.catalog.service.CatalogService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Locale;

@RestController
@RequestMapping("/internal/directus/content/catalogue-media/owners")
public class CatalogueMediaOwnerBridgeController {

    private static final int MAX_OWNERS = 32;

    private final CatalogService catalogService;
    private final DirectusBridgeSecurity bridgeSecurity;

    public CatalogueMediaOwnerBridgeController(
            CatalogService catalogService,
            DirectusBridgeSecurity bridgeSecurity
    ) {
        this.catalogService = catalogService;
        this.bridgeSecurity = bridgeSecurity;
    }

    @PostMapping("/active")
    public ResponseEntity<ActiveResponse> active(
            @RequestBody(required = false) ActiveRequest body,
            HttpServletRequest request
    ) {
        bridgeSecurity.authorize(request);
        List<Owner> owners = body != null ? body.owners() : null;
        if (owners == null) {
            throw badRequest("owners is required");
        }
        if (owners.size() > MAX_OWNERS) {
            throw badRequest("owners exceeds maximum of " + MAX_OWNERS);
        }
        for (Owner owner : owners) {
            validate(owner);
        }
        boolean active = owners.stream().distinct().anyMatch(this::isActive);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(new ActiveResponse(active));
    }

    private boolean isActive(Owner owner) {
        return switch (owner.kind()) {
            case "product" -> catalogService.hasActiveProductSlug(owner.key());
            case "category" -> catalogService.getBySlug(owner.key()).map(Category::isIsActive).orElse(false);
            default -> false;
        };
    }

    private void validate(Owner owner) {
        if (owner == null) {
            throw badRequest("owner must not be null");
        }
        if (!"product".equals(owner.kind()) && !"category".equals(owner.kind())) {
            throw badRequest("unsupported kind");
        }
        String key = owner.key();
        if (key == null || key.isBlank()) {
            throw badRequest("key must not be blank");
        }
        if (key.length() > 255) {
            throw badRequest("key exceeds maximum length");
        }
        if (!key.equals(key.trim().toLowerCase(Locale.ROOT))) {
            throw badRequest("key must be canonical");
        }
    }

    private ResponseStatusException badRequest(String message) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    public record ActiveRequest(List<Owner> owners) {
    }

    public record Owner(String kind, String key) {
    }

    public record ActiveResponse(boolean active) {
    }
}
