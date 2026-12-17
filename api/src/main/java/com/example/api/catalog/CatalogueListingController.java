package com.example.api.catalog;

import com.example.api.catalog.CatalogueShopAttributes.BedSize;
import com.example.api.catalog.CatalogueShopAttributes.Fabric;
import com.example.catalog.domain.Category;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.service.CatalogService;
import com.example.common.domain.Money;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.text.Normalizer;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;

@RestController
@RequestMapping("/catalogue/listing")
public class CatalogueListingController {

    private static final int DEFAULT_SIZE = 12;
    private static final int MAX_SIZE = 24;
    private static final List<String> DEPARTMENT_ORDER = List.of("bedding", "towels", "blankets", "rugs",
            "pillow", "covers", "kazanova kids", "carpets");

    private final CatalogService catalogService;
    private final CatalogueResponseFactory responseFactory;
    private final CatalogueLeadPhotoProperties leadPhotos;

    public CatalogueListingController(
            CatalogService catalogService,
            CatalogueResponseFactory responseFactory,
            CatalogueLeadPhotoProperties leadPhotos
    ) {
        this.catalogService = catalogService;
        this.responseFactory = responseFactory;
        this.leadPhotos = leadPhotos;
    }

    @GetMapping
    public ResponseEntity<ListingResponse> getListing(
            @RequestParam(required = false) String category,
            @RequestParam(required = false) String scope,
            @RequestParam(required = false, name = "q") String query,
            @RequestParam(required = false) String brand,
            @RequestParam(required = false) String bedSize,
            @RequestParam(required = false) String fabric,
            @RequestParam(required = false) Long minPriceMinor,
            @RequestParam(required = false) Long maxPriceMinor,
            @RequestParam(defaultValue = "false") boolean inStock,
            @RequestParam(defaultValue = "false") boolean sale,
            @RequestParam(defaultValue = "bestMatch") String sort,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "" + DEFAULT_SIZE) int size
    ) {
        int safePage = Math.max(0, page);
        int safeSize = Math.max(1, Math.min(size, MAX_SIZE));
        String effectiveCategory = firstText(category, scope);
        String normalizedQuery = normalize(query);
        String searchQuery = normalizedQuery.replaceAll("(?U)\\b(?:казанова|казанов)\\b", "kazanov");

        List<Product> categoryProducts = catalogService.getProducts(effectiveCategory, null).stream()
                .filter(Product::isIsActive)
                .toList();
        Map<UUID, ProductImage> primaryImages = catalogService.getPrimaryProductImages(
                categoryProducts.stream().map(Product::getId).toList(), leadPhotos.getLeadPhotos()
        );
        var variantMapper = responseFactory.catalogueVariantMapper();
        List<Candidate> categoryCandidates = categoryProducts.stream()
                .map(product -> toCandidate(product, primaryImages.get(product.getId()), variantMapper))
                .toList();

        SearchResult searchResult = applySearch(categoryCandidates, searchQuery);
        List<Candidate> facetCandidates = searchResult.candidates();
        Facets facets = buildFacets(facetCandidates, effectiveCategory);

        long lowerBound = minPriceMinor != null ? Math.max(0L, minPriceMinor) : Long.MIN_VALUE;
        long upperBound = maxPriceMinor != null ? Math.max(0L, maxPriceMinor) : Long.MAX_VALUE;
        if (lowerBound > upperBound) {
            long swap = lowerBound;
            lowerBound = upperBound;
            upperBound = swap;
        }
        final long minBound = lowerBound;
        final long maxBound = upperBound;

        BedSize querySize = StringUtils.hasText(bedSize) ? null : CatalogueShopAttributes.bedSizeInText(searchQuery);
        String sizeKey = firstText(bedSize, querySize != null ? querySize.key : null);
        Fabric queryFabric = StringUtils.hasText(fabric) ? null : CatalogueShopAttributes.fabricInQuery(searchQuery);
        String fabricKey = firstText(fabric, queryFabric != null ? queryFabric.key : null);
        boolean priceFilter = minPriceMinor != null || maxPriceMinor != null;
        boolean variantFilters = inStock || sale || minPriceMinor != null || maxPriceMinor != null || sizeKey != null;
        Predicate<VariantChoice> matches = choice -> (sizeKey == null || (choice.size() != null && choice.size().key.equals(sizeKey)))
                && (!(inStock || sizeKey != null) || choice.stock() > 0)
                && (!sale || choice.response().isOnSale())
                && (!priceFilter || (choice.priceMinor() != Long.MAX_VALUE
                        && choice.priceMinor() >= minBound && choice.priceMinor() <= maxBound));

        List<Candidate> filtered = facetCandidates.stream()
                .filter(candidate -> !StringUtils.hasText(brand)
                        || Objects.equals(normalize(candidate.brandSlug()), normalize(brand)))
                .filter(candidate -> fabricKey == null
                        || candidate.fabrics().stream().anyMatch(value -> value.key.equals(fabricKey)))
                .map(candidate -> variantFilters ? candidate.withChoices(candidate.choices().stream().filter(matches).toList()) : candidate)
                .filter(candidate -> !variantFilters || !candidate.choices().isEmpty())
                .sorted(candidateComparator(sort, searchQuery))
                .toList();
        if ("bestMatch".equals(sort) && searchQuery.isBlank()) {
            filtered = browseOrder(filtered);
        }

        int totalItems = filtered.size();
        int totalPages = totalItems == 0 ? 0 : (int) Math.ceil(totalItems / (double) safeSize);
        int fromIndex = (int) Math.min(totalItems, (long) safePage * safeSize);
        int toIndex = Math.min(totalItems, fromIndex + safeSize);
        List<ProductCard> items = filtered.subList(fromIndex, toIndex).stream()
                .map(candidate -> toProductCard(candidate, sizeKey != null || priceFilter || sale))
                .toList();

        return ResponseEntity.ok()
                .cacheControl(CacheControl.maxAge(Duration.ofSeconds(60)).cachePublic())
                .body(new ListingResponse(
                        items,
                        safePage,
                        safeSize,
                        totalItems,
                        totalPages,
                        searchResult.appliedQuery(),
                        searchResult.correction(),
                        facets
                ));
    }

    private Candidate toCandidate(Product product, ProductImage primaryImage,
                                  Function<ProductVariant, CatalogController.VariantResponse> variantMapper) {
        List<VariantChoice> choices = product.getVariants() == null ? List.of() : product.getVariants().stream()
                .filter(Objects::nonNull)
                .map(variant -> {
                    BedSize size = CatalogueShopAttributes.bedSize(variant);
                    CatalogController.VariantResponse display = variantMapper.apply(variant);
                    if (size != null && !StringUtils.hasText(display.getSizeLabel())) {
                        display.setSizeLabel(size.label);
                    }
                    return new VariantChoice(display, size);
                })
                .sorted(Comparator.comparing((VariantChoice choice) -> choice.stock() <= 0)
                        .thenComparingLong(VariantChoice::priceMinor)
                        .thenComparing(choice -> choice.response().getName(), Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER)))
                .toList();

        return new Candidate(product, primaryImage, choices, CatalogueShopAttributes.fabrics(product), searchText(product), 0);
    }

    private SearchResult applySearch(List<Candidate> candidates, String normalizedQuery) {
        if (!StringUtils.hasText(normalizedQuery)) {
            return new SearchResult(candidates, "", null);
        }

        List<Candidate> direct = rankedMatches(candidates, normalizedQuery);
        if (!direct.isEmpty()) {
            return new SearchResult(direct, normalizedQuery, null);
        }

        String correction = resolveCorrection(candidates, normalizedQuery);
        if (!StringUtils.hasText(correction)) {
            return new SearchResult(List.of(), normalizedQuery, null);
        }
        List<Candidate> corrected = rankedMatches(candidates, correction);
        return new SearchResult(
                corrected,
                corrected.isEmpty() ? normalizedQuery : correction,
                corrected.isEmpty() ? null : correction
        );
    }

    private List<Candidate> rankedMatches(List<Candidate> candidates, String query) {
        return candidates.stream()
                .map(candidate -> {
                    int fullScore = score(candidate.searchText(), query);
                    return candidate.withSearchScore(fullScore == 0 ? 0
                            : fullScore + 2 * score(normalize(candidate.product().getName()), query));
                })
                .filter(candidate -> candidate.searchScore() > 0)
                .sorted(Comparator.comparingInt(Candidate::searchScore).reversed())
                .toList();
    }

    private int score(String searchable, String query) {
        if (!StringUtils.hasText(query) || !StringUtils.hasText(searchable)) {
            return 0;
        }
        if (searchable.equals(query)) {
            return 1000;
        }
        if (searchable.startsWith(query)) {
            return 800;
        }
        if (searchable.contains(query)) {
            return 600;
        }

        String[] queryTokens = query.split(" ");
        String[] valueTokens = searchable.split(" ");
        int score = 0;
        for (String queryToken : queryTokens) {
            int best = 0;
            for (String valueToken : valueTokens) {
                if (valueToken.startsWith(queryToken)) {
                    best = Math.max(best, 120);
                } else if (levenshtein(valueToken, queryToken) <= Math.max(1, queryToken.length() / 4)) {
                    best = Math.max(best, 80);
                }
            }
            if (best == 0) {
                return 0;
            }
            score += best;
        }
        return score;
    }

    private String resolveCorrection(List<Candidate> candidates, String query) {
        if (!StringUtils.hasText(query) || query.contains(" ")) {
            return null;
        }
        Set<String> dictionary = new LinkedHashSet<>();
        candidates.forEach(candidate -> {
            for (String token : candidate.searchText().split(" ")) {
                if (token.length() >= 3) {
                    dictionary.add(token);
                }
            }
        });
        return dictionary.stream()
                .map(value -> Map.entry(value, levenshtein(value, query)))
                .filter(entry -> entry.getValue() <= Math.max(1, query.length() / 3))
                .min(Comparator
                        .comparingInt((Map.Entry<String, Integer> entry) -> entry.getValue())
                        .thenComparing(Map.Entry::getKey))
                .map(Map.Entry::getKey)
                .orElse(null);
    }

    private Comparator<Candidate> candidateComparator(String sort, String query) {
        Comparator<Candidate> chosen = switch (Optional.ofNullable(sort).orElse("bestMatch")) {
            case "newest" -> Comparator.comparing(
                    candidate -> Optional.ofNullable(candidate.product().getCreatedAt()).orElse(OffsetDateTime.MIN),
                    Comparator.reverseOrder()
            );
            case "priceAsc" -> Comparator.comparingLong(Candidate::priceMinor);
            case "priceDesc" -> Comparator.comparingLong(Candidate::priceMinor).reversed();
            case "discount" -> Comparator.comparingInt(
                    (Candidate candidate) -> Optional.ofNullable(candidate.variantResponse())
                            .map(CatalogController.VariantResponse::getDiscountPercent)
                            .orElse(0)
            ).reversed();
            default -> StringUtils.hasText(query)
                    ? Comparator.comparingInt(Candidate::searchScore).reversed()
                    : Comparator.comparing((Candidate candidate) -> candidate.stock() <= 0);
        };
        return Comparator.comparing((Candidate candidate) -> candidate.primaryImage() == null)
                .thenComparing(chosen)
                .thenComparing(candidate -> Optional.ofNullable(candidate.product().getName()).orElse(""), String.CASE_INSENSITIVE_ORDER);
    }

    private List<Candidate> browseOrder(List<Candidate> candidates) {
        Map<String, Integer> familyPositions = new LinkedHashMap<>();
        Map<String, Integer> departmentPositions = new LinkedHashMap<>();
        List<BrowsePlacement> placements = new ArrayList<>();
        // Give each collection one position before its other colours compete again.
        List<Candidate> diverse = candidates.stream()
                .map(candidate -> {
                    String name = Objects.toString(candidate.product().getName(), "").strip();
                    int parenthetical = name.indexOf('(');
                    String collectionName = parenthetical > 0 ? name.substring(0, parenthetical) : name;
                    String family = (candidate.stock() > 0 ? "available " : "sold-out ")
                            + normalize(collectionName).replaceAll("^коллекция ", "")
                                    .replaceAll("^(\\S+\\s+\\S+).*$", "$1");
                    return new BrowsePlacement(candidate, familyPositions.merge(family, 1, Integer::sum));
                })
                .sorted(Comparator.comparingInt(BrowsePlacement::position))
                .map(BrowsePlacement::candidate)
                .toList();
        for (Candidate candidate : diverse) {
            String department = department(candidate.product());
            int priority = DEPARTMENT_ORDER.indexOf(department);
            if (priority < 0) priority = DEPARTMENT_ORDER.size();
            int slot = departmentPositions.merge(department, 1, Integer::sum) - 1;
            int position = priority + slot * (priority == 0 ? 2 : 10);
            placements.add(new BrowsePlacement(candidate, position));
        }
        return placements.stream()
                .sorted(Comparator.comparing((BrowsePlacement entry) -> entry.candidate().stock() <= 0)
                        .thenComparing(entry -> entry.candidate().primaryImage() == null)
                        .thenComparingInt(BrowsePlacement::position))
                .map(BrowsePlacement::candidate)
                .toList();
    }

    private String department(Product product) {
        if (product.getCategories() == null) return "";
        return product.getCategories().stream()
                .filter(Objects::nonNull)
                .map(category -> normalize(category.getSlug()))
                .map(slug -> slug.equals("kpb") || slug.startsWith("постельное белье") ? "bedding" : slug)
                .min(Comparator.comparingInt(key -> {
                    int index = DEPARTMENT_ORDER.indexOf(key);
                    return index < 0 ? DEPARTMENT_ORDER.size() : index;
                }))
                .orElse("");
    }

    private record BrowsePlacement(Candidate candidate, int position) {}

    private Facets buildFacets(List<Candidate> candidates, String effectiveCategory) {
        long min = candidates.stream().flatMap(candidate -> candidate.choices().stream()).mapToLong(VariantChoice::priceMinor)
                .filter(value -> value != Long.MAX_VALUE)
                .min()
                .orElse(0L);
        long max = candidates.stream().flatMap(candidate -> candidate.choices().stream()).mapToLong(VariantChoice::priceMinor)
                .filter(value -> value != Long.MAX_VALUE)
                .max()
                .orElse(0L);

        Map<String, BrandAccumulator> brands = new LinkedHashMap<>();
        candidates.forEach(candidate -> {
            if (!StringUtils.hasText(candidate.brandSlug())) {
                return;
            }
            brands.computeIfAbsent(
                    candidate.brandSlug(),
                    ignored -> new BrandAccumulator(candidate.brandSlug(), candidate.brandName())
            ).increment();
        });

        Optional<Category> activeCategory = StringUtils.hasText(effectiveCategory)
                ? catalogService.getBySlug(effectiveCategory)
                : Optional.empty();
        List<CategoryFacet> childCategories = catalogService.listAllInCategory().stream()
                .filter(Category::isIsActive)
                .filter(category -> activeCategory
                        .map(parent -> category.getParent() != null
                                && Objects.equals(category.getParent().getId(), parent.getId()))
                        .orElseGet(() -> category.getParent() == null))
                .map(category -> new CategoryFacet(
                        category.getId(),
                        category.getSlug(),
                        category.getName(),
                        countCategoryCandidates(candidates, category)
                ))
                .filter(facet -> facet.count() > 0)
                .toList();

        return new Facets(
                new PriceFacet(min, max),
                brands.values().stream()
                        .map(value -> new BrandFacet(value.slug, value.name, value.count))
                        .sorted(Comparator.comparing(BrandFacet::name, Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER)))
                        .toList(),
                childCategories,
                java.util.Arrays.stream(BedSize.values()).map(size -> new ShopFacet(size.key, size.label,
                        candidates.stream().filter(candidate -> candidate.choices().stream()
                                .anyMatch(choice -> choice.size() == size && choice.stock() > 0)).count()))
                        .filter(facet -> facet.count() > 0).toList(),
                java.util.Arrays.stream(Fabric.values()).map(fabric -> new ShopFacet(fabric.key, fabric.label,
                        candidates.stream().filter(candidate -> candidate.fabrics().contains(fabric)).count()))
                        .filter(facet -> facet.count() > 0).toList(),
                candidates.stream().filter(candidate -> candidate.choices().stream()
                        .anyMatch(choice -> choice.response().isOnSale() && choice.stock() > 0)).count()
        );
    }

    private long countCategoryCandidates(List<Candidate> candidates, Category category) {
        String path = Optional.ofNullable(category.getFullPath()).orElse(category.getSlug());
        return candidates.stream()
                .filter(candidate -> candidate.product().getCategories() != null
                        && candidate.product().getCategories().stream()
                                .filter(Objects::nonNull)
                                .anyMatch(productCategory -> Optional.ofNullable(productCategory.getFullPath())
                                        .orElse(productCategory.getSlug())
                                        .startsWith(path)))
                .count();
    }

    private ProductCard toProductCard(Candidate candidate, boolean preselectVariant) {
        Product product = candidate.product();
        CatalogController.VariantResponse variant = candidate.variantResponse();
        List<CatalogController.CategorySummary> categories = categorySummaries(product);
        List<CatalogController.ImageResponse> images = candidate.primaryImage() != null
                ? List.of(responseFactory.toImageResponse(candidate.primaryImage()))
                : List.of();
        MediaModels.MediaManifest media = candidate.primaryImage() != null
                ? responseFactory.toMediaManifest(candidate.primaryImage(), product.getName())
                : null;

        return new ProductCard(
                product.getId(),
                product.getSlug(),
                product.getName(),
                summarize(product.getDescription()),
                summarize(product.getDescription()),
                categories.isEmpty() ? null : categories.getFirst().getSlug(),
                categories,
                candidate.brandSlug(),
                candidate.brandName(),
                variant,
                candidate.choices().stream().map(VariantChoice::response).toList(),
                true,
                preselectVariant,
                variant != null ? variant.getPrice() : null,
                variant != null ? variant.getOldPrice() : null,
                candidate.onSale(),
                variant != null ? variant.getDiscountPercent() : null,
                candidate.stock(),
                candidate.stock() > 0,
                images,
                media,
                materialSizeAttributes(product, candidate),
                candidate.choices().stream().filter(choice -> choice.stock() > 0 && choice.size() != null)
                        .map(choice -> choice.size().label).distinct().toList(),
                candidate.choices().stream().filter(choice -> choice.stock() > 0 && choice.priceMinor() != Long.MAX_VALUE)
                        .mapToLong(VariantChoice::priceMinor).max().orElse(0),
                badges(candidate)
        );
    }

    private List<CatalogController.CategorySummary> categorySummaries(Product product) {
        if (product.getCategories() == null) {
            return List.of();
        }
        return product.getCategories().stream()
                .filter(Objects::nonNull)
                .sorted(Comparator.comparing(category -> Optional.ofNullable(category.getFullPath()).orElse(category.getSlug())))
                .map(category -> new CatalogController.CategorySummary(
                        category.getId(),
                        category.getName(),
                        category.getSlug(),
                        category.getFullPath()
                ))
                .toList();
    }

    private List<String> materialSizeAttributes(Product product, Candidate candidate) {
        LinkedHashSet<String> attributes = new LinkedHashSet<>();
        responseFactory.deserializeSpecifications(product.getSpecifications()).stream()
                .flatMap(section -> Optional.ofNullable(section.getItems()).orElse(List.of()).stream())
                .filter(item -> StringUtils.hasText(item.getValue()))
                .filter(item -> {
                    String label = normalize(item.getLabel());
                    return label.contains("материал")
                            || label.contains("ткан")
                            || label.contains("состав")
                            || label.contains("размер");
                })
                .limit(2)
                .forEach(item -> attributes.add(item.getLabel() + ": " + item.getValue()));
        if (attributes.isEmpty() && !candidate.fabrics().isEmpty()) {
            attributes.add(candidate.fabrics().getFirst().label);
        }
        return attributes.stream().limit(3).toList();
    }

    private List<String> badges(Candidate candidate) {
        List<String> badges = new ArrayList<>();
        if (candidate.onSale()) {
            badges.add("sale");
        }
        if (candidate.stock() <= 0) {
            badges.add("out_of_stock");
        } else if (candidate.stock() <= 3) {
            badges.add("low_stock");
        } else {
            badges.add("in_stock");
        }
        return badges;
    }

    private String searchText(Product product) {
        StringBuilder value = new StringBuilder();
        append(value, product.getName());
        append(value, product.getDescription());
        append(value, product.getSlug());
        if (product.getVariants() != null) {
            product.getVariants().stream().filter(Objects::nonNull).forEach(variant -> {
                append(value, variant.getName());
                append(value, variant.getSizeLabel());
                BedSize size = CatalogueShopAttributes.bedSize(variant);
                if (size != null) append(value, size.label);
            });
        }
        if (product.getBrand() != null) {
            append(value, product.getBrand().getName());
            append(value, product.getBrand().getSlug());
        }
        if (product.getCategories() != null) {
            product.getCategories().forEach(category -> {
                if (category != null) {
                    append(value, category.getName());
                    append(value, category.getSlug());
                }
            });
        }
        return normalize(value.toString());
    }

    private void append(StringBuilder builder, String value) {
        if (StringUtils.hasText(value)) {
            builder.append(' ').append(value);
        }
    }

    private String summarize(String value) {
        if (!StringUtils.hasText(value)) {
            return "";
        }
        String compact = value.replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();
        return compact.length() <= 160 ? compact : compact.substring(0, 157).trim() + "...";
    }

    private String firstText(String first, String second) {
        if (StringUtils.hasText(first)) {
            return first.trim();
        }
        return StringUtils.hasText(second) ? second.trim() : null;
    }

    private String normalize(String value) {
        if (!StringUtils.hasText(value)) {
            return "";
        }
        return Normalizer.normalize(value, Normalizer.Form.NFKD)
                .toLowerCase(Locale.ROOT)
                .replace('ё', 'е')
                .replaceAll("\\p{M}+", "")
                .replaceAll("[^\\p{L}\\p{N}]+", " ")
                .trim()
                .replaceAll("\\s+", " ");
    }

    private int levenshtein(String left, String right) {
        int[] previous = new int[right.length() + 1];
        int[] current = new int[right.length() + 1];
        for (int index = 0; index <= right.length(); index++) {
            previous[index] = index;
        }
        for (int leftIndex = 1; leftIndex <= left.length(); leftIndex++) {
            current[0] = leftIndex;
            for (int rightIndex = 1; rightIndex <= right.length(); rightIndex++) {
                int substitution = previous[rightIndex - 1]
                        + (left.charAt(leftIndex - 1) == right.charAt(rightIndex - 1) ? 0 : 1);
                current[rightIndex] = Math.min(
                        Math.min(current[rightIndex - 1] + 1, previous[rightIndex] + 1),
                        substitution
                );
            }
            int[] swap = previous;
            previous = current;
            current = swap;
        }
        return previous[right.length()];
    }

    private record VariantChoice(CatalogController.VariantResponse response, BedSize size) {
        int stock() {
            return response.getStock();
        }

        long priceMinor() {
            return response.getPrice() != null ? response.getPrice().getAmount() : Long.MAX_VALUE;
        }
    }

    private record Candidate(
            Product product,
            ProductImage primaryImage,
            List<VariantChoice> choices,
            List<Fabric> fabrics,
            String searchText,
            int searchScore
    ) {
        Candidate withSearchScore(int score) {
            return new Candidate(product, primaryImage, choices, fabrics, searchText, score);
        }

        Candidate withChoices(List<VariantChoice> matching) {
            return new Candidate(product, primaryImage, matching, fabrics, searchText, searchScore);
        }

        CatalogController.VariantResponse variantResponse() {
            return choices.isEmpty() ? null : choices.getFirst().response();
        }

        long priceMinor() {
            return choices.isEmpty() ? Long.MAX_VALUE : choices.getFirst().priceMinor();
        }

        int stock() {
            return choices.stream().mapToInt(VariantChoice::stock).sum();
        }

        boolean onSale() {
            return variantResponse() != null && variantResponse().isOnSale();
        }

        String brandSlug() {
            return product.getBrand() == null ? null : product.getBrand().getSlug();
        }

        String brandName() {
            return product.getBrand() == null ? null : product.getBrand().getName();
        }
    }

    private record SearchResult(
            List<Candidate> candidates,
            String appliedQuery,
            String correction
    ) {
    }

    private static final class BrandAccumulator {
        private final String slug;
        private final String name;
        private int count;

        private BrandAccumulator(String slug, String name) {
            this.slug = slug;
            this.name = name;
        }

        private void increment() {
            count++;
        }
    }

    public record ListingResponse(
            List<ProductCard> items,
            int page,
            int size,
            int totalItems,
            int totalPages,
            String appliedQuery,
            String correction,
            Facets facets
    ) {
    }

    public record ProductCard(
            UUID id,
            String slug,
            String name,
            String summary,
            String description,
            String category,
            List<CatalogController.CategorySummary> categories,
            String brand,
            String brandName,
            CatalogController.VariantResponse primaryVariant,
            List<CatalogController.VariantResponse> variants,
            boolean listingVariantsScoped,
            boolean preselectVariant,
            Money price,
            Money oldPrice,
            boolean onSale,
            Integer discountPercent,
            int stock,
            boolean inStock,
            List<CatalogController.ImageResponse> images,
            MediaModels.MediaManifest primaryMedia,
            List<String> attributes,
            List<String> availableSizes,
            long maxPriceMinor,
            List<String> badges
    ) {
    }

    public record Facets(
            PriceFacet price,
            List<BrandFacet> brands,
            List<CategoryFacet> childCategories,
            List<ShopFacet> bedSizes,
            List<ShopFacet> fabrics,
            long saleCount
    ) {
    }

    public record ShopFacet(String key, String label, long count) {}

    public record PriceFacet(long minMinor, long maxMinor) {
    }

    public record BrandFacet(String slug, String name, int count) {
    }

    public record CategoryFacet(UUID id, String slug, String name, long count) {
    }
}
