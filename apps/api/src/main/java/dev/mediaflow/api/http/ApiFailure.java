package dev.mediaflow.api.http;

import org.springframework.http.HttpStatus;

public final class ApiFailure extends RuntimeException {
    private final HttpStatus status;
    private final String code;

    public ApiFailure(HttpStatus status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }

    public HttpStatus status() {
        return status;
    }

    public String code() {
        return code;
    }

    public static ApiFailure invalid(String message) {
        return new ApiFailure(HttpStatus.BAD_REQUEST, "invalid_request", message);
    }

    public static ApiFailure missing() {
        return new ApiFailure(HttpStatus.NOT_FOUND, "not_found", "The resource was not found.");
    }

    public static ApiFailure conflict(String code, String message) {
        return new ApiFailure(HttpStatus.CONFLICT, code, message);
    }
}
