package dev.mediaflow.api.video;

import com.fasterxml.jackson.annotation.JsonInclude;
import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.interaction.InteractionTotals;
import dev.mediaflow.api.social.Notifications;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.text.Normalizer;
import java.util.List;
import java.util.Locale;
import java.util.Set;

@Service
class DiscoveryService {
    private static final String AUTHOR_COLUMNS = """
            a.id, a.username,
            (SELECT COUNT(*) FROM account_follows f WHERE f.author_id = a.id),
            (SELECT COUNT(*) FROM account_follows f WHERE f.follower_id = a.id),
            (SELECT COUNT(*) FROM videos v WHERE v.owner_id = a.id AND v.published_at IS NOT NULL),
            EXISTS (SELECT 1 FROM account_follows f WHERE f.follower_id = ? AND f.author_id = a.id),
            (SELECT COALESCE(SUM(%s), 0) FROM videos v WHERE v.owner_id = a.id AND v.published_at IS NOT NULL),
            COALESCE(a.display_name, a.username), a.bio, a.private_account, a.avatar_revision,
            EXISTS (SELECT 1 FROM account_follow_requests r WHERE r.author_id = a.id AND r.follower_id = ?)
            """.formatted(InteractionTotals.LIKES).strip();
    private static final String TAG_FILTER = " AND EXISTS (SELECT 1 FROM video_tags t WHERE t.video_id = v.id AND t.tag = ?)";
    private final JdbcClient db;
    private final PublicationService video;
    private final Notifications notifications;

    DiscoveryService(JdbcClient db, PublicationService video, Notifications notifications) {
        this.db = db;
        this.video = video;
        this.notifications = notifications;
    }

    Inspiration inspiration(String viewer, List<PublicationService.FeedVideo> ranked) {
        Set<String> saved = ranked.isEmpty() ? Set.of() : Set.copyOf(db.sql("""
                SELECT video_id FROM video_interactions
                WHERE account_id=:viewer AND kind='BOOKMARK' AND video_id IN (:ids)
                """).param("viewer", viewer).param("ids", ranked.stream().map(PublicationService.FeedVideo::videoId).toList())
                .query(String.class).list());
        return new Inspiration(ranked.stream().map(video -> new InspirationWork(video, saved.contains(video.videoId()))).toList(),
                topics(20, "%"));
    }

    Author author(String username, String viewer) {
        return db.sql("SELECT " + AUTHOR_COLUMNS + " FROM accounts a JOIN account_handles h ON h.account_id = a.id WHERE h.handle = ? AND NOT a.inactive")
                .params(viewer, viewer, normalized(username)).query(this::mapAuthor).optional().orElseThrow(ApiFailure::missing);
    }

    PublicationService.FeedPage authorVideos(String username, String viewer, int limit, String cursor) {
        return video.visibleLatest(limit, cursor, viewer, " AND v.owner_id = ?", authorId(username));
    }

    AuthorPage connections(String username, String viewer, boolean followers, int limit, String cursor) {
        var owner = author(username, viewer);
        if (owner.privateAccount() && !owner.id().equals(viewer) && !owner.followedByViewer()) throw ApiFailure.missing();
        String id = owner.id();
        String linked = followers ? "f.follower_id" : "f.author_id";
        String target = followers ? "f.author_id" : "f.follower_id";
        String after = cursor == null ? "" : cursor;
        if (after.length() > 64) throw ApiFailure.invalid("Author cursor is invalid.");
        var rows = db.sql("SELECT " + AUTHOR_COLUMNS + " FROM account_follows f JOIN accounts a ON a.id = " + linked
                    + " WHERE " + target + " = ? AND NOT a.inactive AND a.username > ? ORDER BY a.username LIMIT ?")
                .params(viewer, viewer, id, after, limit + 1).query(this::mapAuthor).list();
        return rows.size() <= limit ? new AuthorPage(rows, null)
                : new AuthorPage(rows.subList(0, limit), rows.get(limit - 1).username());
    }

    List<Author> suggestions(String viewer, int limit) {
        return db.sql("SELECT " + AUTHOR_COLUMNS + """
                 FROM accounts a WHERE a.id <> ? AND NOT a.private_account AND NOT a.inactive
                 AND EXISTS (SELECT 1 FROM videos v WHERE v.owner_id = a.id AND v.published_at IS NOT NULL)
                 AND NOT EXISTS (SELECT 1 FROM account_follows f WHERE f.follower_id = ? AND f.author_id = a.id)
                 ORDER BY a.username LIMIT ?
                """).params(viewer, viewer, viewer, viewer, limit).query(this::mapAuthor).list();
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public FollowState setFollow(String viewer, String authorId, boolean follow) {
        if (viewer.equals(authorId)) throw ApiFailure.invalid("You cannot follow your own account.");
        AccountProfiles.requireActiveOwner(db, viewer);
        boolean privateAccount = db.sql("SELECT private_account FROM accounts WHERE id = ? AND NOT inactive FOR SHARE")
                .param(authorId).query(Boolean.class).optional().orElseThrow(ApiFailure::missing);
        if (!follow) {
            db.sql("DELETE FROM account_follows WHERE follower_id = ? AND author_id = ?").params(viewer, authorId).update();
            clearRequest(authorId, viewer);
            notifications.remove(authorId, viewer, "FOLLOW", authorId);
            return new FollowState(false, followerCount(authorId), null);
        }
        if (privateAccount) {
            boolean following = db.sql("SELECT 1 FROM account_follows WHERE follower_id = ? AND author_id = ?")
                    .params(viewer, authorId).query(Integer.class).optional().isPresent();
            if (!following) {
                db.sql("""
                        INSERT INTO account_follow_requests (author_id, follower_id) VALUES (?, ?)
                        ON DUPLICATE KEY UPDATE author_id = account_follow_requests.author_id
                        """).params(authorId, viewer).update();
                notifications.add(authorId, viewer, "FOLLOW_REQUEST", authorId, null, null);
                return new FollowState(false, followerCount(authorId), true);
            }
        } else {
            addFollow(authorId, viewer);
            clearRequest(authorId, viewer);
            notifications.add(authorId, viewer, "FOLLOW", authorId, null, null);
        }
        return new FollowState(true, followerCount(authorId), null);
    }

    FollowRequestPage followRequests(String author, String after) {
        if (after.length() > 36) throw ApiFailure.invalid("Follow request cursor is invalid.");
        var rows = db.sql("""
                SELECT a.id, a.username, COALESCE(a.display_name, a.username), a.avatar_revision
                FROM account_follow_requests f JOIN accounts a ON a.id = f.follower_id
                WHERE f.author_id = ? AND NOT a.inactive AND f.follower_id > ? ORDER BY f.follower_id LIMIT 21
                """).params(author, after).query((row, index) -> new FollowRequest(row.getString(1), row.getString(2),
                        row.getString(3), AccountProfiles.avatarUrl(row.getString(1), row.getString(4)))).list();
        return rows.size() <= 20 ? new FollowRequestPage(rows, null) : new FollowRequestPage(rows.subList(0, 20), rows.get(19).id());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void decideRequest(String author, String follower, boolean approved) {
        if (author.equals(follower)) throw ApiFailure.missing();
        var active = db.sql("SELECT id FROM accounts WHERE id IN (:ids) AND NOT inactive ORDER BY id FOR UPDATE")
                .param("ids", List.of(author, follower)).query(String.class).list();
        if (active.size() != 2) throw ApiFailure.missing();
        if (clearRequest(author, follower) > 0 && approved) {
            addFollow(author, follower);
            notifications.add(follower, author, "FOLLOW_APPROVED", author, null, null);
        }
    }

    private int clearRequest(String author, String follower) {
        notifications.remove(author, follower, "FOLLOW_REQUEST", author);
        return db.sql("DELETE FROM account_follow_requests WHERE author_id = ? AND follower_id = ?").params(author, follower).update();
    }

    private void addFollow(String author, String follower) {
        db.sql("""
                INSERT INTO account_follows (follower_id, author_id, followed_at) VALUES (?, ?, CURRENT_TIMESTAMP(6))
                ON DUPLICATE KEY UPDATE author_id = account_follows.author_id
                """).params(follower, author).update();
    }

    private long followerCount(String author) {
        return db.sql("SELECT COUNT(*) FROM account_follows WHERE author_id = ?").param(author).query(Long.class).single();
    }

    PublicationService.FeedPage following(String viewer, int limit, String cursor) {
        return video.visibleLatest(limit, cursor, viewer, """
                 AND EXISTS (SELECT 1 FROM account_follows f WHERE f.follower_id = ? AND f.author_id = v.owner_id)
                """, viewer);
    }

    PublicationService.FeedPage friendsFeed(String viewer, int limit, String cursor) {
        return video.visibleLatest(limit, cursor, viewer, """
                AND EXISTS (SELECT 1 FROM account_follows f WHERE f.follower_id = ? AND f.author_id = v.owner_id)
                AND EXISTS (SELECT 1 FROM account_follows f WHERE f.follower_id = v.owner_id AND f.author_id = ?)
                """, viewer, viewer);
    }

    List<FollowRequest> friends(String viewer, String cursor, int limit) {
        if (cursor.length() > 36) throw ApiFailure.invalid("Friend cursor is invalid.");
        return db.sql("""
                SELECT a.id, a.username, COALESCE(a.display_name, a.username), a.avatar_revision
                FROM account_follows f JOIN account_follows r ON r.follower_id = f.author_id AND r.author_id = f.follower_id
                  JOIN accounts a ON a.id = f.author_id
                WHERE f.follower_id = ? AND NOT a.inactive AND f.author_id > ? ORDER BY f.author_id LIMIT ?
                """).params(viewer, cursor, limit).query((row, index) -> new FollowRequest(row.getString(1), row.getString(2),
                        row.getString(3), AccountProfiles.avatarUrl(row.getString(1), row.getString(4)))).list();
    }

    @Transactional(readOnly = true)
    public TopicPage topic(String tag, int limit, String cursor) {
        String canonical = VideoTags.normalize(tag);
        var page = video.latest(limit, cursor, TAG_FILTER, canonical);
        return new TopicPage(canonical, topicCount(canonical), page.items(), page.nextCursor());
    }

    List<Topic> topics(int limit, String pattern) {
        return db.sql("""
                SELECT t.tag, COUNT(*) FROM video_tags t JOIN videos v ON v.id = t.video_id
                JOIN accounts a ON a.id = v.owner_id
                WHERE v.published_at IS NOT NULL AND NOT a.private_account AND NOT a.inactive
                  AND t.tag COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'
                GROUP BY t.tag ORDER BY COUNT(*) DESC, t.tag LIMIT ?
                """).params(pattern, limit).query((row, index) -> new Topic(row.getString(1), row.getLong(2))).list();
    }

    private long topicCount(String tag) {
        return db.sql("""
                SELECT COUNT(*) FROM video_tags t JOIN videos v ON v.id = t.video_id
                JOIN accounts a ON a.id = v.owner_id
                WHERE t.tag = ? AND v.published_at IS NOT NULL AND NOT a.private_account AND NOT a.inactive
                """).param(tag).query(Long.class).single();
    }

    @Transactional(readOnly = true)
    public SearchResults search(String query, String viewer, int limit, String cursor) {
        String normalized = Normalizer.normalize(query.strip().replaceFirst("^[#＃@]", "").strip(), Normalizer.Form.NFC);
        if (normalized.codePointCount(0, normalized.length()) > 200) throw ApiFailure.invalid("Search terms must fit in 200 characters.");
        if (normalized.isEmpty()) return new SearchResults(List.of(), List.of(), List.of(), null);
        String pattern = "%" + normalized.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
        var authors = db.sql("SELECT " + AUTHOR_COLUMNS + """
                 FROM accounts a WHERE NOT a.inactive AND
                      (CONVERT(a.username USING utf8mb4) COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'
                       OR a.display_name COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!')
                 ORDER BY a.username LIMIT ?
                """).params(viewer, viewer, pattern, pattern, limit).query(this::mapAuthor).list();
        var hits = video.latest(limit, cursor, """
                 AND (v.title COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!' OR EXISTS (
                    SELECT 1 FROM video_tags t WHERE t.video_id = v.id
                    AND t.tag COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'
                 ))
                """, pattern, pattern);
        return new SearchResults(authors, topics(limit, pattern), hits.items(), hits.nextCursor());
    }

    private String authorId(String username) {
        return db.sql("SELECT a.id FROM account_handles h JOIN accounts a ON a.id = h.account_id WHERE h.handle = ? AND NOT a.inactive")
                .param(normalized(username)).query(String.class)
                .optional().orElseThrow(ApiFailure::missing);
    }

    private static String normalized(String username) { return username.strip().toLowerCase(Locale.ROOT); }

    private Author mapAuthor(java.sql.ResultSet row, int index) throws java.sql.SQLException {
        return new Author(row.getString(1), row.getString(2), row.getLong(3), row.getLong(4), row.getLong(5),
                row.getBoolean(6), row.getLong(7), row.getString(8), row.getString(9), row.getBoolean(10),
                AccountProfiles.avatarUrl(row.getString(1), row.getString(11)), row.getBoolean(12));
    }

    record Author(String id, String username, long followerCount, long followingCount, long videoCount,
                  boolean followedByViewer, long totalLikeCount, String displayName, String bio, boolean privateAccount,
                  String avatarUrl, boolean followRequestPending) {}
    record AuthorPage(List<Author> items, String nextCursor) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record FollowState(boolean following, long followerCount, Boolean requested) {}
    record FollowRequest(String id, String username, String displayName, String avatarUrl) {}
    record FollowRequestPage(List<FollowRequest> items, String nextCursor) {}
    record Topic(String tag, long videoCount) {}
    record InspirationWork(PublicationService.FeedVideo video, boolean saved) {}
    record Inspiration(List<InspirationWork> works, List<Topic> topics) {}
    record TopicPage(String tag, long videoCount, List<PublicationService.FeedVideo> items, String nextCursor) {}
    record SearchResults(List<Author> authors, List<Topic> topics, List<PublicationService.FeedVideo> videos, String nextCursor) {}
}
