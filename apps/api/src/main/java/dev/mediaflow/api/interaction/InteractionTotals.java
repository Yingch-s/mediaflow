package dev.mediaflow.api.interaction;

public final class InteractionTotals {
    private InteractionTotals() {}

    // Queries use v for the video row. Folding updates both sides in a single transaction.
    public static final String LIKES = expression("like_count", "like_delta");
    public static final String BOOKMARKS = expression("bookmark_count", "bookmark_delta");

    private static String expression(String count, String delta) {
        return "(CAST(v." + count + " AS SIGNED) + COALESCE((SELECT SUM(o." + delta
                + ") FROM interaction_outbox o WHERE o.video_id = v.id), 0))";
    }
}
