package com.example.api.catalog;

import com.example.catalog.domain.Product;
import com.example.catalog.domain.ProductVariant;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.regex.Pattern;

final class CatalogueShopAttributes {
    private CatalogueShopAttributes() {
    }

    enum BedSize {
        SINGLE_AND_HALF("single-and-half", "1,5-спальный", "полутор\\p{L}*|1[,.]5(?:\\s*[-–]?\\s*сп\\p{L}*)?|1\\s+5"),
        DOUBLE("double", "Двуспальный", "двуспал\\p{L}*|2\\s*[-–]?\\s*спал\\p{L}*|2\\s*сп"),
        EURO("euro", "Евро", "евро|euro"),
        FAMILY("family", "Семейный", "семья|семеин\\p{L}*|семейн\\p{L}*|дуэт|family");

        final String key;
        final String label;
        final Pattern words;

        BedSize(String key, String label, String words) {
            this.key = key;
            this.label = label;
            this.words = Pattern.compile("(?<![\\p{L}\\p{N}])(?:" + words + ")(?![\\p{L}\\p{N}])");
        }
    }

    enum Fabric {
        SATEEN("sateen", "Сатин", "(?:сатин|sateen)"),
        EGYPTIAN_COTTON("egyptian-cotton", "Египетский хлопок", "египетск\\p{L}*\\s+хлоп|egypt(?:ian)?\\s+cotton"),
        MUSLIN("muslin", "Муслин", "муслин|muslin"),
        PERCALE("percale", "Перкаль", "перкал|percale"),
        LINEN("linen", "Лён", "(?<![\\p{L}])(?:л[её]н(?![\\p{L}])|льнян|linen(?![\\p{L}]))"),
        BAMBOO("bamboo", "Бамбук", "бамбук|bamboo"),
        COTTON("cotton", "Хлопок", "хлоп|cotton");

        final String key;
        final String label;
        final Pattern words;

        Fabric(String key, String label, String words) {
            this.key = key;
            this.label = label;
            this.words = Pattern.compile(words);
        }
    }

    static BedSize bedSize(ProductVariant variant) {
        for (String value : new String[]{variant.getSizeCode(), variant.getSizeLabel(), variant.getName()}) {
            if (value != null) {
                BedSize match = bedSizeInText(value);
                if (match != null) return match;
            }
        }
        return null;
    }

    static BedSize bedSizeInText(String value) {
        String text = value.toLowerCase(Locale.ROOT).strip();
        return Arrays.stream(BedSize.values())
                .filter(size -> size.key.equals(text) || size.words.matcher(text).find())
                .findFirst().orElse(null);
    }

    static List<Fabric> fabrics(Product product) {
        String text = (Objects.toString(product.getName(), "") + " " + Objects.toString(product.getDescription(), ""))
                .replaceAll("<[^>]+>", " ").toLowerCase(Locale.ROOT);
        return Arrays.stream(Fabric.values()).filter(fabric -> fabric.words.matcher(text).find()).toList();
    }

    static Fabric fabricInQuery(String query) {
        return Arrays.stream(Fabric.values()).filter(fabric -> fabric.words.matcher(query).find())
                .findFirst().orElse(null);
    }
}
