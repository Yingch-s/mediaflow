package dev.mediaflow.api.video;

import dev.mediaflow.api.auth.AccountProfiles;
import dev.mediaflow.api.http.ApiFailure;
import dev.mediaflow.api.http.RequestKeys;
import dev.mediaflow.api.upload.ObjectStorage;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

@Service
class PhotoPosts {
    private static final int MAX_PHOTOS = 9;
    private static final int MAX_BYTES = 5 * 1024 * 1024;
    private static final String OWN_PHOTO = " WHERE v.id = ? AND v.owner_id = ? AND v.media_kind = 'PHOTO'";
    private static final String OWN_ACTIVE_PHOTO = OWN_PHOTO
            + " AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=v.owner_id AND NOT a.inactive)";
    private final JdbcClient db;
    private final VideoCatalog catalog;
    private final RequestKeys keys;
    private final JsonMapper json;
    private final ObjectStorage storage;
    private final Duration uploadLifetime;
    private final Duration viewLifetime;

    PhotoPosts(JdbcClient db, VideoCatalog catalog, RequestKeys keys, JsonMapper json, ObjectStorage storage,
               @Value("${mediaflow.upload.ttl-seconds}") long uploadSeconds,
               @Value("${mediaflow.playback.ttl-seconds}") long viewSeconds) {
        this.db = db;
        this.catalog = catalog;
        this.keys = keys;
        this.json = json;
        this.storage = storage;
        this.uploadLifetime = Duration.ofSeconds(uploadSeconds);
        this.viewLifetime = Duration.ofSeconds(viewSeconds);
    }

    @Transactional
    public Draft register(String owner, String key, Registration input) {
        AccountProfiles.requireActiveOwner(db, owner);
        String title = VideoCatalog.title(input.title());
        String description = VideoCatalog.description(input.description());
        var tags = VideoTags.requested(input.tags());
        var files = input.files();
        if (files == null || files.isEmpty() || files.size() > MAX_PHOTOS) {
            throw ApiFailure.invalid("Choose one to nine photos.");
        }
        for (Manifest file : files) validateManifest(file);
        var claim = keys.reserve(owner, "register_photo", key, json.writeValueAsString(new Registration(title, description, tags, files)));
        String id = claim.id();
        if (claim.created()) {
            db.sql("""
                    INSERT INTO videos (id, owner_id, title, description, status, created_at, media_kind, photo_count)
                    VALUES (?, ?, ?, ?, 'PENDING_UPLOAD', CURRENT_TIMESTAMP(6), 'PHOTO', ?)
                    """).params(id, owner, title, description, files.size()).update();
            catalog.insertTags(id, title, tags);
            for (int index = 0; index < files.size(); index++) {
                var file = files.get(index);
                db.sql("INSERT INTO photo_assets (video_id, slot, media_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?)")
                        .params(id, index + 1, file.mediaType(), file.sizeBytes(), file.sha256()).update();
            }
        }
        return draft(owner, id);
    }

    @Transactional(readOnly = true)
    public Draft draft(String owner, String id) {
        var header = db.sql("SELECT v.title, v.description, v.status, " + VideoTags.SQL + " FROM videos v" + OWN_PHOTO)
                .params(id, owner).query((row, index) -> new Header(row.getString(1), row.getString(2), row.getString(3),
                        VideoTags.read(row.getString(4)))).optional().orElseThrow(ApiFailure::missing);
        return new Draft(id, header.title(), header.description(), header.status(), header.tags(),
                assets(id).stream().map(asset -> new Slot(asset.position(), asset.mediaType(), asset.sizeBytes(), asset.sha256())).toList());
    }

    public ObjectStorage.PhotoUpload sign(String owner, String id, int position) {
        var asset = db.sql("""
                SELECT a.slot, a.media_type, a.size_bytes, a.sha256, a.source_version FROM videos v
                JOIN photo_assets a ON a.video_id = v.id
                """ + OWN_ACTIVE_PHOTO + " AND a.slot = ? AND v.status = 'PENDING_UPLOAD'")
                .params(id, owner, position).query(PhotoPosts::asset).optional().orElseThrow(ApiFailure::missing);
        return storage.signPhoto(objectKey(id, position), asset.mediaType(), asset.sizeBytes(), asset.sha256(), uploadLifetime);
    }

    @Transactional
    public Draft complete(String owner, String id) {
        String status = db.sql("SELECT v.status FROM videos v" + OWN_ACTIVE_PHOTO + " FOR UPDATE").params(id, owner)
                .query(String.class).optional().orElseThrow(ApiFailure::missing);
        if (status.equals("UPLOADED")) return draft(owner, id);
        var assets = assets(id);
        var versions = new ArrayList<String>(assets.size());
        for (Asset asset : assets) {
            String version = storage.confirmPhoto(objectKey(id, asset.position()), asset.mediaType(), asset.sizeBytes(),
                    asset.sha256(), bytes -> validateImage(bytes, asset.mediaType()));
            versions.add(version);
        }
        for (int index = 0; index < assets.size(); index++) {
            db.sql("UPDATE photo_assets SET source_version = ? WHERE video_id = ? AND slot = ?")
                    .params(versions.get(index), id, assets.get(index).position()).update();
        }
        db.sql("UPDATE videos SET status = 'UPLOADED', source_key = ?, source_version = ? WHERE id = ?")
                .params(objectKey(id, 1), versions.getFirst(), id).update();
        return draft(owner, id);
    }

    Gallery viewerGallery(String id, String viewer) {
        var assets = db.sql("""
                SELECT a.slot, a.media_type, a.size_bytes, a.sha256, a.source_version FROM videos v
                JOIN photo_assets a ON a.video_id = v.id
                WHERE v.id = ? AND v.media_kind = 'PHOTO' AND v.published_at IS NOT NULL
                """ + VideoVisibility.VIEWER + " ORDER BY a.slot")
                .params(id, viewer, viewer).query(PhotoPosts::asset).list();
        return gallery(id, assets);
    }

    ObjectStorage.SignedPlayback viewerImage(String id, int position, String viewer) {
        String version = db.sql("""
                SELECT a.source_version FROM videos v JOIN photo_assets a ON a.video_id = v.id
                WHERE v.id = ? AND a.slot = ? AND v.media_kind = 'PHOTO' AND v.published_at IS NOT NULL
                """ + VideoVisibility.VIEWER)
                .params(id, position, viewer, viewer).query(String.class).optional().orElseThrow(ApiFailure::missing);
        return storage.signPlayback(objectKey(id, position), version, viewLifetime);
    }

    @Transactional(readOnly = true)
    public Gallery ownerGallery(String owner, String id) {
        db.sql("SELECT v.id FROM videos v" + OWN_PHOTO + " AND v.status = 'UPLOADED'")
                .params(id, owner).query(String.class).optional().orElseThrow(ApiFailure::missing);
        return gallery(id, assets(id));
    }

    private Gallery gallery(String id, List<Asset> assets) {
        if (assets.isEmpty()) throw ApiFailure.missing();
        var signed = new ArrayList<Photo>(assets.size());
        for (Asset asset : assets) {
            var url = storage.signPlayback(objectKey(id, asset.position()), asset.version(), viewLifetime);
            signed.add(new Photo(asset.position(), url.playbackUrl(), url.expiresAt()));
        }
        return new Gallery(List.copyOf(signed));
    }

    private List<Asset> assets(String id) {
        return db.sql("SELECT slot, media_type, size_bytes, sha256, source_version FROM photo_assets WHERE video_id = ? ORDER BY slot")
                .param(id).query(PhotoPosts::asset).list();
    }

    private static Asset asset(java.sql.ResultSet row, int index) throws java.sql.SQLException {
        return new Asset(row.getInt(1), row.getString(2), row.getInt(3), row.getString(4), row.getString(5));
    }

    private static String objectKey(String id, int position) {
        return "photos/" + id + "/" + position;
    }

    private static void validateManifest(Manifest file) {
        if (file == null || !("image/jpeg".equals(file.mediaType()) || "image/png".equals(file.mediaType()))
                || file.sizeBytes() < 1 || file.sizeBytes() > MAX_BYTES) {
            throw ApiFailure.invalid("Use JPEG or PNG photos up to 5 MiB each.");
        }
        String checksum = file.sha256();
        if (checksum != null && checksum.length() == 44) {
            try {
                byte[] bytes = Base64.getDecoder().decode(checksum);
                if (bytes.length == 32 && Base64.getEncoder().encodeToString(bytes).equals(checksum)) return;
            } catch (IllegalArgumentException invalid) {
                // Use the same validation response for every malformed checksum.
            }
        }
        throw ApiFailure.invalid("Provide a SHA-256 checksum in base64 for each photo.");
    }

    private static void validateImage(byte[] content, String type) {
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(content))) {
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) throw invalidImage();
            var reader = readers.next();
            try {
                String format = type.equals("image/jpeg") ? "JPEG" : "PNG";
                if (!format.equalsIgnoreCase(reader.getFormatName())) throw invalidImage();
                reader.setInput(input, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width < 1 || height < 1 || width > 4096 || height > 4096 || (long) width * height > 12_000_000) {
                    throw invalidImage();
                }
                if (reader.read(0) == null) throw invalidImage();
            } finally {
                reader.dispose();
            }
        } catch (IOException | IllegalArgumentException error) {
            throw invalidImage();
        }
    }

    private static ApiFailure invalidImage() {
        return ApiFailure.conflict("photo_invalid", "The photo must decode as JPEG or PNG within the image size limits.");
    }

    record Manifest(String mediaType, int sizeBytes, String sha256) {}
    record Registration(String title, String description, List<String> tags, List<Manifest> files) {}
    record Slot(int position, String mediaType, int sizeBytes, String sha256) {}
    record Draft(String videoId, String title, String description, String status, List<String> tags, List<Slot> files) {}
    record Photo(int position, String url, Instant expiresAt) {}
    record Gallery(List<Photo> images) {}
    private record Header(String title, String description, String status, List<String> tags) {}
    private record Asset(int position, String mediaType, int sizeBytes, String sha256, String version) {}
}
