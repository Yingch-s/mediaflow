package dev.mediaflow.api.http;

import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.bind.MissingRequestHeaderException;

@RestControllerAdvice
public class ApiErrors {
    @ExceptionHandler(ApiFailure.class)
    public ResponseEntity<ErrorBody> handleFailure(ApiFailure error) {
        var response = ResponseEntity.status(error.status());
        if (error.status().value() == 401) {
            response.header(HttpHeaders.WWW_AUTHENTICATE, "Bearer");
        }
        return response.body(new ErrorBody(error.code(), error.getMessage()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MissingRequestHeaderException.class})
    public ResponseEntity<ErrorBody> handleInvalidRequest() {
        return handleFailure(ApiFailure.invalid("The request body or a required header is invalid."));
    }

    public record ErrorBody(String code, String message) {}
}
