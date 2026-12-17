package com.example.api.content;

import com.example.api.admincms.DirectusAdminModels.PromoCodeView;
import com.example.api.admincms.DirectusAdminModels.PromotionView;
import com.example.api.admincms.DirectusAdminService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
public class MarketingContentService {
    static final int MAX_MEDIA_CANDIDATES = 32;
    private static final String HOME_PROMO_PLACEMENT = "home_promo";

    private final DirectusMarketingClient client;
    private final DirectusContentClient contentClient;
    private final DirectusAdminService adminService;
    private final CmsHtmlSanitizer htmlSanitizer;
    private final Clock clock;
    private final boolean enabled;

    @Autowired
    public MarketingContentService(
            DirectusMarketingClient client,
            DirectusContentClient contentClient,
            DirectusAdminService adminService,
            CmsHtmlSanitizer htmlSanitizer,
            DirectusContentProperties properties
    ) {
        this(
                client,
                contentClient,
                adminService,
                htmlSanitizer,
                Clock.systemUTC(),
                properties.isMarketingV2Enabled()
        );
    }

    MarketingContentService(
            DirectusMarketingClient client,
            DirectusContentClient contentClient,
            DirectusAdminService adminService,
            CmsHtmlSanitizer htmlSanitizer,
            Clock clock,
            boolean enabled
    ) {
        this.client = client;
        this.contentClient = contentClient;
        this.adminService = adminService;
        this.htmlSanitizer = htmlSanitizer;
        this.clock = clock;
        this.enabled = enabled;
    }

    record CampaignSelection(List<MarketingContentModels.Campaign> campaigns, OffsetDateTime nextBoundary) {
    }

    public List<MarketingContentModels.Campaign> getActiveCampaigns(String placement, Integer requestedLimit) {
        return resolveActiveCampaigns(placement, requestedLimit, 12, false).campaigns();
    }

    CampaignSelection getActiveCampaignsWithBoundary(String placement, Integer requestedLimit) {
        return resolveActiveCampaigns(placement, requestedLimit, 12,
                HOME_PROMO_PLACEMENT.equals(normalizePlacement(placement)));
    }

    private CampaignSelection resolveActiveCampaigns(
            String placement,
            Integer requestedLimit,
            int maximumLimit,
            boolean withBoundary
    ) {
        if (!enabled) return new CampaignSelection(List.of(), null);
        String normalizedPlacement = normalizePlacement(placement);
        int limit = normalizedPlacement.equals("sitewide_announcement")
                ? 1
                : normalizeLimit(requestedLimit, maximumLimit);
        OffsetDateTime now = OffsetDateTime.now(clock);
        List<DirectusMarketingClient.DirectusCampaign> allCampaigns = client.fetchPublishedCampaigns();
        List<DirectusMarketingClient.DirectusCampaign> candidates = allCampaigns.stream()
                .filter(campaign -> withBoundary
                        ? "published".equals(campaign.status())
                                && (campaign.activeTo() == null || campaign.activeTo().isAfter(now))
                        : isEffective(campaign.activeFrom(), campaign.activeTo(), now))
                .toList();
        if (candidates.isEmpty()) return new CampaignSelection(List.of(), null);

        List<PromotionView> availablePromotions = withBoundary ? adminService.listPromotions() : adminService.activePromotions();
        Map<UUID, PromotionView> promotions = availablePromotions.stream()
                .collect(Collectors.toMap(PromotionView::id, Function.identity(), (left, right) -> left));
        Map<UUID, PromoCodeView> promoCodes = adminService.listPromoCodes().stream()
                .filter(promoCode -> withBoundary || promoCode.activeNow())
                .collect(Collectors.toMap(PromoCodeView::id, Function.identity(), (left, right) -> left));
        List<DirectusMarketingClient.DirectusCreative> creatives = client.fetchPublishedCreatives(
                candidates.stream().map(DirectusMarketingClient.DirectusCampaign::id).toList(),
                normalizedPlacement
        );
        List<DirectusMarketingClient.DirectusCampaign> campaigns = candidates;
        if (withBoundary) {
            creatives = creatives.stream()
                    .filter(creative -> "published".equals(creative.status())
                            && HOME_PROMO_PLACEMENT.equals(normalizePlacement(creative.placement())))
                    .toList();
            campaigns = candidates.stream()
                    .filter(campaign -> isEffective(campaign.activeFrom(), campaign.activeTo(), now))
                    .toList();
        }
        OffsetDateTime boundary = withBoundary
                ? nextBoundary(candidates, creatives, promotions, promoCodes, now)
                : null;
        List<DirectusMarketingClient.DirectusCreative> effectiveCreatives = creatives.stream()
                .filter(creative -> isEffective(creative.activeFrom(), creative.activeTo(), now))
                .toList();
        if (withBoundary) {
            Set<Integer> activeCampaignIds = campaigns.stream()
                    .map(DirectusMarketingClient.DirectusCampaign::id)
                    .collect(Collectors.toSet());
            effectiveCreatives = effectiveCreatives.stream()
                    .filter(creative -> activeCampaignIds.contains(creative.campaign()))
                    .toList();
            if (effectiveCreatives.isEmpty()) {
                return new CampaignSelection(List.of(), boundary);
            }
        }
        List<DirectusMarketingClient.DirectusCreative> fileCreatives = withBoundary ? effectiveCreatives : creatives;
        Set<String> fileIds = new LinkedHashSet<>();
        fileCreatives.forEach(creative -> {
            addFileId(fileIds, creative.image());
            addFileId(fileIds, creative.mobileImage());
        });
        Map<String, DirectusContentClient.DirectusFileAsset> files = contentClient.fetchFiles(fileIds)
                .stream()
                .collect(Collectors.toMap(
                        DirectusContentClient.DirectusFileAsset::id,
                        Function.identity(),
                        (left, right) -> left
                ));
        Map<Integer, List<DirectusMarketingClient.DirectusCreative>> creativesByCampaign = effectiveCreatives.stream()
                .collect(Collectors.groupingBy(DirectusMarketingClient.DirectusCreative::campaign));

        Comparator<MarketingContentModels.Campaign> order = Comparator
                .comparing(MarketingContentModels.Campaign::priority, Comparator.nullsFirst(Integer::compareTo))
                .reversed()
                .thenComparing(MarketingContentModels.Campaign::sort, Comparator.nullsLast(Integer::compareTo))
                .thenComparing(MarketingContentModels.Campaign::id);

        List<MarketingContentModels.Campaign> result = campaigns.stream()
                .map(campaign -> toCampaign(
                        campaign,
                        creativesByCampaign.getOrDefault(campaign.id(), List.of()),
                        promotions,
                        promoCodes,
                        files
                ))
                .filter(campaign -> campaign != null && !campaign.creatives().isEmpty())
                .sorted(order)
                .limit(limit)
                .toList();
        return new CampaignSelection(result, boundary);
    }

    public MarketingContentModels.Campaign getActiveCampaignBySlug(String slug) {
        if (!StringUtils.hasText(slug)) throw new IllegalArgumentException("Campaign slug is required");
        String normalizedSlug = slug.trim().toLowerCase(Locale.ROOT);
        return resolveActiveCampaigns("", Integer.MAX_VALUE, Integer.MAX_VALUE, false).campaigns()
                .stream()
                .filter(campaign -> normalizedSlug.equals(campaign.slug()))
                .findFirst()
                .orElseThrow(() -> new ContentNotFoundException("Active campaign not found: " + normalizedSlug));
    }

    public MarketingContentModels.LegalDocument getLegalDocument(String keyOrSlug) {
        if (!enabled) {
            throw new ContentNotFoundException("Directus Marketing V2 is not enabled");
        }
        DirectusMarketingClient.DirectusLegalDocument document =
                client.fetchPublishedLegalDocument(keyOrSlug);
        return new MarketingContentModels.LegalDocument(
                document.documentKey(),
                document.slug(),
                safeUrl(document.path()),
                document.title(),
                document.summary(),
                htmlSanitizer.sanitize(document.bodyHtml()),
                document.versionLabel(),
                document.effectiveFrom(),
                document.publishedAt()
        );
    }

    public MarketingContentModels.OperationalPromotionFacts getOperationalFactsForPreview(
            String kind,
            String promotionId,
            String promoCodeId
    ) {
        DirectusMarketingClient.DirectusCampaign previewCampaign =
                new DirectusMarketingClient.DirectusCampaign(
                        null, "draft", null, null, null, null, null, null, null,
                        kind, promotionId, promoCodeId, null, null
                );
        Map<UUID, PromotionView> promotions = adminService.activePromotions().stream()
                .collect(Collectors.toMap(PromotionView::id, Function.identity(), (left, right) -> left));
        Map<UUID, PromoCodeView> promoCodes = adminService.listPromoCodes().stream()
                .filter(PromoCodeView::activeNow)
                .collect(Collectors.toMap(PromoCodeView::id, Function.identity(), (left, right) -> left));
        return operationalFacts(previewCampaign, promotions, promoCodes);
    }

    public Map<Integer, List<MarketingContentModels.Creative>> getSectionCreatives(
            List<Integer> sectionIds,
            ContentAccessMode accessMode
    ) {
        if (!enabled || sectionIds == null || sectionIds.isEmpty()) return Map.of();
        OffsetDateTime now = OffsetDateTime.now(clock);
        List<DirectusMarketingClient.DirectusSectionBanner> relations =
                client.fetchSectionBanners(sectionIds, accessMode);
        Set<String> fileIds = new LinkedHashSet<>();
        relations.forEach(relation -> {
            if (relation.banner() != null) {
                addFileId(fileIds, relation.banner().image());
                addFileId(fileIds, relation.banner().mobileImage());
            }
        });
        Map<String, DirectusContentClient.DirectusFileAsset> files = contentClient.fetchFiles(fileIds)
                .stream()
                .collect(Collectors.toMap(
                        DirectusContentClient.DirectusFileAsset::id,
                        Function.identity(),
                        (left, right) -> left
                ));
        return relations.stream()
                .filter(relation -> relation.banner() != null)
                .filter(relation -> accessMode.isPreview()
                        || isEffective(
                                relation.banner().activeFrom(),
                                relation.banner().activeTo(),
                                now
                        ))
                .collect(Collectors.groupingBy(
                        DirectusMarketingClient.DirectusSectionBanner::pageSection,
                        Collectors.mapping(
                                relation -> toCreative(relation.banner(), files, !accessMode.isPreview()),
                                Collectors.collectingAndThen(Collectors.toList(), list -> list.stream()
                                        .sorted(Comparator
                                                .comparing(
                                                        MarketingContentModels.Creative::priority,
                                                        Comparator.nullsFirst(Integer::compareTo)
                                                )
                                                .reversed()
                                                .thenComparing(
                                                        MarketingContentModels.Creative::sort,
                                                        Comparator.nullsLast(Integer::compareTo)
                                                )
                                                .thenComparing(MarketingContentModels.Creative::id))
                                        .toList())
                        )
                ));
    }

    public boolean isPublishedOperationalMedia(UUID mediaId, List<OperationalMediaReference> references) {
        if (!enabled) return false;
        List<DirectusMarketingClient.DirectusCreative> candidates =
                client.fetchPublishedCreativesForMedia(mediaId, MAX_MEDIA_CANDIDATES + 1);
        if (candidates.size() > MAX_MEDIA_CANDIDATES) return false;

        String fileId = mediaId.toString();
        OffsetDateTime now = OffsetDateTime.now(clock);
        Map<Integer, Integer> creativeCampaigns = candidates.stream()
                .filter(creative -> fileId.equals(creative.image()) || fileId.equals(creative.mobileImage()))
                .filter(creative -> "published".equals(creative.status()))
                .filter(creative -> isEffective(creative.activeFrom(), creative.activeTo(), now))
                .filter(creative -> creative.id() != null && creative.campaign() != null)
                .collect(Collectors.toMap(
                        DirectusMarketingClient.DirectusCreative::id,
                        DirectusMarketingClient.DirectusCreative::campaign,
                        (first, duplicate) -> first
                ));
        Map<Integer, List<OperationalMediaReference>> matching = references.stream()
                .filter(reference -> Objects.equals(reference.campaignId(), creativeCampaigns.get(reference.creativeId())))
                .collect(Collectors.groupingBy(OperationalMediaReference::campaignId));
        if (matching.isEmpty()) return false;

        return client.fetchPublishedCampaignsByIds(matching.keySet()).stream()
                .filter(campaign -> matching.containsKey(campaign.id()))
                .filter(campaign -> "published".equals(campaign.status()))
                .filter(campaign -> isEffective(campaign.activeFrom(), campaign.activeTo(), now))
                .anyMatch(campaign -> hasActiveOperationalDefinition(campaign, matching.get(campaign.id())));
    }

    private boolean hasActiveOperationalDefinition(
            DirectusMarketingClient.DirectusCampaign campaign, List<OperationalMediaReference> references
    ) {
        String kind = normalizeKind(campaign.operationalLinkType());
        UUID definitionId = switch (kind) {
            case "promotion" -> parseUuid(campaign.promotionId());
            case "promo_code" -> parseUuid(campaign.promoCodeId());
            default -> null;
        };
        if (definitionId == null || references.stream().noneMatch(reference ->
                kind.equals(reference.kind()) && definitionId.equals(reference.definitionId()))) {
            return false;
        }
        try {
            return switch (kind) {
                case "promotion" -> adminService.getPromotion(definitionId).activeNow();
                case "promo_code" -> adminService.getPromoCode(definitionId).activeNow();
                default -> false;
            };
        } catch (IllegalArgumentException missingDefinition) {
            return false;
        }
    }

    public record OperationalMediaReference(int creativeId, int campaignId, String kind, UUID definitionId) {
    }

    private MarketingContentModels.Campaign toCampaign(
            DirectusMarketingClient.DirectusCampaign campaign,
            List<DirectusMarketingClient.DirectusCreative> creatives,
            Map<UUID, PromotionView> promotions,
            Map<UUID, PromoCodeView> promoCodes,
            Map<String, DirectusContentClient.DirectusFileAsset> files
    ) {
        MarketingContentModels.OperationalPromotionFacts facts = operationalFacts(
                campaign,
                promotions,
                promoCodes
        );
        if (!"none".equals(normalizeKind(campaign.operationalLinkType())) && facts == null) {
            return null;
        }
        List<MarketingContentModels.Creative> mappedCreatives = creatives.stream()
                .sorted(Comparator
                        .comparing(
                                DirectusMarketingClient.DirectusCreative::priority,
                                Comparator.nullsFirst(Integer::compareTo)
                        )
                        .reversed()
                        .thenComparing(
                                DirectusMarketingClient.DirectusCreative::sort,
                                Comparator.nullsLast(Integer::compareTo)
                        )
                        .thenComparing(DirectusMarketingClient.DirectusCreative::id))
                .map(creative -> toCreative(creative, files, true))
                .toList();
        return new MarketingContentModels.Campaign(
                String.valueOf(campaign.id()),
                campaign.slug(),
                campaign.internalName(),
                campaign.priority(),
                campaign.sort(),
                campaign.activeFrom(),
                campaign.activeTo(),
                publishedPageLink(campaign.landingPage()),
                publishedCollectionLink(campaign.storefrontCollection()),
                facts,
                mappedCreatives
        );
    }

    private MarketingContentModels.OperationalPromotionFacts operationalFacts(
            DirectusMarketingClient.DirectusCampaign campaign,
            Map<UUID, PromotionView> promotions,
            Map<UUID, PromoCodeView> promoCodes
    ) {
        String kind = normalizeKind(campaign.operationalLinkType());
        if (!StringUtils.hasText(kind) || "none".equals(kind)) return null;
        if ("promotion".equals(kind)) {
            PromotionView promotion = promotions.get(parseUuid(campaign.promotionId()));
            if (promotion == null || !promotion.activeNow()) return null;
            return new MarketingContentModels.OperationalPromotionFacts(
                    kind,
                    promotion.id().toString(),
                    promotion.name(),
                    null,
                    promotion.type(),
                    promotion.discountPercent(),
                    promotion.discountAmount(),
                    promotion.salePriceAmount(),
                    promotion.thresholdAmount(),
                    promotion.currency(),
                    promotion.startsAt(),
                    promotion.endsAt(),
                    promotion.description()
            );
        }
        if ("promo_code".equals(kind)) {
            PromoCodeView promoCode = promoCodes.get(parseUuid(campaign.promoCodeId()));
            if (promoCode == null || !promoCode.activeNow()) return null;
            return new MarketingContentModels.OperationalPromotionFacts(
                    kind,
                    promoCode.id().toString(),
                    null,
                    promoCode.code(),
                    "PROMO_CODE",
                    promoCode.discountPercent(),
                    promoCode.discountAmount(),
                    null,
                    promoCode.thresholdAmount(),
                    "RUB",
                    promoCode.startsAt(),
                    promoCode.endsAt(),
                    promoCode.description()
            );
        }
        return null;
    }

    private MarketingContentModels.Creative toCreative(
            DirectusMarketingClient.DirectusCreative creative,
            Map<String, DirectusContentClient.DirectusFileAsset> files,
            boolean publishedMedia
    ) {
        return new MarketingContentModels.Creative(
                String.valueOf(creative.id()),
                creative.placement(),
                creative.bannerType(),
                creative.priority(),
                creative.sort(),
                creative.shortText(),
                creative.eyebrow(),
                creative.title(),
                htmlSanitizer.sanitize(creative.description()),
                media(creative.image(), creative.imageAlt(), files, publishedMedia),
                media(creative.mobileImage(), creative.mobileImageAlt(), files, publishedMedia),
                creative.primaryCtaLabel(),
                safeUrl(creative.primaryCtaUrl()),
                creative.secondaryCtaLabel(),
                safeUrl(creative.secondaryCtaUrl()),
                creative.styleVariant(),
                creative.layoutVariant(),
                creative.activeFrom(),
                creative.activeTo()
        );
    }

    private ContentModels.MediaAsset media(
            String id,
            String alt,
            Map<String, DirectusContentClient.DirectusFileAsset> files,
            boolean publishedMedia
    ) {
        if (!StringUtils.hasText(id)) return null;
        DirectusContentClient.DirectusFileAsset file = files.get(id);
        return new ContentModels.MediaAsset(
                id,
                publishedMedia ? contentClient.publishedAssetUrl(id) : client.assetUrl(id),
                file != null ? file.width() : null,
                file != null ? file.height() : null,
                StringUtils.hasText(alt) ? alt.trim() : "",
                file != null ? file.type() : null
        );
    }

    private MarketingContentModels.PageLink publishedPageLink(
            DirectusMarketingClient.DirectusPageLink page
    ) {
        return page != null && "published".equalsIgnoreCase(page.status())
                ? new MarketingContentModels.PageLink(page.slug(), safeUrl(page.path()), page.title())
                : null;
    }

    private MarketingContentModels.StorefrontCollectionLink publishedCollectionLink(
            DirectusMarketingClient.DirectusCollectionLink collection
    ) {
        return collection != null && "published".equalsIgnoreCase(collection.status())
                ? new MarketingContentModels.StorefrontCollectionLink(collection.key(), collection.title())
                : null;
    }

    private OffsetDateTime nextBoundary(
            List<DirectusMarketingClient.DirectusCampaign> candidates,
            List<DirectusMarketingClient.DirectusCreative> creatives,
            Map<UUID, PromotionView> promotions,
            Map<UUID, PromoCodeView> promoCodes,
            OffsetDateTime now
    ) {
        Map<Integer, Window> campaignWindows = new HashMap<>();
        for (DirectusMarketingClient.DirectusCampaign campaign : candidates) {
            Window operational = switch (normalizeKind(campaign.operationalLinkType())) {
                case "none" -> Window.UNBOUNDED;
                case "promotion" -> promotionWindow(promotions.get(parseUuid(campaign.promotionId())));
                case "promo_code" -> promoCodeWindow(promoCodes.get(parseUuid(campaign.promoCodeId())));
                default -> null;
            };
            if (operational != null) {
                campaignWindows.put(campaign.id(),
                        operational.intersect(new Window(campaign.activeFrom(), campaign.activeTo())));
            }
        }

        OffsetDateTime next = null;
        for (DirectusMarketingClient.DirectusCreative creative : creatives) {
            Window campaignWindow = campaignWindows.get(creative.campaign());
            if (campaignWindow == null) {
                continue;
            }
            OffsetDateTime boundary = campaignWindow
                    .intersect(new Window(creative.activeFrom(), creative.activeTo()))
                    .nextBoundary(now);
            if (boundary != null && (next == null || boundary.isBefore(next))) {
                next = boundary;
            }
        }
        return next;
    }

    private Window promotionWindow(PromotionView promotion) {
        return promotion != null && "ACTIVE".equalsIgnoreCase(promotion.status())
                ? new Window(promotion.startsAt(), promotion.endsAt())
                : null;
    }

    private Window promoCodeWindow(PromoCodeView promoCode) {
        return promoCode != null && "ACTIVE".equalsIgnoreCase(promoCode.status())
                ? new Window(promoCode.startsAt(), promoCode.endsAt())
                : null;
    }

    private record Window(OffsetDateTime start, OffsetDateTime end) {
        private static final Window UNBOUNDED = new Window(null, null);

        Window intersect(Window other) {
            OffsetDateTime latestStart = start == null || (other.start != null && other.start.isAfter(start))
                    ? other.start : start;
            OffsetDateTime earliestEnd = end == null || (other.end != null && other.end.isBefore(end))
                    ? other.end : end;
            return new Window(latestStart, earliestEnd);
        }

        OffsetDateTime nextBoundary(OffsetDateTime now) {
            if (end != null && (!end.isAfter(now) || (start != null && !start.isBefore(end)))) {
                return null;
            }
            return start != null && start.isAfter(now) ? start : end;
        }
    }

    private boolean isEffective(OffsetDateTime start, OffsetDateTime end, OffsetDateTime now) {
        return (start == null || !start.isAfter(now)) && (end == null || end.isAfter(now));
    }

    private String normalizePlacement(String placement) {
        return StringUtils.hasText(placement)
                ? placement.trim().toLowerCase(Locale.ROOT).replace('-', '_').replace(' ', '_')
                : "";
    }

    private String normalizeKind(String kind) {
        return StringUtils.hasText(kind) ? normalizePlacement(kind) : "none";
    }

    private int normalizeLimit(Integer limit, int maximumLimit) {
        return limit == null ? 2 : Math.max(1, Math.min(limit, maximumLimit));
    }

    private UUID parseUuid(String value) {
        if (!StringUtils.hasText(value)) return null;
        try {
            return UUID.fromString(value.trim());
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    private void addFileId(Set<String> ids, String id) {
        if (StringUtils.hasText(id)) ids.add(id.trim());
    }

    private String safeUrl(String value) {
        return htmlSanitizer.isSafeLink(value) ? value.trim() : null;
    }
}
