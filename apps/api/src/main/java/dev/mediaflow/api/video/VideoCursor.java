package dev.mediaflow.api.video;

import dev.mediaflow.api.http.ApiFailure;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Base64;
import java.util.UUID;

record VideoCursor(Instant time, String videoId) {
    private static final Instant LAST_MYSQL_TIMESTAMP = Instant.parse("2038-01-19T03:14:07.999999Z");

    static VideoCursor decode(String encoded) {
        if (encoded == null) {
            return null;
        }
        if (encoded.isEmpty() || encoded.length() > 96) {
            throw invalid();
        }
        try {
            String[] fields = new String(Base64.getUrlDecoder().decode(encoded), StandardCharsets.UTF_8).split("/", -1);
            if (fields.length != 2 || !UUID.fromString(fields[1]).toString().equals(fields[1])) {
                throw invalid();
            }
            Instant time = fields[0].isEmpty() ? null : Instant.parse(fields[0]);
            if (time != null && (time.isBefore(Instant.EPOCH) || time.isAfter(LAST_MYSQL_TIMESTAMP)
                    || time.getNano() % 1000 != 0)) {
                throw invalid();
            }
            return new VideoCursor(time, fields[1]);
        } catch (IllegalArgumentException | DateTimeParseException failure) {
            throw invalid();
        }
    }

    String encode() {
        String value = (time == null ? "" : time.toString()) + "/" + videoId;
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value.getBytes(StandardCharsets.UTF_8));
    }

    private static ApiFailure invalid() {
        return ApiFailure.invalid("The video list cursor is invalid.");
    }

    static int pageSize(String limit) {
        int parsed;
        try {
            parsed = Integer.parseInt(limit);
        } catch (NumberFormatException failure) {
            throw ApiFailure.invalid("Limit must be an integer between 1 and 50.");
        }
        if (parsed < 1 || parsed > 50) {
            throw ApiFailure.invalid("Limit must be an integer between 1 and 50.");
        }
        return parsed;
    }
}
