package com.semes.reqops.global.health;

import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.net.HttpURLConnection;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 통합 헬스체크 엔드포인트 — 사내 Agent AI CLI의 `doctor` 명령 및 운영 모니터링에서 사용한다.
 */
@RestController
@RequestMapping("/api/health")
@RequiredArgsConstructor
public class HealthController {

    private final JdbcTemplate jdbcTemplate;

    @Value("${app.ai.base-url:http://localhost:8001}")
    private String aiBaseUrl;

    @Value("${app.agent.api-key:}")
    private String agentApiKey;

    @GetMapping
    public Map<String, Object> health() {
        boolean dbUp = checkDb();
        boolean aiUp = checkAi();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", dbUp ? "UP" : "DEGRADED");
        body.put("db", dbUp ? "UP" : "DOWN");
        body.put("ai", aiUp ? "UP" : "DOWN");
        body.put("agentAuthConfigured", agentApiKey != null && !agentApiKey.isBlank());
        return body;
    }

    private boolean checkDb() {
        try {
            jdbcTemplate.queryForObject("SELECT 1 FROM DUAL", Integer.class);
            return true;
        } catch (Exception first) {
            try {
                jdbcTemplate.queryForObject("SELECT 1", Integer.class);
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    private boolean checkAi() {
        try {
            String base = aiBaseUrl.endsWith("/") ? aiBaseUrl.substring(0, aiBaseUrl.length() - 1) : aiBaseUrl;
            HttpURLConnection conn = (HttpURLConnection) URI.create(base + "/health").toURL().openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(2000);
            conn.setReadTimeout(2000);
            int code = conn.getResponseCode();
            conn.disconnect();
            return code >= 200 && code < 400;
        } catch (Exception ignored) {
            return false;
        }
    }
}
