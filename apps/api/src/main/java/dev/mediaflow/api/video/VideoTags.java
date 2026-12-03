package dev.mediaflow.api.video;

import dev.mediaflow.api.http.ApiFailure;

import java.text.Normalizer;
import java.util.List;
import java.util.Locale;
import java.util.TreeSet;
import java.util.regex.Pattern;

public final class VideoTags {
    private static final String SYMBOLS = "[\\p{L}\\p{M}\\p{N}_]";
    private static final Pattern NAME = Pattern.compile(SYMBOLS + "{1,32}");
    private static final Pattern IN_TITLE = Pattern.compile("[#＃](" + SYMBOLS + "{1,32})(?!" + SYMBOLS + ")");
    private static final int MAX_TAGS = 5;

    static final String SQL = """
            (SELECT GROUP_CONCAT(t.tag ORDER BY t.tag SEPARATOR ',') FROM video_tags t WHERE t.video_id = v.id)
            """.strip();

    private VideoTags() {}

    static String normalize(String raw) {
        if (raw == null) throw invalid();
        var value = raw.strip().replaceFirst("^[#＃]", "");
        var normalized = Normalizer.normalize(value.toLowerCase(Locale.ROOT), Normalizer.Form.NFC);
        if (!NAME.matcher(normalized).matches()) throw invalid();
        return normalized;
    }

    static List<String> requested(List<String> raw) {
        if (raw == null) return List.of();
        if (raw.size() > MAX_TAGS) throw ApiFailure.invalid("Choose at most five tags.");
        return raw.stream().map(VideoTags::normalize).distinct().sorted().toList();
    }

    static List<String> forTitle(String title, List<String> explicit) {
        var tags = new TreeSet<>(explicit);
        var matcher = IN_TITLE.matcher(title);
        while (tags.size() < MAX_TAGS && matcher.find()) {
            var tag = Normalizer.normalize(matcher.group(1).toLowerCase(Locale.ROOT), Normalizer.Form.NFC);
            if (NAME.matcher(tag).matches()) tags.add(tag);
        }
        return List.copyOf(tags);
    }

    public static List<String> legacyTitleTags(String title) {
        return forTitle(title, List.of());
    }

    static List<String> read(String joined) {
        return joined == null ? List.of() : List.of(joined.split(","));
    }

    private static ApiFailure invalid() {
        return ApiFailure.invalid("Use 1 to 32 letters, numbers or underscores for a tag.");
    }
}
