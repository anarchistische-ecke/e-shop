package com.example.api.catalog;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.UUID;

@Component
@ConfigurationProperties(prefix = "catalogue")
public class CatalogueLeadPhotoProperties {
    private Map<UUID, UUID> leadPhotos = Map.of();

    public Map<UUID, UUID> getLeadPhotos() {
        return leadPhotos;
    }

    public void setLeadPhotos(Map<UUID, UUID> leadPhotos) {
        this.leadPhotos = Map.copyOf(leadPhotos);
    }
}
