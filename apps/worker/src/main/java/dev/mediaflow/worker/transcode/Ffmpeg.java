package dev.mediaflow.worker.transcode;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

@Component
@ConditionalOnProperty(name = "mediaflow.transcode.enabled", havingValue = "true")
class Ffmpeg {
    private final JsonMapper json;

    Ffmpeg(JsonMapper json) {
        this.json = json;
    }

    void validate(Path workspace) throws IOException, InterruptedException {
        Path output = workspace.resolve("probe.json");
        var command = new ProcessBuilder("ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
                "-f", "mov", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration",
                "-of", "json", "source.mp4");
        run(command, workspace, output, Duration.ofSeconds(25), "invalid_media");
        var media = json.readTree(Files.readString(output));
        var stream = media.path("streams").path(0);
        int width = stream.path("width").asInt(0);
        int height = stream.path("height").asInt(0);
        double duration = media.path("format").path("duration").asDouble(-1);
        if (width < 2 || height < 2 || !Double.isFinite(duration) || duration <= 0) {
            throw new TranscodeFailure("invalid_media");
        }
        if (width > 4096 || height > 4096 || duration > 300) throw new TranscodeFailure("media_limit");
    }

    void encode(Path workspace, String level, int edge, String crf, String rate, String buffer)
            throws IOException, InterruptedException {
        Files.createDirectories(workspace.resolve(level));
        var command = new ProcessBuilder("ffmpeg", "-nostdin", "-v", "error", "-max_alloc", "268435456",
                "-protocol_whitelist", "file,pipe", "-f", "mov", "-threads", "2", "-i", "source.mp4",
                "-filter_threads", "1", "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
                "-vf", scale(edge), "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-preset", "veryfast", "-threads", "2", "-crf", crf, "-maxrate", rate, "-bufsize", buffer,
                "-sc_threshold", "0", "-g", "120", "-force_key_frames", "expr:gte(t,n_forced*4)",
                "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-f", "hls", "-hls_time", "4",
                "-hls_playlist_type", "vod", "-hls_flags", "independent_segments", "-hls_segment_filename",
                level + "/segment-%05d.ts", level + "/index.m3u8");
        run(command, workspace, null, Duration.ofMinutes(3), "transcode_failed");
    }

    void cover(Path workspace) throws IOException, InterruptedException {
        var command = new ProcessBuilder("ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
                "-f", "mov", "-threads", "2", "-i", "source.mp4", "-filter_threads", "1",
                "-map", "0:v:0", "-frames:v", "1", "-vf", scale(480), "-threads", "1",
                "-f", "image2", "-update", "1", "cover.jpg");
        run(command, workspace, null, Duration.ofSeconds(25), "transcode_failed");
    }

    void normalizeLive(Path workspace, String input, String output) throws IOException, InterruptedException {
        Path probe = workspace.resolve("audio.txt");
        run(new ProcessBuilder("ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "a:0",
                "-show_entries", "stream=index", "-of", "csv=p=0", input), workspace, probe, Duration.ofSeconds(15), "invalid_media");
        boolean silent = Files.readString(probe).isBlank();
        List<String> args = new ArrayList<>(List.of("ffmpeg", "-nostdin", "-v", "error", "-max_alloc", "268435456",
                "-protocol_whitelist", "file,pipe", "-threads", "2", "-i", input));
        if (silent) args.addAll(List.of("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"));
        args.addAll(List.of("-filter_threads", "1", "-map", "0:v:0", "-map", silent ? "1:a:0" : "0:a:0",
                "-filter:v", "scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-threads", "2", "-crf", "25",
                "-r", "30", "-c:a", "aac", "-ac", "2", "-ar", "48000", "-af", "apad", "-shortest", "-t", "298",
                "-map_metadata", "-1", output));
        run(new ProcessBuilder(args), workspace, null, Duration.ofMinutes(2), "transcode_failed");
    }

    double joinLive(Path workspace, List<String> normalized) throws IOException, InterruptedException {
        var manifest = new ArrayList<String>();
        for (String file : normalized) manifest.add("file '" + file + "'");
        Files.write(workspace.resolve("parts.txt"), manifest);
        run(new ProcessBuilder("ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", "concat",
                "-safe", "1", "-i", "parts.txt", "-map", "0", "-c", "copy", "-t", "298", "-movflags", "+faststart", "source.mp4"),
                workspace, null, Duration.ofSeconds(30), "transcode_failed");
        validate(workspace);
        return json.readTree(Files.readString(workspace.resolve("probe.json"))).path("format").path("duration").asDouble();
    }

    private static String scale(int edge) {
        return String.format(Locale.ROOT,
                "scale='min(iw,%d)':'min(ih,%d)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                edge, edge);
    }

    private static void run(ProcessBuilder command, Path directory, Path output, Duration timeout, String error)
            throws IOException, InterruptedException {
        command.directory(directory.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
        command.redirectOutput(output == null ? ProcessBuilder.Redirect.DISCARD : ProcessBuilder.Redirect.to(output.toFile()));
        Process child = command.start();
        try {
            if (!child.waitFor(timeout.toSeconds(), TimeUnit.SECONDS)) throw new TranscodeFailure("transcode_timeout");
            if (child.exitValue() != 0) throw new TranscodeFailure(error);
        } finally {
            if (child.isAlive()) child.destroyForcibly().waitFor(5, TimeUnit.SECONDS);
        }
    }
}
