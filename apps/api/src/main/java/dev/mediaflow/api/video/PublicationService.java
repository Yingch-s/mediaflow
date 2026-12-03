package dev.mediaflow.api.video;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.interaction.InteractionTotals;
import dev.mediaflow.api.upload.ObjectStorage;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;

@Service
class PublicationService {
    private static final String PUBLIC_COLUMNS =
            "v.id, v.title, v.published_at, " + InteractionTotals.LIKES + ", " + InteractionTotals.BOOKMARKS
                    + ", v.comment_count, a.id, a.username, "
                    + "(v.media_kind = 'PHOTO' OR j.status = 'READY') AND NOT a.private_account, " + VideoTags.SQL
                    + ", COALESCE(a.display_name, a.username), a.avatar_revision, v.description, v.media_kind";
    private static final String VIDEO_TABLES = " FROM videos v JOIN accounts a ON a.id = v.owner_id"
            + " LEFT JOIN media_jobs j ON j.video_id = v.id";
    private static final String PUBLIC_VIDEOS = VIDEO_TABLES + " WHERE v.published_at IS NOT NULL AND NOT a.inactive";
    private static final String TRENDING_WINDOW = " AND v.published_at >= CURRENT_TIMESTAMP(6) - INTERVAL 7 DAY";
    private static final String TRENDING_ORDER = " ORDER BY (%s + 2 * %s + 2 * v.comment_count) DESC,"
            .formatted(InteractionTotals.LIKES, InteractionTotals.BOOKMARKS) + " v.published_at DESC, v.id DESC LIMIT ?";
    private final JdbcClient db;
    private final VideoCatalog videos;
    private final ObjectStorage storage;
    private final VideoDetailCache details;
    private final Duration playbackLifetime;

    PublicationService(JdbcClient db, VideoCatalog videos, ObjectStorage storage, VideoDetailCache details,
                       @Value("${mediaflow.playback.ttl-seconds}") long ttlSeconds) {
        if (ttlSeconds < 3 || ttlSeconds > 120) {
            throw new IllegalArgumentException("Playback lifetime must be between 3 and 120 seconds.");
        }
        this.db = db;
        this.videos = videos;
        this.storage = storage;
        this.details = details;
        this.playbackLifetime = Duration.ofSeconds(ttlSeconds);
    }

    @Transactional
    public Publication setPublished(String owner, String videoId, boolean publish) {
        var video = videos.lock(owner, videoId);
        if (publish && video.pendingUpload()) {
            throw ApiFailure.conflict("upload_required", "Confirm the upload before publishing.");
        }
        if (publish && db.sql("SELECT removed_at IS NOT NULL FROM videos WHERE id = ?").param(videoId).query(Boolean.class).single()) {
            throw ApiFailure.conflict("work_removed", "An administrator must restore this work before you can publish it.");
        }
        String assignment = publish ? "COALESCE(published_at, CURRENT_TIMESTAMP(6))" : "NULL";
        db.sql("UPDATE videos SET published_at = " + assignment + " WHERE id = ? AND owner_id = ?")
                .params(videoId, owner)
                .update();
        return db.sql("SELECT id, published_at FROM videos WHERE id = ? AND owner_id = ?")
                .params(videoId, owner)
                .query((row, index) -> {
                    Timestamp publishedAt = row.getTimestamp(2);
                    return new Publication(row.getString(1), publishedAt == null ? null : publishedAt.toInstant());
                }).single();
    }

    FeedPage feed(int limit, String cursor) {
        return latest(limit, cursor, "");
    }

    @Transactional(readOnly = true)
    public FeedPage feedStartingAt(int limit, String videoId, String viewer) {
        var selected = db.sql("SELECT v.id, v.published_at FROM videos v WHERE v.id = ? AND v.published_at IS NOT NULL" + VideoVisibility.VIEWER)
                .params(videoId, viewer, viewer).query((row, index) -> new VideoCursor(row.getTimestamp(2).toInstant(), row.getString(1)))
                .optional().orElseThrow(ApiFailure::missing);
        return readFeed(limit, selected, true, " AND (NOT a.private_account OR (v.id = ?" + VideoVisibility.VIEWER + "))",
                Arrays.asList(videoId, viewer, viewer));
    }

    FeedPage latest(int limit, String cursor, String where, Object... parameters) {
        return readFeed(limit, VideoCursor.decode(cursor), false, " AND NOT a.private_account" + where, Arrays.asList(parameters));
    }

    FeedPage visibleLatest(int limit, String cursor, String viewer, String where, Object... parameters) {
        var args = new ArrayList<Object>(Arrays.asList(viewer, viewer));
        args.addAll(Arrays.asList(parameters));
        return readFeed(limit, VideoCursor.decode(cursor), false, VideoVisibility.VIEWER + where, args);
    }

    private FeedPage readFeed(int limit, VideoCursor boundary, boolean inclusive, String where, List<Object> parameters) {
        String query = "SELECT " + PUBLIC_COLUMNS + PUBLIC_VIDEOS + where;
        String order = " ORDER BY v.published_at DESC, v.id DESC LIMIT ?";
        var args = new ArrayList<>(parameters);
        if (boundary != null) {
            if (boundary.time() == null) throw ApiFailure.invalid("The feed cursor is invalid.");
            Timestamp time = Timestamp.from(boundary.time());
            String comparison = inclusive ? " <= ?" : " < ?";
            query += " AND (v.published_at < ? OR (v.published_at = ? AND v.id" + comparison + "))";
            args.addAll(List.of(time, time, boundary.videoId()));
        }
        args.add(limit + 1);
        List<FeedVideo> items = db.sql(query + order).params(args).query(this::mapVideo).list();
        if (items.size() <= limit) return new FeedPage(items, null);
        FeedVideo last = items.get(limit - 1);
        return new FeedPage(items.subList(0, limit), new VideoCursor(last.publishedAt(), last.videoId()).encode());
    }

    List<FeedVideo> trending(int limit) {
        return db.sql("SELECT " + PUBLIC_COLUMNS + PUBLIC_VIDEOS + " AND NOT a.private_account" + TRENDING_WINDOW + TRENDING_ORDER)
                .param(limit).query(this::mapVideo).list();
    }

    List<RankedVideo> trendingOrder(int limit) {
        return db.sql("SELECT v.id, v.published_at FROM videos v WHERE v.published_at IS NOT NULL"
                        + VideoVisibility.PUBLIC + TRENDING_WINDOW + TRENDING_ORDER).param(limit)
                .query((row, index) -> new RankedVideo(row.getString(1), row.getTimestamp(2).toInstant())).list();
    }

    List<FeedVideo> rankedItems(List<RankedVideo> candidates) {
        if (candidates.isEmpty()) return List.of();
        var ids = candidates.stream().map(RankedVideo::id).toList();
        var available = db.sql("SELECT " + PUBLIC_COLUMNS + PUBLIC_VIDEOS + " AND NOT a.private_account" + TRENDING_WINDOW + " AND v.id IN (:ids)")
                .param("ids", ids).query(this::mapVideo).list();
        var byId = new HashMap<String, FeedVideo>();
        for (FeedVideo video : available) byId.put(video.videoId(), video);
        var ordered = new ArrayList<FeedVideo>();
        for (RankedVideo candidate : candidates) {
            FeedVideo current = byId.get(candidate.id());
            if (current != null && current.publishedAt().equals(candidate.publishedAt())) ordered.add(current);
        }
        return ordered;
    }

    record RankedVideo(String id, Instant publishedAt) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public FeedVideo publicVideo(String videoId, String viewer) {
        if (!details.enabled()) {
            details.directRead();
            return db.sql("SELECT " + PUBLIC_COLUMNS + PUBLIC_VIDEOS + " AND v.id = ?" + VideoVisibility.VIEWER)
                    .params(videoId, viewer, viewer)
                    .query(this::mapVideo).optional().orElseThrow(ApiFailure::missing);
        }
        var live = db.sql("""
                SELECT v.id, v.published_at, v.owner_id, %s, %s, v.comment_count,
                       NOT a.private_account AND (v.media_kind = 'PHOTO'
                          OR EXISTS (SELECT 1 FROM media_jobs j WHERE j.video_id = v.id AND j.status = 'READY')),
                       a.username, COALESCE(a.display_name, a.username), a.avatar_revision, v.metadata_revision, v.media_kind
                FROM videos v JOIN accounts a ON a.id = v.owner_id WHERE v.id = ? AND v.published_at IS NOT NULL
                """.formatted(InteractionTotals.LIKES, InteractionTotals.BOOKMARKS) + VideoVisibility.VIEWER)
                .params(videoId, viewer, viewer).query((row, index) -> new Live(row.getString(1), row.getTimestamp(2).toInstant(),
                        row.getString(3), row.getLong(4), row.getLong(5), row.getLong(6), row.getBoolean(7), row.getString(8),
                        row.getString(9), AccountProfiles.avatarUrl(row.getString(3), row.getString(10)), row.getLong(11),
                        row.getString(12)))
                .optional().orElseThrow(ApiFailure::missing);

        var metadata = details.get(live.id(), live.publishedAt(), live.revision(), () -> db.sql("SELECT v.title, v.description, "
                        + VideoTags.SQL + " FROM videos v"
                        + " WHERE v.id = ? AND v.published_at = ?")
                .params(live.id(), Timestamp.from(live.publishedAt()))
                .query((row, index) -> new VideoDetailCache.Metadata(row.getString(1), row.getString(2), VideoTags.read(row.getString(3))))
                .optional().orElseThrow(ApiFailure::missing));
        return new FeedVideo(live.id(), metadata.title(), live.publishedAt(), live.likes(), live.bookmarks(),
                live.comments(), live.ownerId(), live.username(), publicCover(live.id(), live.hasCover(), live.mediaKind()),
                metadata.tags(), live.displayName(), live.avatarUrl(), metadata.description(), live.mediaKind());
    }

    BookmarkPage bookmarks(String accountId, int limit, String cursor) {
        VideoCursor boundary = VideoCursor.decode(cursor);
        String query = "SELECT " + PUBLIC_COLUMNS + ", b.created_at AS saved_at" + VIDEO_TABLES
                + " JOIN video_interactions b ON b.video_id = v.id"
                + " WHERE b.account_id = ? AND b.kind = 'BOOKMARK' AND v.published_at IS NOT NULL" + VideoVisibility.VIEWER;
        String order = " ORDER BY b.created_at DESC, b.video_id DESC LIMIT ?";
        JdbcClient.StatementSpec statement;
        if (boundary == null) {
            statement = db.sql(query + order).params(accountId, accountId, accountId, limit + 1);
        } else {
            if (boundary.time() == null) throw ApiFailure.invalid("The bookmark cursor is invalid.");
            Timestamp time = Timestamp.from(boundary.time());
            statement = db.sql(query + " AND (b.created_at < ? OR (b.created_at = ? AND b.video_id < ?))" + order)
                    .params(accountId, accountId, accountId, time, time, boundary.videoId(), limit + 1);
        }
        List<Bookmark> items = statement.query((row, index) -> new Bookmark(mapVideo(row, index),
                row.getTimestamp("saved_at").toInstant())).list();
        if (items.size() <= limit) return new BookmarkPage(items, null);
        Bookmark last = items.get(limit - 1);
        return new BookmarkPage(items.subList(0, limit), new VideoCursor(last.savedAt(), last.video().videoId()).encode());
    }

    private FeedVideo mapVideo(ResultSet row, int index) throws SQLException {
        String id = row.getString(1);
        return new FeedVideo(id, row.getString(2), row.getTimestamp(3).toInstant(),
                row.getLong(4), row.getLong(5), row.getLong(6), row.getString(7), row.getString(8),
                publicCover(id, row.getBoolean(9), row.getString(14)), VideoTags.read(row.getString(10)), row.getString(11),
                AccountProfiles.avatarUrl(row.getString(7), row.getString(12)), row.getString(13), row.getString(14));
    }

    private static String publicCover(String id, boolean ready, String kind) {
        if (!ready) return null;
        return "/api/v1/feed/" + id + ("PHOTO".equals(kind) ? "/photos/1" : "/hls/cover.jpg");
    }

    ObjectStorage.SignedPlayback playback(String videoId, String viewer) {
        var source = db.sql("SELECT source_key, source_version FROM videos v WHERE id = ? AND published_at IS NOT NULL"
                        + " AND v.media_kind = 'VIDEO'" + VideoVisibility.VIEWER)
                .params(videoId, viewer, viewer)
                .query((row, index) -> new Source(row.getString(1), row.getString(2)))
                .optional()
                .orElseThrow(ApiFailure::missing);
        return storage.signPlayback(source.key(), source.version(), playbackLifetime);
    }

    ObjectStorage.SignedPlayback preview(String videoId, String owner) {
        var source = db.sql("""
                SELECT source_key, source_version FROM videos
                WHERE id = ? AND owner_id = ? AND status = 'UPLOADED' AND media_kind = 'VIDEO'
                """).params(videoId, owner).query((row, index) -> new Source(row.getString(1), row.getString(2)))
                .optional().orElseThrow(ApiFailure::missing);
        return storage.signPlayback(source.key(), source.version(), playbackLifetime);
    }

    private record Source(String key, String version) {}
    private record Live(String id, Instant publishedAt, String ownerId, long likes, long bookmarks, long comments,
                        boolean hasCover, String username, String displayName, String avatarUrl, long revision, String mediaKind) {}
    record Publication(String videoId, Instant publishedAt) {}
    record FeedVideo(String videoId, String title, Instant publishedAt, long likeCount, long bookmarkCount,
                     long commentCount, String authorId, String authorUsername, String coverUrl, List<String> tags,
                     String authorDisplayName, String authorAvatarUrl, String description, String mediaKind) {}
    record FeedPage(List<FeedVideo> items, String nextCursor) {}
    record Bookmark(FeedVideo video, Instant savedAt) {}
    record BookmarkPage(List<Bookmark> items, String nextCursor) {}
}
