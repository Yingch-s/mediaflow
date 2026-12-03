package dev.mediaflow.worker.transcode;

class TranscodeFailure extends RuntimeException {
    TranscodeFailure(String code) {
        super(code);
    }
}
