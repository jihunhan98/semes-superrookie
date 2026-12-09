package com.semes.reqops.global.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * 사내 Agent AI CLI 호출용 API Key 인증 필터.
 *
 * <p>동작 원칙:
 * <ul>
 *   <li>기존 웹 UI(브라우저 세션)와의 100% 하위 호환을 유지한다.</li>
 *   <li>요청에 {@code X-ReqOps-Actor: agent}, {@code X-API-Key}, 또는 {@code Authorization: Bearer} 헤더가
 *       포함된 경우 Agent 호출로 식별하고, {@code app.agent.api-key}가 설정되어 있으면 상수-시간 비교로 검증한다.</li>
 *   <li>키가 일치하지 않으면 401 JSON 오류를 반환하며 요청을 차단한다.</li>
 * </ul>
 */
@Slf4j
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
public class AgentApiKeyFilter extends OncePerRequestFilter {

    public static final String ATTR_ACTOR = "reqops.actor";

    private final String configuredApiKey;

    public AgentApiKeyFilter(@Value("${app.agent.api-key:}") String configuredApiKey) {
        this.configuredApiKey = configuredApiKey == null ? "" : configuredApiKey.trim();
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        String path = request.getRequestURI();
        if (path == null || !path.startsWith("/api/")) {
            filterChain.doFilter(request, response);
            return;
        }

        String presentedKey = extractKey(request);
        boolean declaredAgent = "agent".equalsIgnoreCase(request.getHeader("X-ReqOps-Actor"));

        if (!declaredAgent && presentedKey == null) {
            request.setAttribute(ATTR_ACTOR, "USER");
            filterChain.doFilter(request, response);
            return;
        }

        if (!configuredApiKey.isEmpty()) {
            if (presentedKey == null || !constantTimeEquals(configuredApiKey, presentedKey)) {
                log.warn("Agent API key rejected — method={} path={}", request.getMethod(), path);
                response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                response.setContentType("application/json;charset=UTF-8");
                response.getWriter().write(
                        "{\"code\":\"AGENT_UNAUTHORIZED\",\"message\":\"유효하지 않은 Agent API Key입니다. 로컬 설정(~/.reqops/config.json)의 REQOPS_API_KEY를 확인하세요.\"}");
                return;
            }
        }

        request.setAttribute(ATTR_ACTOR, "AGENT");
        log.info("Agent API request — method={} path={}", request.getMethod(), path);
        filterChain.doFilter(request, response);
    }

    private static String extractKey(HttpServletRequest request) {
        String xKey = request.getHeader("X-API-Key");
        if (xKey != null && !xKey.isBlank()) {
            return xKey.trim();
        }
        String auth = request.getHeader("Authorization");
        if (auth != null && auth.regionMatches(true, 0, "Bearer ", 0, 7)) {
            String token = auth.substring(7).trim();
            return token.isEmpty() ? null : token;
        }
        return null;
    }

    private static boolean constantTimeEquals(String expected, String actual) {
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                actual.getBytes(StandardCharsets.UTF_8)
        );
    }
}
