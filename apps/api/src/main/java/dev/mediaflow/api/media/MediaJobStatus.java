package dev.mediaflow.api.media;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;

public record MediaJobStatus(String jobId, String status, int progress, String errorCode,
                             Instant queuedAt, Instant startedAt, Instant completedAt) {
    public static final String COLUMNS =
            "j.job_id, j.status, j.progress, j.error_code, j.queued_at, j.started_at, j.completed_at";

    public static MediaJobStatus read(ResultSet row, int first) throws SQLException {
        String id = row.getString(first);
        if (id == null) return null;
        return new MediaJobStatus(id, row.getString(first + 1), row.getInt(first + 2), row.getString(first + 3),
                time(row, first + 4), time(row, first + 5), time(row, first + 6));
    }

    private static Instant time(ResultSet row, int column) throws SQLException {
        var value = row.getTimestamp(column);
        return value == null ? null : value.toInstant();
    }
}
