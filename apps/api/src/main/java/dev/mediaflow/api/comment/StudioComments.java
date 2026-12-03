package dev.mediaflow.api.comment;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

@Service
class StudioComments {
    private static final String FOLLOWER = """
            EXISTS (SELECT 1 FROM account_follows f WHERE f.author_id = v.owner_id AND f.follower_id = c.account_id)
            """.strip();
    private static final String FOLLOWER_COUNT = """
            (SELECT COUNT(*) FROM account_follows f WHERE f.author_id = c.account_id)
            """.strip();
    private static final String REPLIED = """
            (c.content IS NOT NULL AND c.parent_id IS NULL AND c.account_id <> v.owner_id AND EXISTS (
                SELECT 1 FROM video_comments r
                WHERE r.video_id = c.video_id AND r.parent_id = c.id AND r.account_id = v.owner_id AND r.content IS NOT NULL
            ))
            """.strip();

    private final JdbcClient db;

    StudioComments(JdbcClient db) {
        this.db = db;
    }

    @Transactional(readOnly = true)
    public Page list(String owner, Filter filter) {
        if (filter.limit() < 1 || filter.limit() > 50
                || filter.query().codePointCount(0, filter.query().length()) > 120
                || filter.from() != null && filter.until() != null && !filter.from().isBefore(filter.until())) {
            throw ApiFailure.invalid("Invalid comment filters.");
        }
        boolean oldest = switch (filter.sort()) {
            case "latest" -> false;
            case "oldest" -> true;
            default -> throw ApiFailure.invalid("Unknown comment sort.");
        };
        Work work = filter.videoId() == null ? null : work(owner, filter.videoId());
        var sql = new StringBuilder("""
                SELECT c.seq, c.id, c.parent_id, c.content, c.created_at, c.reply_count, c.account_id,
                       a.username, a.display_name, a.avatar_revision, pa.username AS parent_username,
                       v.id AS video_id, v.title AS video_title, v.published_at IS NOT NULL AS published,
                       c.account_id = v.owner_id AS from_creator, %s AS followers, %s AS replied,
                       h.comment_id IS NOT NULL AS hearted
                FROM videos v
                JOIN video_comments c ON c.video_id = v.id
                JOIN accounts a ON a.id = c.account_id
                LEFT JOIN video_comments p ON p.id = c.parent_id AND p.content IS NOT NULL
                LEFT JOIN accounts pa ON pa.id = p.account_id
                LEFT JOIN creator_comment_hearts h ON h.comment_id = c.id
                WHERE v.owner_id = ? AND (c.content IS NOT NULL OR c.reply_count > 0)
                """.formatted(FOLLOWER_COUNT, REPLIED));
        var args = new ArrayList<Object>();
        args.add(owner);
        if (work != null) {
            sql.append(" AND v.id = ?");
            args.add(work.id());
        }
        if (filter.thread() != null) {
            if (work == null || !CommentService.canonicalId(filter.thread())) throw ApiFailure.invalid("Invalid comment thread.");
            sql.append(" AND (c.id = ? OR c.parent_id = ?)");
            args.add(filter.thread());
            args.add(filter.thread());
        }
        if (!filter.query().isBlank()) {
            sql.append("""
                     AND (v.title LIKE ? ESCAPE '!' OR c.content LIKE ? ESCAPE '!'
                          OR (c.content IS NOT NULL AND CONVERT(a.username USING utf8mb4) LIKE ? ESCAPE '!'))
                    """);
            String query = filter.query().strip();
            args.add(asPattern(query));
            args.add(asPattern(query));
            args.add(asPattern(query.startsWith("@") && query.length() > 1 ? query.substring(1) : query));
        }
        sql.append(switch (filter.postedBy()) {
            case "all" -> "";
            case "followers" -> " AND c.content IS NOT NULL AND " + FOLLOWER;
            case "non_followers" -> " AND c.content IS NOT NULL AND c.account_id <> v.owner_id AND NOT " + FOLLOWER;
            case "creator" -> " AND c.content IS NOT NULL AND c.account_id = v.owner_id";
            default -> throw ApiFailure.invalid("Unknown comment author filter.");
        });
        sql.append(switch (filter.replyStatus()) {
            case "all" -> "";
            case "replied" -> " AND " + REPLIED;
            case "unreplied" -> " AND c.content IS NOT NULL AND c.parent_id IS NULL AND c.account_id <> v.owner_id AND NOT " + REPLIED;
            default -> throw ApiFailure.invalid("Unknown reply status.");
        });
        if (!filter.followerBands().isEmpty()) {
            var bands = filter.followerBands().split(",", -1);
            if (bands.length > 4) throw ApiFailure.invalid("Choose up to four follower ranges.");
            var predicates = new ArrayList<String>();
            for (String band : bands) {
                var bound = switch (band) {
                    case "lt5k" -> "< 5000";
                    case "5k10k" -> "BETWEEN 5000 AND 9999";
                    case "10k100k" -> "BETWEEN 10000 AND 99999";
                    case "gte100k" -> ">= 100000";
                    default -> throw ApiFailure.invalid("Unknown follower range.");
                };
                predicates.add(FOLLOWER_COUNT + " " + bound);
            }
            sql.append(" AND c.content IS NOT NULL AND (").append(String.join(" OR ", predicates)).append(")");
        }
        if (filter.from() != null) {
            sql.append(" AND c.created_at >= ?");
            args.add(Timestamp.from(filter.from()));
        }
        if (filter.until() != null) {
            sql.append(" AND c.created_at < ?");
            args.add(Timestamp.from(filter.until()));
        }
        if (filter.cursor() != null) {
            sql.append(oldest ? " AND c.seq > ?" : " AND c.seq < ?");
            args.add(CommentService.parseCursor(filter.cursor()));
        }
        sql.append(oldest ? " ORDER BY c.seq ASC LIMIT ?" : " ORDER BY c.seq DESC LIMIT ?");
        args.add(filter.limit() + 1);

        var rows = db.sql(sql.toString()).params(args).query(StudioComments::map).list();
        boolean more = rows.size() > filter.limit();
        var entries = more ? rows.subList(0, filter.limit()) : rows;
        return new Page(entries.stream().map(Row::item).toList(), more ? Long.toString(entries.getLast().seq()) : null, work);
    }

    private Work work(String owner, String id) {
        return db.sql("SELECT id, title, published_at IS NOT NULL FROM videos WHERE id = ? AND owner_id = ?")
                .params(id, owner).query((row, index) -> new Work(row.getString(1), row.getString(2), row.getBoolean(3)))
                .optional().orElseThrow(ApiFailure::missing);
    }

    private static Row map(ResultSet row, int index) throws SQLException {
        String content = row.getString("content");
        boolean deleted = content == null;
        String parent = row.getString("parent_id");
        return new Row(row.getLong("seq"), new Item(row.getString("id"), parent, content,
                deleted ? null : row.getString("username"), deleted ? null : row.getString("display_name"),
                deleted ? null : AccountProfiles.avatarUrl(row.getString("account_id"), row.getString("avatar_revision")),
                row.getString("parent_username"), row.getTimestamp("created_at").toInstant(), row.getLong("reply_count"),
                deleted ? 0 : row.getLong("followers"), !deleted && row.getBoolean("from_creator"),
                row.getBoolean("replied"), !deleted && row.getBoolean("hearted"), deleted,
                !deleted && parent == null && row.getBoolean("published"), row.getString("video_id"), row.getString("video_title")));
    }

    private static String asPattern(String value) {
        return "%" + value.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    record Filter(String videoId, String thread, String query, String postedBy, String replyStatus, String followerBands,
                  Instant from, Instant until, String sort, String cursor, int limit) {}
    record Work(String id, String title, boolean published) {}
    private record Row(long seq, Item item) {}
    record Item(String id, String parentCommentId, String content, String username, String displayName, String avatarUrl,
                String parentUsername, Instant createdAt, long replyCount, long followerCount, boolean fromCreator,
                boolean repliedByCreator, boolean heartedByCreator, boolean deleted, boolean canReply,
                String videoPublicId, String videoTitle) {}
    record Page(List<Item> items, String nextCursor, Work work) {}
}
