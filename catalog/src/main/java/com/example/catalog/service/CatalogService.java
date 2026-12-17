package com.example.catalog.service;

import com.example.catalog.domain.Brand;
import com.example.catalog.domain.Category;
import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductImage;
import com.example.catalog.domain.ProductVariant;
import com.example.catalog.repository.BrandRepository;
import com.example.catalog.repository.CategoryRepository;
import com.example.catalog.repository.ProductRepository;
import com.example.catalog.repository.ProductImageRepository;
import com.example.catalog.repository.ProductVariantRepository;
import com.example.common.domain.Money;
import jakarta.transaction.Transactional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

@Service
@Transactional
public class CatalogService {
    private static final String FOREIGN_KEY_SQL_STATE = "23503";

    private final ProductRepository productRepository;
    private final ProductVariantRepository variantRepository;
    private final BrandRepository brandRepository;
    private final CategoryRepository categoryRepository;
    private final ProductImageRepository imageRepository;

    @Autowired
    public CatalogService(ProductRepository productRepository, ProductVariantRepository variantRepository, BrandRepository brandRepository, CategoryRepository categoryRepository, ProductImageRepository imageRepository) {
        this.productRepository = productRepository;
        this.variantRepository = variantRepository;
        this.brandRepository = brandRepository;
        this.categoryRepository = categoryRepository;
        this.imageRepository = imageRepository;
    }

    public Product createProduct(String name, String description, String slug) {
        String normalizedSlug = ProductSlugNormalizer.normalize(slug);
        ensureProductSlugAvailable(normalizedSlug, null);
        Product product = new Product(name, description, normalizedSlug);
        return productRepository.save(product);
    }

    public ProductVariant addVariant(UUID productId,
                                     String sku,
                                     String name,
                                     Money price,
                                     int stock,
                                     Integer weightGrossG,
                                     Integer lengthMm,
                                     Integer widthMm,
                                     Integer heightMm,
                                     String colorCode,
                                     String colorLabel,
                                     String colorHex,
                                     String sizeCode,
                                     String sizeLabel,
                                     Integer sortOrder) {
        Product product = productRepository.findById(productId).orElseThrow(() -> new IllegalArgumentException("Product not found: " + productId));
        ProductVariant variant = new ProductVariant(sku, name, price, stock);
        applyVariantMerchandising(variant, weightGrossG, lengthMm, widthMm, heightMm, colorCode, colorLabel, colorHex, sizeCode, sizeLabel, sortOrder);
        product.addVariant(variant);
        // persist the new variant explicitly and return the managed instance with its generated id
        return variantRepository.save(variant);
    }

    public ProductVariant updateVariant(UUID productId,
                                        UUID variantId,
                                        String name,
                                        Money price,
                                        int stock,
                                        Integer weightGrossG,
                                        Integer lengthMm,
                                        Integer widthMm,
                                        Integer heightMm,
                                        String colorCode,
                                        String colorLabel,
                                        String colorHex,
                                        String sizeCode,
                                        String sizeLabel,
                                        Integer sortOrder) {
        return updateVariant(productId, variantId, null, name, price, stock, weightGrossG, lengthMm, widthMm, heightMm, colorCode, colorLabel, colorHex, sizeCode, sizeLabel, sortOrder);
    }

    public ProductVariant updateVariant(UUID productId,
                                        UUID variantId,
                                        String sku,
                                        String name,
                                        Money price,
                                        int stock,
                                        Integer weightGrossG,
                                        Integer lengthMm,
                                        Integer widthMm,
                                        Integer heightMm,
                                        String colorCode,
                                        String colorLabel,
                                        String colorHex,
                                        String sizeCode,
                                        String sizeLabel,
                                        Integer sortOrder) {
        ProductVariant variant = getVariant(productId, variantId);
        updateSkuIfProvided(variant, sku);
        if (name != null && !name.isBlank()) {
            variant.setName(name);
        }
        if (price != null) {
            variant.setPrice(price);
        }
        variant.setStockQuantity(stock);
        applyVariantMerchandising(variant, weightGrossG, lengthMm, widthMm, heightMm, colorCode, colorLabel, colorHex, sizeCode, sizeLabel, sortOrder);
        return variantRepository.save(variant);
    }

    private void applyVariantMerchandising(ProductVariant variant,
                                           Integer weightGrossG,
                                           Integer lengthMm,
                                           Integer widthMm,
                                           Integer heightMm,
                                           String colorCode,
                                           String colorLabel,
                                           String colorHex,
                                           String sizeCode,
                                           String sizeLabel,
                                           Integer sortOrder) {
        if (weightGrossG != null) {
            variant.setWeightGrossG(weightGrossG);
        }
        if (lengthMm != null) {
            variant.setLengthMm(lengthMm);
        }
        if (widthMm != null) {
            variant.setWidthMm(widthMm);
        }
        if (heightMm != null) {
            variant.setHeightMm(heightMm);
        }
        variant.setColorCode(normalizeNullable(colorCode));
        variant.setColorLabel(normalizeNullable(colorLabel));
        variant.setColorHex(normalizeNullable(colorHex));
        variant.setSizeCode(normalizeNullable(sizeCode));
        variant.setSizeLabel(normalizeNullable(sizeLabel));
        variant.setSortOrder(sortOrder);
    }

    private String normalizeNullable(String value) {
        if (value == null) {
            return null;
        }
        String normalized = value.trim();
        return normalized.isBlank() ? null : normalized;
    }

    public ProductVariant getVariant(UUID productId, UUID variantId) {
        ProductVariant variant = variantRepository.findWithProductById(variantId)
                .orElseThrow(() -> new IllegalArgumentException("Variant not found: " + variantId));
        if (variant.getProduct() == null || !variant.getProduct().getId().equals(productId)) {
            throw new IllegalArgumentException("Variant does not belong to product: " + productId);
        }
        return variant;
    }

    @Transactional
    public Optional<ProductVariant> getVariant(UUID variantId) {
        Optional<ProductVariant> variant = variantRepository.findWithProductById(variantId);
        variant.map(ProductVariant::getProduct).ifPresent(this::hydrateProduct);
        return variant;
    }

    private void updateSkuIfProvided(ProductVariant variant, String sku) {
        if (sku == null) {
            return;
        }
        String normalizedSku = sku.trim();
        if (normalizedSku.isBlank()) {
            throw new IllegalArgumentException("SKU must not be blank");
        }
        if (Objects.equals(normalizedSku, variant.getSku())) {
            return;
        }
        variantRepository.findBySku(normalizedSku)
                .filter(existing -> !Objects.equals(existing.getId(), variant.getId()))
                .ifPresent(existing -> {
                    throw new IllegalArgumentException("SKU already exists: " + normalizedSku);
                });
        variant.setSku(normalizedSku);
    }

    public void deleteVariant(UUID productId, UUID variantId) {
        ProductVariant variant = variantRepository.findWithProductById(variantId)
                .orElseThrow(() -> new IllegalArgumentException("Variant not found: " + variantId));
        if (variant.getProduct() == null || !variant.getProduct().getId().equals(productId)) {
            throw new IllegalArgumentException("Variant does not belong to product: " + productId);
        }
        try {
            variantRepository.delete(variant);
            variantRepository.flush();
        } catch (DataIntegrityViolationException error) {
            throw translateForeignKeyConflict(error, "Вариант связан с историей операций и не может быть удалён.");
        }
    }

    public ProductImage addProductImage(UUID productId, String url, String objectKey, int position, UUID variantId) {
        Product product = productRepository.findById(productId).orElseThrow(() -> new IllegalArgumentException("Product not found: " + productId));
        ProductVariant variant = null;
        if (variantId != null) {
            variant = variantRepository.findById(variantId)
                    .orElseThrow(() -> new IllegalArgumentException("Variant not found: " + variantId));
            if (variant.getProduct() == null || !variant.getProduct().getId().equals(productId)) {
                throw new IllegalArgumentException("Variant does not belong to product: " + productId);
            }
        }
        int safePosition = Math.max(0, position);
        ProductImage image = new ProductImage(product, url, objectKey, safePosition);
        image.setVariant(variant);
        product.addImage(image);
        return imageRepository.save(image);
    }

    public List<ProductImage> getProductImages(UUID productId) {
        List<ProductImage> images = imageRepository.findByProduct_IdOrderByPositionAscCreatedAtDesc(productId);
        images.forEach(img -> {
            if (img.getVariant() != null) {
                img.getVariant().getId(); // initialize lazy relation for mapping
            }
        });
        return images;
    }

    public Map<UUID, ProductImage> getPrimaryProductImages(Collection<UUID> productIds, Map<UUID, UUID> preferredImageIds) {
        if (productIds == null || productIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, ProductImage> primaryByProduct = new LinkedHashMap<>();
        imageRepository.findByProduct_IdInOrderByPositionAscCreatedAtDesc(productIds)
                .forEach(image -> {
                    if (image.getProduct() != null && image.getProduct().getId() != null) {
                        UUID productId = image.getProduct().getId();
                        if (Objects.equals(preferredImageIds.get(productId), image.getId())) {
                            primaryByProduct.put(productId, image);
                        } else {
                            primaryByProduct.putIfAbsent(productId, image);
                        }
                    }
                });
        return primaryByProduct;
    }

    public ProductImage getProductImage(UUID imageId) {
        return imageRepository.findById(imageId)
                .orElseThrow(() -> new IllegalArgumentException("Image not found: " + imageId));
    }

    public Optional<ProductImage> findProductImageByObjectKey(String objectKey) {
        return imageRepository.findByObjectKey(objectKey);
    }

    public String removeProductImage(UUID productId, UUID imageId) {
        ProductImage image = imageRepository.findById(imageId)
                .orElseThrow(() -> new IllegalArgumentException("Image not found: " + imageId));
        if (image.getProduct() == null || !image.getProduct().getId().equals(productId)) {
            throw new IllegalArgumentException("Image does not belong to product: " + productId);
        }
        String objectKey = image.getObjectKey();
        image.getProduct().removeImage(image);
        imageRepository.delete(image);
        return objectKey;
    }

    public ProductImage updateProductImage(UUID productId, UUID imageId, UUID variantId, Integer position) {
        ProductImage image = imageRepository.findById(imageId)
                .orElseThrow(() -> new IllegalArgumentException("Image not found: " + imageId));
        if (image.getProduct() == null || !image.getProduct().getId().equals(productId)) {
            throw new IllegalArgumentException("Image does not belong to product: " + productId);
        }
        ProductVariant variant = null;
        if (variantId != null) {
            variant = variantRepository.findById(variantId)
                    .orElseThrow(() -> new IllegalArgumentException("Variant not found: " + variantId));
            if (variant.getProduct() == null || !variant.getProduct().getId().equals(productId)) {
                throw new IllegalArgumentException("Variant does not belong to product: " + productId);
            }
        }
        image.setVariant(variant);
        if (position != null) {
            image.setPosition(Math.max(0, position));
        }
        return imageRepository.save(image);
    }

    public List<Product> getProducts(String categorySlug, String brandSlug) {
        boolean hasCategory = categorySlug != null && !categorySlug.isBlank();
        boolean hasBrand = brandSlug != null && !brandSlug.isBlank();
        String categoryPath = null;
        if (hasCategory) {
            categoryPath = resolveCategory(categorySlug).map(Category::getFullPath).orElse(null);
            if (categoryPath == null) {
                return List.of();
            }
        }
        List<Product> products;
        if (hasCategory && hasBrand) {
            products = productRepository.findDistinctByCategories_FullPathStartingWithAndBrand_Slug(categoryPath, brandSlug);
        } else if (hasCategory) {
            products = productRepository.findDistinctByCategories_FullPathStartingWith(categoryPath);
        } else if (hasBrand) {
            products = productRepository.findByBrand_Slug(brandSlug);
        } else {
            products = productRepository.findAll();
        }
        products.forEach(this::hydrateProduct);
        return products;
    }

    public Page<Product> getProducts(String categorySlug, String brandSlug, boolean includeInactive, Pageable pageable) {
        boolean hasCategory = categorySlug != null && !categorySlug.isBlank();
        boolean hasBrand = brandSlug != null && !brandSlug.isBlank();
        String categoryPath = null;
        if (hasCategory) {
            categoryPath = resolveCategory(categorySlug).map(Category::getFullPath).orElse(null);
            if (categoryPath == null) {
                return Page.empty(pageable);
            }
        }

        Page<Product> products;
        if (hasCategory && hasBrand) {
            products = includeInactive
                    ? productRepository.findDistinctByCategories_FullPathStartingWithAndBrand_Slug(categoryPath, brandSlug, pageable)
                    : productRepository.findDistinctByCategories_FullPathStartingWithAndBrand_SlugAndIsActiveTrue(categoryPath, brandSlug, pageable);
        } else if (hasCategory) {
            products = includeInactive
                    ? productRepository.findDistinctByCategories_FullPathStartingWith(categoryPath, pageable)
                    : productRepository.findDistinctByCategories_FullPathStartingWithAndIsActiveTrue(categoryPath, pageable);
        } else if (hasBrand) {
            products = includeInactive
                    ? productRepository.findByBrand_Slug(brandSlug, pageable)
                    : productRepository.findByBrand_SlugAndIsActiveTrue(brandSlug, pageable);
        } else {
            products = includeInactive
                    ? productRepository.findAll(pageable)
                    : productRepository.findByIsActiveTrue(pageable);
        }
        products.forEach(this::hydrateProduct);
        return products;
    }

    @Transactional
    public Optional<Product> getProduct(UUID id) {
        Optional<Product> product = productRepository.findById(id);
        product.ifPresent(this::hydrateProduct);
        return product;
    }

    @Transactional
    public Optional<Product> getProductBySlug(String slug) {
        Optional<Product> product = findProductBySlug(slug);
        product.ifPresent(this::hydrateProduct);
        return product;
    }

    public boolean hasActiveProductSlug(String slug) {
        return findProductBySlug(slug).map(Product::isIsActive).orElse(false);
    }

    private Optional<Product> findProductBySlug(String slug) {
        Optional<Product> product = productRepository.findBySlug(slug);
        if (product.isEmpty() && slug != null && !slug.isBlank()) {
            product = productRepository.findByNormalizedSlug(slug).stream().findFirst();
        }
        return product;
    }

    @Transactional
    public Optional<Product> getProductBySlugIgnoreCase(String slug) {
        return getProductBySlug(slug);
    }

    public List<Product> getProductsBySlugs(List<String> slugs) {
        if (slugs == null || slugs.isEmpty()) {
            return List.of();
        }
        List<Product> products = productRepository.findBySlugIn(slugs);
        products.forEach(this::hydrateProduct);
        return products;
    }

    public List<Product> getAllProducts() {
        List<Product> products = productRepository.findAll();
        products.forEach(this::hydrateProduct);
        return products;
    }

    @Transactional
    public Product updateProduct(UUID id, Product updates, boolean categoriesProvided, Boolean isActiveOverride) {
        return productRepository.findById(id).map(p -> {
            p.setName(updates.getName());
            p.setDescription(updates.getDescription());
            String requestedSlug = updates.getSlug();
            if (!Objects.equals(requestedSlug, p.getSlug())) {
                String normalizedSlug = ProductSlugNormalizer.normalize(requestedSlug);
                ensureProductSlugAvailable(normalizedSlug, id);
                p.setSlug(normalizedSlug);
            }
            if (updates.getSpecifications() != null) {
                p.setSpecifications(updates.getSpecifications());
            }
            if (categoriesProvided) {
                Set<Category> nextCategories = updates.getCategories() != null
                        ? new HashSet<>(updates.getCategories())
                        : new HashSet<>();
                p.setCategories(nextCategories);
            }
            if (updates.getBrand() != null) {
                p.setBrand(updates.getBrand());
            }
            if (isActiveOverride != null) {
                p.setIsActive(isActiveOverride);
            }
            Product saved = productRepository.save(p);
            hydrateProduct(saved);
            return saved;
        }).orElseThrow(() -> new IllegalArgumentException("Product not found: " + id));
    }

    private void ensureProductSlugAvailable(String slug, UUID currentProductId) {
        boolean duplicate = productRepository.findByNormalizedSlug(slug).stream()
                .anyMatch(existing -> currentProductId == null || !existing.getId().equals(currentProductId));
        if (duplicate) {
            throw new IllegalArgumentException("Product slug already exists: " + slug);
        }
    }

    @Transactional
    public void deleteProduct(UUID id) {
        if (!productRepository.existsById(id)) {
            throw new IllegalArgumentException("Product not found: " + id);
        }
        try {
            productRepository.deleteById(id);
            productRepository.flush();
        } catch (DataIntegrityViolationException error) {
            throw translateForeignKeyConflict(error,
                    "Товар связан с историей операций. Снимите его с продажи, чтобы сохранить историю.");
        }
    }

    private RuntimeException translateForeignKeyConflict(DataIntegrityViolationException error, String message) {
        return error.getMostSpecificCause() instanceof SQLException sqlException
                && FOREIGN_KEY_SQL_STATE.equals(sqlException.getSQLState())
                ? new IllegalStateException(message, error)
                : error;
    }

    private void hydrateProduct(Product product) {
        if (product == null) {
            return;
        }
        if (product.getCategories() != null) {
            product.getCategories().forEach(cat -> {
                if (cat != null) {
                    cat.getSlug();
                }
            });
        }
        if (product.getBrand() != null) {
            product.getBrand().getSlug();
        }
        if (product.getVariants() != null) {
            product.getVariants().size();
        }
    }



    //
    //                          CATEGORY METHODS
    //

    public List<Category> listAllInCategory() {
        return sortCategoriesForCatalogue(categoryRepository.findAll());
    }

    private List<Category> sortCategoriesForCatalogue(Collection<Category> categories) {
        if (categories == null || categories.isEmpty()) {
            return List.of();
        }
        return categories.stream()
                .filter(category -> category != null)
                .sorted(this::compareCategoriesForCatalogue)
                .toList();
    }

    private int compareCategoriesForCatalogue(Category left, Category right) {
        if (left == right) {
            return 0;
        }
        if (left == null) {
            return 1;
        }
        if (right == null) {
            return -1;
        }

        List<Category> leftPath = categorySortPath(left);
        List<Category> rightPath = categorySortPath(right);
        int sharedLength = Math.min(leftPath.size(), rightPath.size());

        for (int index = 0; index < sharedLength; index++) {
            int compared = compareCategoryNode(leftPath.get(index), rightPath.get(index));
            if (compared != 0) {
                return compared;
            }
        }

        return Integer.compare(leftPath.size(), rightPath.size());
    }

    private List<Category> categorySortPath(Category category) {
        List<Category> path = new ArrayList<>();
        Set<UUID> visited = new HashSet<>();
        Category current = category;
        int guard = 0;

        while (current != null && guard < 50) {
            UUID id = current.getId();
            if (id != null && !visited.add(id)) {
                break;
            }
            path.add(current);
            current = current.getParent();
            guard++;
        }

        Collections.reverse(path);
        return path;
    }

    private int compareCategoryNode(Category left, Category right) {
        int positionCompare = Integer.compare(Math.max(0, left.getPosition()), Math.max(0, right.getPosition()));
        if (positionCompare != 0) {
            return positionCompare;
        }

        int nameCompare = compareNullableStrings(left.getName(), right.getName());
        if (nameCompare != 0) {
            return nameCompare;
        }

        int slugCompare = compareNullableStrings(left.getSlug(), right.getSlug());
        if (slugCompare != 0) {
            return slugCompare;
        }

        return compareNullableStrings(
                left.getId() != null ? left.getId().toString() : null,
                right.getId() != null ? right.getId().toString() : null
        );
    }

    private int compareNullableStrings(String left, String right) {
        return Comparator.nullsLast(String.CASE_INSENSITIVE_ORDER).compare(left, right);
    }

    public Optional<Category> getBySlug(String slug) {
        Optional<Category> category = categoryRepository.findBySlug(slug);
        if (category.isEmpty() && slug != null && !slug.isBlank()) {
            category = categoryRepository.findByNormalizedSlug(slug).stream().findFirst();
        }
        return category;
    }

    public Optional<Category> getByCategoryId(UUID id) {
        return categoryRepository.findById(id);
    }

    public List<Category> getBySlugs(List<String> slugs) {
        if (slugs == null || slugs.isEmpty()) {
            return List.of();
        }
        return categoryRepository.findBySlugIn(slugs);
    }

    public Category create(Category category) {
        // compute fullPath: if parent exists, prepend parent's fullPath
        if (category.getParent() != null) {
            String parentPath = category.getParent().getFullPath();
            category.setFullPath(parentPath + "/" + category.getSlug());
        } else {
            category.setFullPath(category.getSlug());
        }
        return categoryRepository.save(category);
    }

    public Category update(UUID id, Category updates) {
        return categoryRepository.findById(id).map(cat -> {
            cat.setName(updates.getName());
            cat.setDescription(updates.getDescription());
            if (updates.getImageUrl() != null) {
                cat.setImageUrl(updates.getImageUrl());
            }
            cat.setSlug(updates.getSlug());
            cat.setParent(updates.getParent());
            cat.setPosition(updates.getPosition());
            cat.setIsActive(updates.isIsActive());
            // recompute fullPath if slug or parent changed
            if (cat.getParent() != null) {
                cat.setFullPath(cat.getParent().getFullPath() + "/" + cat.getSlug());
            } else {
                cat.setFullPath(cat.getSlug());
            }
            Category saved = categoryRepository.save(cat);
            updateChildrenFullPaths(saved);
            return saved;
        }).orElseThrow(() -> new IllegalArgumentException("Category not found: " + id));
    }

    public Category updateCategoryImage(UUID id, String imageUrl) {
        return categoryRepository.findById(id).map(cat -> {
            cat.setImageUrl(imageUrl);
            return categoryRepository.save(cat);
        }).orElseThrow(() -> new IllegalArgumentException("Category not found: " + id));
    }

    @Transactional
    public void deleteCategory(UUID id) {
        if (!categoryRepository.existsById(id)) {
            throw new IllegalArgumentException("Category not found: " + id);
        }
        categoryRepository.deleteById(id);
    }

    private void updateChildrenFullPaths(Category parent) {
        if (parent == null) {
            return;
        }
        List<Category> children = categoryRepository.findByParent_Id(parent.getId());
        for (Category child : children) {
            if (child == null) {
                continue;
            }
            child.setFullPath(parent.getFullPath() + "/" + child.getSlug());
            Category saved = categoryRepository.save(child);
            updateChildrenFullPaths(saved);
        }
    }

    private Optional<Category> resolveCategory(String reference) {
        if (reference == null || reference.isBlank()) {
            return Optional.empty();
        }
        Optional<Category> bySlug = getBySlug(reference);
        if (bySlug.isPresent()) {
            return bySlug;
        }
        try {
            return categoryRepository.findById(UUID.fromString(reference));
        } catch (IllegalArgumentException ignored) {
            return Optional.empty();
        }
    }

    //
    //                              BRAND METHODS
    //

    public List<Brand> listAllInBrand() {
        return brandRepository.findAll();
    }

    public Optional<Brand> getByBrandSlug(String slug) {
        return brandRepository.findBySlug(slug);
    }

    public Optional<Brand> getById(UUID id) {
        return brandRepository.findById(id);
    }

    public Brand create(Brand brand) {
        return brandRepository.save(brand);
    }

    public Brand update(UUID id, Brand updates) {
        return brandRepository.findById(id).map(b -> {
            b.setName(updates.getName());
            b.setDescription(updates.getDescription());
            b.setSlug(updates.getSlug());
            return brandRepository.save(b);
        }).orElseThrow(() -> new IllegalArgumentException("Brand not found: " + id));
    }

    @Transactional
    public void deleteBrand(UUID id) {
        if (!brandRepository.existsById(id)) {
            throw new IllegalArgumentException("Brand not found: " + id);
        }
        brandRepository.deleteById(id);
    }
}
