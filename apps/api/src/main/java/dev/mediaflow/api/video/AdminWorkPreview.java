package dev.mediaflow.api.video;

import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.upload.ObjectStorage;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
class AdminWorkPreview {
    private final JdbcClient db;
    private final PublicationService videos;
    private final PhotoPosts photos;

    AdminWorkPreview(JdbcClient db, PublicationService videos, PhotoPosts photos) {
        this.db = db;
        this.videos = videos;
        this.photos = photos;
    }

    @GetMapping("/api/v1/admin/posts/{id}/preview")
    ResponseEntity<Preview> preview(@PathVariable UUID id) {
        String workId = id.toString();
        var work = db.sql("SELECT owner_id, media_kind FROM videos WHERE id = ? AND status = 'UPLOADED'")
                .param(workId).query((row, ignored) -> new Source(row.getString(1), row.getString(2)))
                .optional().orElseThrow(ApiFailure::missing);
        var result = "PHOTO".equals(work.kind())
                ? new Preview(work.kind(), null, photos.ownerGallery(work.owner(), workId))
                : new Preview(work.kind(), videos.preview(workId, work.owner()), null);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(result);
    }

    record Preview(String mediaKind, ObjectStorage.SignedPlayback video, PhotoPosts.Gallery gallery) {}
    private record Source(String owner, String kind) {}
}
