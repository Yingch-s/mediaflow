package dev.mediaflow.api.auth;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.authority.AuthorityUtils;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.core.DefaultOAuth2AuthenticatedPrincipal;
import org.springframework.security.oauth2.server.resource.introspection.BadOpaqueTokenException;
import org.springframework.security.web.SecurityFilterChain;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.util.Map;

@Configuration(proxyBeanMethods = false)
class SecurityConfiguration {
    @Bean
    Clock clock() {
        return Clock.systemUTC();
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder(12);
    }

    @Bean
    @Order(1)
    SecurityFilterChain prometheusSecurity(HttpSecurity http, @Value("${mediaflow.monitoring.scrape-token}") String token) {
        byte[] secret = token.getBytes(StandardCharsets.UTF_8);
        if (secret.length > 0 && secret.length < 32) throw new IllegalArgumentException("Metrics scrape token is too short.");
        return http.securityMatcher("/actuator/prometheus")
                .requestCache(AbstractHttpConfigurer::disable)
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(requests -> requests
                        .requestMatchers(HttpMethod.GET, "/actuator/prometheus").hasAuthority("METRICS_SCRAPE")
                        .anyRequest().denyAll())
                .oauth2ResourceServer(server -> server.opaqueToken(opaque -> opaque.introspector(supplied -> {
                    if (secret.length == 0 || !MessageDigest.isEqual(secret, supplied.getBytes(StandardCharsets.UTF_8))) {
                        throw new BadOpaqueTokenException("Invalid metrics scrape token.");
                    }
                    return new DefaultOAuth2AuthenticatedPrincipal("prometheus", Map.of("sub", "prometheus"),
                            AuthorityUtils.createAuthorityList("METRICS_SCRAPE"));
                })))
                .build();
    }

    @Bean
    @Order(2)
    SecurityFilterChain apiSecurity(HttpSecurity http, AccountService accounts) {
        return http.csrf(AbstractHttpConfigurer::disable)
                .requestCache(AbstractHttpConfigurer::disable)
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(requests -> requests
                        .requestMatchers(HttpMethod.GET, "/actuator/health", "/actuator/health/readiness").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/v1/feed/following", "/api/v1/feed/friends", "/api/v1/discovery/creators").authenticated()
                        .requestMatchers(HttpMethod.GET, "/api/v1/authors/**", "/api/v1/discovery/**").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/v1/public/accounts/*/avatars/*").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/v1/feed", "/api/v1/feed/{videoId}", "/api/v1/feed/{videoId}/playback",
                                "/api/v1/feed/{videoId}/comments", "/api/v1/feed/{videoId}/hls/**",
                                "/api/v1/feed/{videoId}/photos", "/api/v1/feed/{videoId}/photos/{position}").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/v1/auth/login", "/api/v1/auth/register").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/v1/auth/reactivate-account", "/api/v1/auth/account-appeals",
                                "/api/v1/auth/account-appeals/status").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/v1/lives", "/api/v1/lives/capabilities", "/api/v1/lives/{id}",
                                "/api/v1/lives/{id}/stats", "/api/v1/lives/{id}/playback", "/api/v1/lives/{id}/comments",
                                "/api/v1/lives/{id}/replay").permitAll()
                        .requestMatchers(HttpMethod.POST, "/internal/live-media/auth").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/v1/feed/{videoId}/telemetry/playback",
                                "/api/v1/feed/{videoId}/telemetry/share").permitAll()
                        .requestMatchers("/api/v1/admin/**", "/api/admin/**").hasRole("ADMIN")
                        .anyRequest().authenticated())
                .exceptionHandling(errors -> errors.accessDeniedHandler((request, response, failure) -> {
                    response.setStatus(403);
                    response.setContentType("application/json");
                    response.getWriter().write("""
                            {"code":"forbidden","message":"This account does not have permission."}
                            """);
                }))
                .oauth2ResourceServer(server -> server
                        .opaqueToken(opaque -> opaque.introspector(accounts::introspect))
                        .authenticationEntryPoint((request, response, failure) -> {
                            response.setStatus(401);
                            response.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Bearer");
                            response.setContentType("application/json");
                            response.getWriter().write("""
                                    {"code":"unauthorized","message":"A valid Bearer token is required."}
                                    """);
                        }))
                .build();
    }
}
