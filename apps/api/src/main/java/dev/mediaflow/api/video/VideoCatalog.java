package dev.mediaflow.api.video;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.interaction.InteractionTotals;
import dev.mediaflow.api.media.MediaJobs;
import dev.mediaflow.api.media.MediaJobStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;

@Service
public class VideoCatalog {
    private final JdbcClient db;
    private final RequestKeys keys;
    private final MediaJobs mediaJobs;

    public VideoCatalog(JdbcClient db, RequestKeys keys, MediaJobs mediaJobs) {
        this.db = db;
        this.keys = keys;
        this.mediaJobs = mediaJobs;
    }

    @Transactional
    public Video register(String owner, String key, String title, List<String> rawTags) {
        AccountProfiles.requireActiveOwner(db, owner);
        String normalizedTitle = title(title);
        var explicitTags = VideoTags.requested(rawTags);
        String fingerprint = explicitTags.isEmpty() ? normalizedTitle
                : normalizedTitle + "\n" + String.join(",", explicitTags) + "\n";
        var request = keys.reserve(owner, "register_video", key, fingerprint);
        if (request.created()) {
            db.sql("""
                    INSERT INTO videos (id, owner_id, title, status, created_at)
                    VALUES (?, ?, ?, 'PENDING_UPLOAD', CURRENT_TIMESTAMP(6))
                    """)
                    .params(request.id(), owner, normalizedTitle)
                    .update();
            insertTags(request.id(), normalizedTitle, explicitTags);
        }
        return find(owner, request.id());
    }

    public Video find(String owner, String videoId) {
        return lookup(owner, videoId, false, false);
    }

    public Video findMovie(String owner, String videoId) {
        return lookup(owner, videoId, false, true);
    }

    @Transactional(readOnly = true)
    public StudioOverview overview(String owner) {
        var counts = db.sql("""
                SELECT COUNT(*), SUM(v.published_at IS NOT NULL), SUM(v.status = 'PENDING_UPLOAD'),
                       SUM(j.status IN ('QUEUED','PROCESSING')), SUM(j.status = 'FAILED'),
                       SUM(%s), SUM(%s), SUM(v.comment_count)
                FROM videos v LEFT JOIN media_jobs j ON j.video_id = v.id
                WHERE v.owner_id = ?
                """.formatted(InteractionTotals.LIKES, InteractionTotals.BOOKMARKS))
                .param(owner)
                .query((row, index) -> new StudioTotals(row.getLong(1), row.getLong(2), row.getLong(3),
                        row.getLong(4), row.getLong(5), row.getLong(6), row.getLong(7), row.getLong(8))).single();
        return new StudioOverview(counts, list(owner, 6, null).items());
    }

    public EditorVideo editor(String owner, String videoId) {
        return db.sql("""
                SELECT v.id, v.title, v.description, v.status, v.published_at, v.metadata_revision,
                       (SELECT GROUP_CONCAT(t.tag ORDER BY t.tag SEPARATOR ',')
                        FROM video_tags t WHERE t.video_id = v.id AND t.explicit_tag), v.media_kind
                FROM videos v WHERE v.id = ? AND v.owner_id = ?
                """).params(videoId, owner).query((row, index) -> {
                    Timestamp publishedAt = row.getTimestamp(5);
                    return new EditorVideo(row.getString(1), row.getString(2), row.getString(3), row.getString(4),
                            publishedAt == null ? null : publishedAt.toInstant(), row.getLong(6), VideoTags.read(row.getString(7)), row.getString(8));
                }).optional().orElseThrow(ApiFailure::missing);
    }

    @Transactional
    public EditorVideo edit(String owner, String videoId, Long revision, String rawTitle, String rawDescription, List<String> rawTags) {
        if (revision == null || revision < 0 || rawDescription == null || rawTags == null) {
            throw ApiFailure.invalid("Provide a revision, title, description and tags.");
        }
        String title = title(rawTitle);
        String description = description(rawDescription);
        List<String> tags = VideoTags.requested(rawTags);
        db.sql("SELECT id FROM videos WHERE id = ? AND owner_id = ? FOR UPDATE")
                .params(videoId, owner).query(String.class).optional().orElseThrow(ApiFailure::missing);
        var current = editor(owner, videoId);
        if (current.title().equals(title) && current.description().equals(description) && current.tags().equals(tags)) {
            return current;
        }
        if (current.revision() != revision) {
            throw ApiFailure.conflict("metadata_changed", "The video has changed since this editor was opened.");
        }
        db.sql("UPDATE videos SET title = ?, description = ?, metadata_revision = metadata_revision + 1 WHERE id = ?")
                .params(title, description, videoId).update();
        db.sql("DELETE FROM video_tags WHERE video_id = ?").param(videoId).update();
        insertTags(videoId, title, tags);
        return editor(owner, videoId);
    }

    void insertTags(String videoId, String title, List<String> explicitTags) {
        for (String tag : VideoTags.forTitle(title, explicitTags)) {
            db.sql("INSERT INTO video_tags (video_id, tag, explicit_tag) VALUES (?, ?, ?)")
                    .params(videoId, tag, explicitTags.contains(tag)).update();
        }
    }

    static String title(String raw) {
        String title = raw == null ? "" : raw.strip();
        if (title.isEmpty() || title.codePointCount(0, title.length()) > 140) {
            throw ApiFailure.invalid("Title must contain 1 to 140 characters.");
        }
        return title;
    }

    static String description(String raw) {
        String description = raw == null ? "" : raw.strip();
        if (description.codePointCount(0, description.length()) > 1000) {
            throw ApiFailure.invalid("Description must contain at most 1000 characters.");
        }
        return description;
    }

    public VideoPage list(String owner, int limit, String cursor) {
        VideoCursor boundary = VideoCursor.decode(cursor);
        String query = "SELECT v.id, v.title, v.status, v.created_at, v.published_at, " + MediaJobStatus.COLUMNS
                + ", v.media_kind, v.removed_at FROM videos v LEFT JOIN media_jobs j ON j.video_id = v.id WHERE v.owner_id = ?";
        String order = " ORDER BY v.created_at DESC, v.id DESC LIMIT ?";
        JdbcClient.StatementSpec statement;
        if (boundary == null) {
            statement = db.sql(query + order).params(owner, limit + 1);
        } else if (boundary.time() == null) {
            statement = db.sql(query + " AND v.created_at IS NULL AND v.id < ?" + order)
                    .params(owner, boundary.videoId(), limit + 1);
        } else {
            Timestamp time = Timestamp.from(boundary.time());
            statement = db.sql(query + " AND (v.created_at < ? OR (v.created_at = ? AND v.id < ?) OR v.created_at IS NULL)"
                            + order)
                    .params(owner, time, time, boundary.videoId(), limit + 1);
        }

        List<ListVideo> items = statement.query((row, index) -> {
            Timestamp createdAt = row.getTimestamp(4);
            Timestamp publishedAt = row.getTimestamp(5);
            Timestamp removedAt = row.getTimestamp("removed_at");
            return new ListVideo(row.getString(1), row.getString(2), row.getString(3),
                    createdAt == null ? null : createdAt.toInstant(),
                    publishedAt == null ? null : publishedAt.toInstant(), MediaJobStatus.read(row, 6), row.getString("media_kind"),
                    removedAt == null ? null : removedAt.toInstant());
        }).list();
        if (items.size() <= limit) {
            return new VideoPage(items, null);
        }
        ListVideo last = items.get(limit - 1);
        return new VideoPage(items.subList(0, limit), new VideoCursor(last.createdAt(), last.videoId()).encode());
    }

    public Video lock(String owner, String videoId) {
        return lookup(owner, videoId, true, false);
    }

    public Video lockMovie(String owner, String videoId) {
        return lookup(owner, videoId, true, true);
    }

    public void attachSource(String owner, String videoId, String objectKey, String versionId) {
        int updated = db.sql("""
                UPDATE videos SET source_key = ?, source_version = ?, status = 'UPLOADED'
                WHERE id = ? AND owner_id = ? AND status = 'PENDING_UPLOAD' AND media_kind = 'VIDEO'
                """)
                .params(objectKey, versionId, videoId, owner)
                .update();
        if (updated != 1) {
            throw alreadyUploaded();
        }
        mediaJobs.sourceAttached(videoId, objectKey, versionId);
    }

    public static ApiFailure alreadyUploaded() {
        return ApiFailure.conflict("already_uploaded", "This video already has a confirmed source.");
    }

    private Video lookup(String owner, String videoId, boolean lock, boolean movieOnly) {
        String sql = "SELECT v.id, v.title, v.status, " + VideoTags.SQL + ", v.media_kind FROM videos v WHERE v.id = ? AND v.owner_id = ?"
                + " AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=v.owner_id AND NOT a.inactive)"
                + (movieOnly ? " AND v.media_kind = 'VIDEO'" : "");
        return db.sql(lock ? sql + " FOR UPDATE" : sql)
                .params(videoId, owner)
                .query((row, index) -> new Video(row.getString(1), row.getString(2), row.getString(3), VideoTags.read(row.getString(4)), row.getString(5)))
                .optional()
                .orElseThrow(ApiFailure::missing);
    }

    public record Video(String videoId, String title, String status, List<String> tags, String mediaKind) {
        public boolean pendingUpload() {
            return status.equals("PENDING_UPLOAD");
        }
    }

    public record ListVideo(String videoId, String title, String status, Instant createdAt, Instant publishedAt,
                            MediaJobStatus processing, String mediaKind, Instant removedAt) {}
    public record VideoPage(List<ListVideo> items, String nextCursor) {}
    record EditorVideo(String videoId, String title, String description, String status, Instant publishedAt,
                       long revision, List<String> tags, String mediaKind) {}
    record StudioTotals(long works, long published, long waitingForUpload, long processing, long processingFailed,
                        long likes, long bookmarks, long comments) {}
    record StudioOverview(StudioTotals totals, List<ListVideo> recent) {}
}
