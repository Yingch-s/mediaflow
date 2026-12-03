package dev.mediaflow.api.analytics;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Service
class StudioAnalytics {
    private static final Set<Integer> PERIODS = Set.of(7, 28, 60, 90);
    private static final String SUMS = """
            COALESCE(SUM(plays), 0) AS plays, COALESCE(SUM(watched_ms), 0) AS watched_ms,
            COALESCE(SUM(completed), 0) AS completed, COALESCE(SUM(likes), 0) AS likes,
            COALESCE(SUM(bookmarks), 0) AS bookmarks, COALESCE(SUM(comments), 0) AS comments,
            COALESCE(SUM(shares), 0) AS shares, COALESCE(SUM(follows), 0) AS follows
            """.strip();
    private final JdbcClient db;
    private final Clock clock;

    StudioAnalytics(JdbcClient db, Clock clock) {
        this.db = db;
        this.clock = clock;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Report report(String owner, String videoId, int days) {
        if (!PERIODS.contains(days)) throw ApiFailure.invalid("Choose 7, 28, 60 or 90 days.");
        Work work = videoId == null ? null : db.sql("""
                SELECT id, title, published_at IS NOT NULL, media_kind FROM videos WHERE owner_id = ? AND id = ?
                """).params(owner, videoId).query((row, index) -> new Work(row.getString(1), row.getString(2), row.getBoolean(3), row.getString(4)))
                .optional().orElseThrow(ApiFailure::missing);
        LocalDate today = LocalDate.now(clock.withZone(ZoneOffset.UTC));
        LocalDate from = today.minusDays(days - 1);
        LocalDate until = today.plusDays(1);
        Timestamp startAt = midnight(from);
        Timestamp endAt = midnight(until);
        var scope = new Scope(owner, videoId);

        var byDay = facts(scope, from, until, startAt, endAt,
                "SELECT metric_day, " + SUMS + " FROM facts GROUP BY metric_day")
                .query((row, index) -> Map.entry(row.getDate("metric_day").toLocalDate(), Stats.from(row))).list();
        var pointsByDay = new LinkedHashMap<LocalDate, Stats>();
        for (var row : byDay) pointsByDay.put(row.getKey(), row.getValue());
        long followers = 0;
        List<TopWork> topWorks = List.of();
        if (work == null) {
            followers = db.sql("SELECT COUNT(*) FROM account_follows WHERE author_id = ?").param(owner).query(Long.class).single();
            topWorks = facts(scope, from, until, startAt, endAt, """
                    , rollup AS (SELECT video_id, %s FROM facts GROUP BY video_id)
                    SELECT v.id, v.title, v.published_at IS NOT NULL AS published, v.media_kind,
                           COALESCE(r.plays, 0) AS plays, COALESCE(r.watched_ms, 0) AS watched_ms,
                           COALESCE(r.completed, 0) AS completed, COALESCE(r.likes, 0) AS likes,
                           COALESCE(r.bookmarks, 0) AS bookmarks, COALESCE(r.comments, 0) AS comments,
                           COALESCE(r.shares, 0) AS shares, 0 AS follows
                    FROM videos v JOIN selected s ON s.id = v.id LEFT JOIN rollup r ON r.video_id = v.id
                    ORDER BY plays DESC, likes DESC, comments DESC, v.created_at DESC, v.id DESC LIMIT 20
                    """.formatted(SUMS)).query((row, index) ->
                    new TopWork(row.getString(1), row.getString(2), row.getBoolean(3), row.getString(4), Stats.from(row))).list();
        }
        var points = new ArrayList<Point>(days);
        Stats totals = Stats.ZERO;
        for (LocalDate day = from; day.isBefore(until); day = day.plusDays(1)) {
            Stats stats = pointsByDay.getOrDefault(day, Stats.ZERO);
            points.add(new Point(day, stats));
            totals = totals.add(stats);
        }
        var distribution = db.sql(scope.selected() + """
                SELECT p.source, p.audience, SUM(p.plays) FROM video_daily_playback p
                JOIN selected s ON s.id = p.video_id WHERE p.play_day >= ? AND p.play_day < ?
                GROUP BY p.source, p.audience
                """).params(scope.args()).params(from, until)
                .query((row, index) -> new Group(row.getString(1), row.getString(2), row.getLong(3))).list();
        var sources = new LinkedHashMap<String, Long>();
        var viewers = new LinkedHashMap<String, Long>();
        for (Group entry : distribution) {
            sources.merge(entry.source(), entry.count(), Long::sum);
            viewers.merge(entry.audience(), entry.count(), Long::sum);
        }
        return new Report(from, today, work, totals, points, sources, viewers, followers, topWorks);
    }

    private JdbcClient.StatementSpec facts(Scope scope, LocalDate from, LocalDate until, Timestamp startAt, Timestamp endAt, String select) {
        var args = new ArrayList<>(scope.args());
        args.addAll(List.of(from, until, startAt, endAt, startAt, endAt, from, until));
        String followFacts = "";
        if (scope.videoId() == null) {
            followFacts = """
                    UNION ALL
                    SELECT NULL, DATE(followed_at), 0, 0, 0, 0, 0, 0, 0, COUNT(*)
                    FROM account_follows WHERE author_id = ? AND followed_at >= ? AND followed_at < ?
                    GROUP BY DATE(followed_at)
                    """;
            args.addAll(List.of(scope.owner(), startAt, endAt));
        }
        return db.sql(scope.selected() + """
                , facts (video_id, metric_day, plays, watched_ms, completed, likes, bookmarks, comments, shares, follows) AS (
                    SELECT p.video_id, p.play_day, p.plays, p.watched_ms, p.completed, 0, 0, 0, 0, 0
                    FROM video_daily_playback p JOIN selected s ON s.id = p.video_id
                    WHERE p.play_day >= ? AND p.play_day < ?
                    UNION ALL
                    SELECT i.video_id, DATE(i.created_at), 0, 0, 0, SUM(i.kind = 'LIKE'), SUM(i.kind = 'BOOKMARK'), 0, 0, 0
                    FROM video_interactions i JOIN selected s ON s.id = i.video_id
                    WHERE i.created_at >= ? AND i.created_at < ? GROUP BY i.video_id, DATE(i.created_at)
                    UNION ALL
                    SELECT c.video_id, DATE(c.created_at), 0, 0, 0, 0, 0, COUNT(*), 0, 0
                    FROM video_comments c JOIN selected s ON s.id = c.video_id
                    WHERE c.created_at >= ? AND c.created_at < ? AND c.content IS NOT NULL GROUP BY c.video_id, DATE(c.created_at)
                    UNION ALL
                    SELECT sh.video_id, sh.share_day, 0, 0, 0, 0, 0, 0, COUNT(*), 0
                    FROM video_analytics_shares sh JOIN selected s ON s.id = sh.video_id
                    WHERE sh.share_day >= ? AND sh.share_day < ? GROUP BY sh.video_id, sh.share_day
                """ + followFacts + ") " + select).params(args);
    }

    private static Timestamp midnight(LocalDate day) {
        return Timestamp.from(day.atStartOfDay().toInstant(ZoneOffset.UTC));
    }

    private record Scope(String owner, String videoId) {
        String selected() {
            return "WITH selected AS (SELECT id FROM videos WHERE owner_id = ?" + (videoId == null ? ") " : " AND id = ?) ");
        }

        List<Object> args() {
            return videoId == null ? List.of(owner) : List.of(owner, videoId);
        }
    }

    record Stats(long plays, long watchedMs, long completed, long likes, long bookmarks, long comments, long shares, long follows) {
        private static final Stats ZERO = new Stats(0, 0, 0, 0, 0, 0, 0, 0);

        static Stats from(ResultSet row) throws SQLException {
            return new Stats(row.getLong("plays"), row.getLong("watched_ms"), row.getLong("completed"), row.getLong("likes"),
                    row.getLong("bookmarks"), row.getLong("comments"), row.getLong("shares"), row.getLong("follows"));
        }

        Stats add(Stats other) {
            return new Stats(plays + other.plays, watchedMs + other.watchedMs, completed + other.completed, likes + other.likes,
                    bookmarks + other.bookmarks, comments + other.comments, shares + other.shares, follows + other.follows);
        }
    }

    private record Group(String source, String audience, long count) {}
    record Work(String id, String title, boolean published, String mediaKind) {}
    record TopWork(String id, String title, boolean published, String mediaKind, Stats stats) {}
    record Point(LocalDate day, Stats stats) {}
    record Report(LocalDate from, LocalDate to, Work work, Stats totals, List<Point> points, Map<String, Long> sources,
                  Map<String, Long> audiences, long followers, List<TopWork> topWorks) {}
}
