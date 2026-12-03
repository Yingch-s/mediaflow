package db.migration;

import dev.mediaflow.api.video.VideoTags;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

public class V10__index_existing_title_tags extends BaseJavaMigration {
    @Override
    public void migrate(Context context) throws Exception {
        var connection = context.getConnection();
        String after = "";
        try (var list = connection.prepareStatement("""
                SELECT id, title FROM videos WHERE id > ? AND (LOCATE('#', title) > 0 OR LOCATE('＃', title) > 0)
                ORDER BY id LIMIT 500
                """);
             var write = connection.prepareStatement("""
                INSERT INTO video_tags (video_id, tag) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE tag = video_tags.tag
                """)) {
            int fetched;
            do {
                fetched = 0;
                list.setString(1, after);
                try (var rows = list.executeQuery()) {
                    while (rows.next()) {
                        after = rows.getString(1);
                        for (String tag : VideoTags.legacyTitleTags(rows.getString(2))) {
                            write.setString(1, after);
                            write.setString(2, tag);
                            write.addBatch();
                        }
                        fetched++;
                    }
                }
                write.executeBatch();
            } while (fetched == 500);
        }
    }
}
