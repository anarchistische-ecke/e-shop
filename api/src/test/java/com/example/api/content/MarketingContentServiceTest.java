package com.example.api.content;

import com.example.api.admincms.DirectusAdminService;
import com.example.api.admincms.DirectusAdminModels.PromoCodeView;
import com.example.api.admincms.DirectusAdminModels.PromotionView;
import com.example.api.content.MarketingContentService.OperationalMediaReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class MarketingContentServiceTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-08-03T10:00:00Z");
    private static final String DESKTOP_IMAGE = "81111111-1111-4111-8111-111111111111";
    private static final String MOBILE_IMAGE = "82222222-2222-4222-8222-222222222222";
    private static final UUID PROMO_CODE_ID = UUID.fromString("91111111-1111-4111-8111-111111111111");

    @Mock
    private DirectusMarketingClient marketingClient;
    @Mock
    private DirectusContentClient contentClient;
    @Mock
    private DirectusAdminService adminService;

    @Test
    void homeCampaignHeaderReportsLaterIntersectionStartWithoutPublishingFutureContent() {
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(
                campaign(1, "without-creatives", 20, NOW.plusMinutes(1), null, null),
                campaign(2, "future", 10, NOW.plusMinutes(2), null, null),
                campaign(3, "disjoint", 30, NOW.plusMinutes(1), NOW.plusMinutes(2), null),
                campaign(4, "expired", 40, NOW.minusHours(1), NOW, null)
        ));
        when(marketingClient.fetchPublishedCreatives(List.of(1, 2, 3), "home_promo")).thenReturn(List.of(
                creative(21, 2, 1, NOW.plusMinutes(5), null, DESKTOP_IMAGE, null),
                creative(31, 3, 1, NOW.plusMinutes(3), null)
        ));
        var controller = new MarketingContentController(campaignService(), new DirectusContentProperties());
        var response = controller.activeCampaigns("Home-Promo", 2);

        assertThat(response.getBody()).isEmpty();
        assertThat(response.getHeaders().getCacheControl()).isEqualTo("no-store");
        assertThat(response.getHeaders().getFirst("X-CMS-Campaign-Next-Boundary"))
                .isEqualTo(NOW.plusMinutes(5).toInstant().toString());
        verifyNoInteractions(contentClient);
    }

    @Test
    void homeCampaignUsesOperationalExpiryAndOmitsScheduledCreative() {
        var linked = campaign(1, "current", 10, NOW, NOW.plusHours(3), "promotion");
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(linked));
        when(marketingClient.fetchPublishedCreatives(List.of(1), "home_promo")).thenReturn(List.of(
                creative(11, 1, 1, NOW, NOW.plusHours(2)),
                creative(12, 1, 2, NOW.plusHours(1), null)
        ));
        when(adminService.listPromotions()).thenReturn(List.of(new PromotionView(
                UUID.fromString(linked.promotionId()), "Sale", "PRODUCT_SALE", "ACTIVE",
                NOW.minusHours(1), NOW.plusMinutes(30), 10, null, null, "RUB", null, null, List.of(), true
        )));

        var result = campaignService().getActiveCampaignsWithBoundary("home_promo", 2);

        assertThat(result.campaigns()).extracting(MarketingContentModels.Campaign::slug).containsExactly("current");
        assertThat(result.campaigns().getFirst().creatives()).extracting(MarketingContentModels.Creative::id)
                .containsExactly("11");
        assertThat(result.nextBoundary()).isEqualTo(NOW.plusMinutes(30));
    }

    @Test
    void homeCampaignBoundaryIncludesScheduledOperationalPromoCode() {
        var linked = campaign(1, "scheduled-code", 10, NOW, null, "promo_code");
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(linked));
        when(marketingClient.fetchPublishedCreatives(List.of(1), "home_promo"))
                .thenReturn(List.of(creative(11, 1, 1, NOW.plusMinutes(1), null)));
        when(adminService.listPromoCodes()).thenReturn(List.of(new PromoCodeView(
                PROMO_CODE_ID, "SCHEDULED", "ACTIVE", 10, null, null,
                NOW.plusMinutes(2), null, null, 0, null, false
        )));

        var result = campaignService().getActiveCampaignsWithBoundary("home_promo", 2);

        assertThat(result.campaigns()).isEmpty();
        assertThat(result.nextBoundary()).isEqualTo(NOW.plusMinutes(2));
    }

    private MarketingContentService campaignService() {
        return new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true);
    }

    @Test
    void usesInclusiveStartExclusiveEndAndPriorityOrdering() {
        DirectusMarketingClient.DirectusCampaign highest = campaign(
                1, "highest", 20, NOW, NOW.plusHours(1), "none"
        );
        DirectusMarketingClient.DirectusCampaign lower = campaign(
                2, "lower", 10, NOW.minusHours(1), null, null
        );
        DirectusMarketingClient.DirectusCampaign expired = campaign(
                3, "expired", 100, NOW.minusHours(1), NOW, "none"
        );
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(lower, expired, highest));
        when(marketingClient.fetchPublishedCreatives(anyCollection(), eq("home_promo")))
                .thenReturn(List.of(
                        creative(11, 1, 10, NOW, NOW.plusMinutes(30)),
                        creative(12, 2, 10, null, null),
                        creative(13, 1, 100, NOW.minusHours(1), NOW)
                ));
        when(adminService.activePromotions()).thenReturn(List.of());
        when(adminService.listPromoCodes()).thenReturn(List.of());
        when(contentClient.fetchFiles(anyCollection())).thenReturn(List.of());

        MarketingContentService service = new MarketingContentService(
                marketingClient,
                contentClient,
                adminService,
                new CmsHtmlSanitizer(),
                Clock.fixed(NOW.toInstant(), ZoneOffset.UTC),
                true
        );

        List<MarketingContentModels.Campaign> result =
                service.getActiveCampaigns("home_promo", 2);

        assertThat(result).extracting(MarketingContentModels.Campaign::slug)
                .containsExactly("highest", "lower");
        assertThat(result.getFirst().creatives()).hasSize(1);
    }

    @Test
    void suppressesCampaignWhenOperationalRecordIsNotActive() {
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(
                campaign(1, "linked", 10, null, null, "promotion")
        ));
        when(marketingClient.fetchPublishedCreatives(anyCollection(), eq("home_hero")))
                .thenReturn(List.of(creative(11, 1, 10, null, null)));
        when(adminService.activePromotions()).thenReturn(List.of());
        when(adminService.listPromoCodes()).thenReturn(List.of());
        when(contentClient.fetchFiles(anyCollection())).thenReturn(List.of());

        MarketingContentService service = new MarketingContentService(
                marketingClient,
                contentClient,
                adminService,
                new CmsHtmlSanitizer(),
                Clock.fixed(NOW.toInstant(), ZoneOffset.UTC),
                true
        );

        assertThat(service.getActiveCampaigns("home_hero", 2)).isEmpty();
    }

    @Test
    void resolvesLandingCampaignBySlugBeyondPublicSlotLimit() {
        List<DirectusMarketingClient.DirectusCampaign> campaigns = IntStream.rangeClosed(1, 13)
                .mapToObj(index -> campaign(
                        index,
                        index == 13 ? "target-campaign" : "campaign-" + index,
                        10,
                        null,
                        null,
                        "none"
                ))
                .toList();
        List<DirectusMarketingClient.DirectusCreative> creatives = IntStream.rangeClosed(1, 13)
                .mapToObj(index -> creative(100 + index, index, 10, null, null))
                .toList();
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(campaigns);
        when(marketingClient.fetchPublishedCreatives(anyCollection(), eq("")))
                .thenReturn(creatives);
        when(adminService.activePromotions()).thenReturn(List.of());
        when(adminService.listPromoCodes()).thenReturn(List.of());
        when(contentClient.fetchFiles(anyCollection())).thenReturn(List.of());

        MarketingContentService service = new MarketingContentService(
                marketingClient,
                contentClient,
                adminService,
                new CmsHtmlSanitizer(),
                Clock.fixed(NOW.toInstant(), ZoneOffset.UTC),
                true
        );

        assertThat(service.getActiveCampaignBySlug("target-campaign").slug())
                .isEqualTo("target-campaign");
    }

    @Test
    void projectsActiveCampaignMediaThroughPublishedGateway() {
        var contentOnly = campaign(1, "content-only", 20, NOW, null, null);
        var linked = campaign(2, "promotion-linked", 10, NOW, null, "promotion");
        when(marketingClient.fetchPublishedCampaigns()).thenReturn(List.of(contentOnly, linked));
        when(marketingClient.fetchPublishedCreatives(anyCollection(), eq("home_promo")))
                .thenReturn(List.of(
                        creative(11, 1, 10, NOW, null, DESKTOP_IMAGE, MOBILE_IMAGE),
                        creative(22, 2, 10, null, null, DESKTOP_IMAGE, MOBILE_IMAGE)
                ));
        when(adminService.activePromotions()).thenReturn(List.of(new PromotionView(
                UUID.fromString(linked.promotionId()), "Active", "percent", "active", NOW, null,
                10, null, null, "RUB", null, null, List.of(), true
        )));
        when(adminService.listPromoCodes()).thenReturn(List.of());
        when(contentClient.fetchFiles(anyCollection())).thenReturn(List.of());
        when(contentClient.publishedAssetUrl(DESKTOP_IMAGE)).thenReturn("/published/desktop");
        when(contentClient.publishedAssetUrl(MOBILE_IMAGE)).thenReturn("/published/mobile");

        var campaigns = new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true)
                .getActiveCampaigns("home_promo", 2);

        assertThat(campaigns).extracting(MarketingContentModels.Campaign::slug)
                .containsExactly("content-only", "promotion-linked");
        assertThat(campaigns.getFirst().creatives().getFirst().image().url()).isEqualTo("/published/desktop");
        assertThat(campaigns.getFirst().creatives().getFirst().mobileImage().url()).isEqualTo("/published/mobile");
        assertThat(campaigns.getLast().creatives().getFirst().image().url()).isEqualTo("/published/desktop");
        assertThat(campaigns.getLast().creatives().getFirst().mobileImage().url()).isEqualTo("/published/mobile");
    }

    @Test
    void resolvesPublishedBannerSectionMediaAndKeepsRawPreviewUrl() {
        var relation = new DirectusMarketingClient.DirectusSectionBanner(
                3, 1, creative(11, 1, 10, null, null, DESKTOP_IMAGE, MOBILE_IMAGE)
        );
        when(marketingClient.fetchSectionBanners(eq(List.of(3)), eq(ContentAccessMode.PUBLISHED)))
                .thenReturn(List.of(relation));
        when(marketingClient.fetchSectionBanners(eq(List.of(3)), eq(ContentAccessMode.PREVIEW)))
                .thenReturn(List.of(relation));
        when(contentClient.fetchFiles(anyCollection())).thenReturn(List.of());
        when(contentClient.publishedAssetUrl(DESKTOP_IMAGE)).thenReturn("/published/desktop");
        when(contentClient.publishedAssetUrl(MOBILE_IMAGE)).thenReturn("/published/mobile");
        when(marketingClient.assetUrl(DESKTOP_IMAGE)).thenReturn("/assets/desktop");
        when(marketingClient.assetUrl(MOBILE_IMAGE)).thenReturn("/assets/mobile");

        var service = new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true);
        var published = service.getSectionCreatives(List.of(3), ContentAccessMode.PUBLISHED).get(3).getFirst();
        var preview = service.getSectionCreatives(List.of(3), ContentAccessMode.PREVIEW).get(3).getFirst();

        assertThat(published.image().url()).isEqualTo("/published/desktop");
        assertThat(published.mobileImage().url()).isEqualTo("/published/mobile");
        assertThat(preview.image().url()).isEqualTo("/assets/desktop");
        assertThat(preview.mobileImage().url()).isEqualTo("/assets/mobile");
    }

    @Test
    void operationalMediaRequiresTheExactPublishedReferenceAndAnActiveDefinition() {
        UUID mediaId = UUID.fromString(MOBILE_IMAGE);
        when(marketingClient.fetchPublishedCreativesForMedia(mediaId, 33)).thenReturn(List.of(
                creative(11, 99, 10, NOW.minusHours(1), NOW, null, MOBILE_IMAGE),
                creative(22, 2, 10, NOW, null, null, MOBILE_IMAGE)
        ));
        when(marketingClient.fetchPublishedCampaignsByIds(Set.of(2))).thenReturn(List.of(
                campaign(2, "promo-code", 10, NOW, null, "promo_code")
        ));
        when(adminService.getPromoCode(PROMO_CODE_ID)).thenReturn(
                new PromoCodeView(PROMO_CODE_ID, "SYNTHETIC", "ACTIVE", 10,
                        null, null, NOW, null, 1, 1, "", true),
                new PromoCodeView(PROMO_CODE_ID, "SYNTHETIC", "INACTIVE", 10,
                        null, null, NOW, null, 1, 1, "", false)
        );
        var service = new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true);

        var binding = List.of(new OperationalMediaReference(22, 2, "promo_code", PROMO_CODE_ID));
        assertThat(service.isPublishedOperationalMedia(mediaId, binding)).isTrue();
        assertThat(service.isPublishedOperationalMedia(mediaId, binding)).isFalse();
    }

    @Test
    void staleCampaignDefinitionCannotAuthorizeTheCurrentMediaBinding() {
        UUID mediaId = UUID.fromString(MOBILE_IMAGE);
        UUID currentDefinition = UUID.fromString("92222222-2222-4222-8222-222222222222");
        when(marketingClient.fetchPublishedCreativesForMedia(mediaId, 33)).thenReturn(List.of(
                creative(22, 2, 10, NOW, null, null, MOBILE_IMAGE)
        ));
        when(marketingClient.fetchPublishedCampaignsByIds(Set.of(2))).thenReturn(List.of(
                campaign(2, "cached-campaign", 10, NOW, null, "promo_code")
        ));
        var service = new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true);

        assertThat(service.isPublishedOperationalMedia(
                mediaId, List.of(new OperationalMediaReference(22, 2, "promo_code", currentDefinition))
        )).isFalse();
        verifyNoInteractions(adminService);
    }

    @Test
    void unrelatedOperationalMediaSkipsCommerceLookup() {
        UUID mediaId = UUID.fromString(MOBILE_IMAGE);
        when(marketingClient.fetchPublishedCreativesForMedia(mediaId, 33)).thenReturn(List.of(
                creative(11, 1, 10, NOW, null, DESKTOP_IMAGE, null)
        ));
        var service = new MarketingContentService(marketingClient, contentClient, adminService,
                new CmsHtmlSanitizer(), Clock.fixed(NOW.toInstant(), ZoneOffset.UTC), true);

        assertThat(service.isPublishedOperationalMedia(
                mediaId, List.of(new OperationalMediaReference(11, 1, "promo_code", PROMO_CODE_ID))
        )).isFalse();
        verifyNoInteractions(adminService);
    }

    private DirectusMarketingClient.DirectusCampaign campaign(
            int id,
            String slug,
            int priority,
            OffsetDateTime activeFrom,
            OffsetDateTime activeTo,
            String operationalKind
    ) {
        return new DirectusMarketingClient.DirectusCampaign(
                id,
                "published",
                NOW.minusDays(1),
                slug,
                slug,
                priority,
                id,
                activeFrom,
                activeTo,
                operationalKind,
                operationalKind != null && operationalKind.equals("promotion")
                        ? "11111111-1111-1111-1111-111111111111"
                        : null,
                "promo_code".equals(operationalKind) ? PROMO_CODE_ID.toString() : null,
                null,
                null
        );
    }

    private DirectusMarketingClient.DirectusCreative creative(
            int id,
            int campaign,
            int priority,
            OffsetDateTime activeFrom,
            OffsetDateTime activeTo
    ) {
        return creative(id, campaign, priority, activeFrom, activeTo, null, null);
    }

    private DirectusMarketingClient.DirectusCreative creative(
            int id,
            int campaign,
            int priority,
            OffsetDateTime activeFrom,
            OffsetDateTime activeTo,
            String desktopImage,
            String mobileImage
    ) {
        return new DirectusMarketingClient.DirectusCreative(
                id,
                campaign,
                "published",
                NOW.minusDays(1),
                "creative-" + id,
                "card",
                "home_promo",
                priority,
                id,
                null,
                null,
                "Creative " + id,
                "<p>Safe copy</p>",
                desktopImage,
                null,
                mobileImage,
                null,
                "Подробнее",
                "/promo/test",
                null,
                null,
                "warm",
                "split",
                activeFrom,
                activeTo
        );
    }
}
