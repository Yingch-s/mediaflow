package dev.mediaflow.api.auth;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
class AccountExport {
    private final JdbcClient db;
    private final AccountProfiles profiles;
    private final Clock clock;

    AccountExport(JdbcClient db, AccountProfiles profiles, Clock clock) {
        this.db = db;
        this.profiles = profiles;
        this.clock = clock;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> forOwner(String id) {
        var output = new LinkedHashMap<String, Object>();
        output.put("schemaVersion", 1);
        output.put("exportedAt", clock.instant());
        output.put("profile", profiles.get(id));
        output.put("avatarJpegBase64", db.sql("SELECT image FROM account_avatars WHERE account_id=?").param(id).query(byte[].class)
                .optional().map(java.util.Base64.getEncoder()::encodeToString).orElse(null));
        output.put("handles", db.sql("SELECT handle FROM account_handles WHERE account_id=? ORDER BY handle")
                .param(id).query(String.class).list());
        output.put("works", rows("""
                SELECT v.id,v.title,v.description,v.media_kind AS mediaKind,v.status,v.created_at AS createdAt,
                    v.published_at AS publishedAt,v.removed_at AS removedAt,
                    (SELECT GROUP_CONCAT(t.tag ORDER BY t.tag SEPARATOR ',') FROM video_tags t WHERE t.video_id=v.id) AS tags
                FROM videos v WHERE v.owner_id=:id ORDER BY v.created_at,v.id
                """, id));
        output.put("interactions", rows("SELECT video_id AS workId,kind,created_at AS createdAt FROM video_interactions WHERE account_id=:id ORDER BY created_at,video_id,kind", id));
        output.put("comments", rows("SELECT id,video_id AS workId,parent_id AS parentId,content,created_at AS createdAt FROM video_comments WHERE account_id=:id AND content IS NOT NULL ORDER BY seq", id));
        output.put("following", rows("SELECT author_id AS accountId,followed_at AS followedAt FROM account_follows WHERE follower_id=:id ORDER BY author_id", id));
        output.put("followers", rows("SELECT follower_id AS accountId,followed_at AS followedAt FROM account_follows WHERE author_id=:id ORDER BY follower_id", id));
        output.put("sentMessages", rows("""
                SELECT m.thread_id AS conversationId,m.message_id AS id,m.content,m.created_at AS createdAt,
                    a.id AS attachmentId,a.file_name AS attachmentName,a.media_type AS attachmentType,a.size_bytes AS attachmentBytes
                FROM chat_messages m LEFT JOIN chat_attachments a ON a.message_seq=m.seq
                WHERE m.sender_id=:id ORDER BY m.seq
                """, id));
        output.put("conversations", rows("SELECT thread_id AS conversationId,pinned,muted,hidden FROM chat_members WHERE owner_id=:id ORDER BY thread_id", id));
        output.put("liveRooms", rows("SELECT id,title,description,visibility, status,created_at AS createdAt,ended_at AS endedAt,replay_id AS replayId FROM live_rooms WHERE owner_id=:id ORDER BY created_at,id", id));
        output.put("liveComments", rows("SELECT room_id AS roomId,content,created_at AS createdAt FROM live_comments WHERE author_id=:id ORDER BY seq", id));
        output.put("reports", rows("SELECT id,video_id AS workId,reason,state,created_at AS createdAt,resolved_at AS resolvedAt FROM content_reports WHERE reporter_id=:id ORDER BY created_at,id", id));
        output.put("appeals", rows("SELECT id,explanation,state,submitted_at AS submittedAt,decided_at AS decidedAt,decision_note AS decisionNote FROM account_appeals WHERE account_id=:id ORDER BY submitted_at,id", id));
        return output;
    }

    private List<Map<String, Object>> rows(String query, String owner) {
        return db.sql(query).param("id", owner).query().listOfRows();
    }
}
