package dev.mediaflow.api.auth;

import dev.mediaflow.api.http.ApiFailure;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
class AccountLifecycle {
    private final JdbcClient db;
    private final AccountService accounts;
    private final long purgeDelay;

    AccountLifecycle(JdbcClient db, AccountService accounts,
                     @Value("${mediaflow.upload.ttl-seconds}") long uploadSeconds,
                     @Value("${mediaflow.playback.ttl-seconds}") long playbackSeconds) {
        this.db = db;
        this.accounts = accounts;
        this.purgeDelay = Math.max(uploadSeconds, playbackSeconds) + 5;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void deactivate(String owner, String password) {
        requireUser(owner, password);
        db.sql("UPDATE accounts SET deactivated_at=CURRENT_TIMESTAMP(6) WHERE id=?").param(owner).update();
        accounts.revokeAll(owner);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void delete(String owner, String password, String confirmation) {
        if (!"DELETE".equals(confirmation)) throw ApiFailure.invalid("Confirm permanent deletion.");
        requireUser(owner, password);
        accounts.revokeAll(owner);
        db.sql("""
                UPDATE accounts SET deleted_at=CURRENT_TIMESTAMP(6), username=CONCAT('deleted-',id), display_name='已删除账号',
                    bio='',avatar_revision=NULL,password_hash='',private_account=TRUE
                WHERE id=?
                """).param(owner).update();
        db.sql("UPDATE account_name_slots SET retired=TRUE WHERE account_id=?").param(owner).update();
        db.sql("DELETE FROM account_handles WHERE account_id=?").param(owner).update();
        db.sql("DELETE FROM account_avatars WHERE account_id=?").param(owner).update();
        db.sql("DELETE FROM request_keys WHERE owner_id=?").param(owner).update();
        db.sql("DELETE FROM account_follows WHERE follower_id=:id OR author_id=:id").param("id", owner).update();
        db.sql("DELETE FROM account_follow_requests WHERE follower_id=:id OR author_id=:id").param("id", owner).update();
        db.sql("DELETE FROM account_notifications WHERE recipient_id=:id OR actor_id=:id").param("id", owner).update();
        db.sql("DELETE FROM chat_members WHERE owner_id=?").param(owner).update();
        eraseWorksAndActivity(owner);
    }

    private void eraseWorksAndActivity(String owner) {
        List<String> affected = db.sql("""
                SELECT id FROM videos
                WHERE owner_id=:id OR id IN (SELECT video_id FROM video_interactions WHERE account_id=:id)
                    OR id IN (SELECT video_id FROM video_comments WHERE account_id=:id AND content IS NOT NULL)
                ORDER BY id FOR UPDATE
                """).param("id", owner).query(String.class).list();
        db.sql("""
                INSERT IGNORE INTO account_media_purge (work_id, account_id, due_at)
                SELECT id,owner_id,CURRENT_TIMESTAMP(6)+INTERVAL :wait SECOND FROM videos WHERE owner_id=:id
                UNION ALL
                SELECT replay_id,owner_id,CURRENT_TIMESTAMP(6)+INTERVAL :wait SECOND FROM live_rooms
                WHERE owner_id=:id AND replay_id IS NOT NULL
                """).param("id", owner).param("wait", purgeDelay).update();
        db.sql("""
                UPDATE live_rooms SET title='已删除的直播', description='',status='ENDED',publishing=FALSE,viewer_count=0,
                    ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP(6)),publish_hash=NULL,publish_expires_at=NULL,
                    replay_state=CASE WHEN recording THEN 'FAILED' END,archive_lease=NULL,archive_after=NULL
                WHERE owner_id=?
                """).param(owner).update();
        db.sql("DELETE c FROM live_comments c JOIN live_rooms r ON r.id=c.room_id WHERE c.author_id=:id OR r.owner_id=:id")
                .param("id", owner).update();
        db.sql("UPDATE live_view_sessions SET viewer_id=NULL WHERE viewer_id=?").param(owner).update();
        db.sql("UPDATE account_appeals SET explanation='账号已删除' WHERE account_id=?").param(owner).update();
        db.sql("UPDATE content_reports SET reason='账号已删除' WHERE reporter_id=?").param(owner).update();
        if (affected.isEmpty()) return;
        db.sql("""
                DELETE i FROM video_interactions i JOIN videos v ON v.id=i.video_id
                WHERE i.account_id=:id OR v.owner_id=:id
                """).param("id", owner).update();
        db.sql("""
                UPDATE video_comments c JOIN videos v ON v.id=c.video_id
                SET c.content=NULL WHERE (c.account_id=:id OR v.owner_id=:id) AND c.content IS NOT NULL
                """).param("id", owner).update();
        db.sql("""
                DELETE h FROM creator_comment_hearts h JOIN video_comments c ON c.id=h.comment_id
                WHERE c.video_id IN (:ids) AND c.content IS NULL
                """).param("ids", affected).update();
        db.sql("""
                UPDATE video_comments c LEFT JOIN (
                    SELECT parent_id, COUNT(*) AS total FROM video_comments
                    WHERE video_id IN (:ids) AND parent_id IS NOT NULL AND content IS NOT NULL GROUP BY parent_id
                ) r ON r.parent_id=c.id SET c.reply_count=COALESCE(r.total,0)
                WHERE c.video_id IN (:ids) AND c.parent_id IS NULL
                """).param("ids", affected).update();
        db.sql("DELETE FROM interaction_outbox WHERE video_id IN (:ids)").param("ids", affected).update();
        db.sql("""
                UPDATE videos v SET
                   like_count=(SELECT COUNT(*) FROM video_interactions i WHERE i.video_id=v.id AND i.kind='LIKE'),
                   bookmark_count=(SELECT COUNT(*) FROM video_interactions i WHERE i.video_id=v.id AND i.kind='BOOKMARK'),
                   comment_count=(SELECT COUNT(*) FROM video_comments c WHERE c.video_id=v.id AND c.content IS NOT NULL)
                WHERE v.id IN (:ids)
                """).param("ids", affected).update();
        for (String table : List.of("media_outbox","media_jobs","photo_assets","video_tags",
                "video_play_sessions","video_daily_playback","video_analytics_shares")) {
            db.sql("DELETE t FROM " + table + " t JOIN videos v ON v.id=t.video_id WHERE v.owner_id=?").param(owner).update();
        }
        // Pending multipart IDs remain discoverable by the storage cleanup while API authorization is revoked.
        db.sql("""
                UPDATE videos SET title='已删除的作品',description='',published_at=NULL,
                    source_key=NULL,source_version=NULL,status='PENDING_UPLOAD'
                WHERE owner_id=?
                """).param(owner).update();
    }

    private void requireUser(String owner, String password) {
        if (!"USER".equals(accounts.confirmCurrent(owner, password))) {
            throw ApiFailure.conflict("protected_account", "Administrator accounts cannot be closed from this page.");
        }
    }
}
