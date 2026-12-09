package com.semes.reqops.domain.agent;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.semes.reqops.domain.agent.AgentWorkflowDto.JiraAuthConfig;
import com.semes.reqops.global.exception.ApiErrors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;

/**
 * 사내 Jira REST API v2 헤드리스 클라이언트 (브라우저·Next.js 없이 Spring Boot에서 직접 호출).
 *
 * <p>이슈 생성 및 실패 시 보상 롤백(DELETE 또는 취소 라벨/코멘트)을 담당한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AgentJiraClient {

    private final ObjectMapper objectMapper;

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();

    public record CreatedIssue(String key, String url) {}

    public CreatedIssue createIssue(JiraAuthConfig cfg, String issueTypeId, String summary,
                                    String description, Map<String, Object> extraFields) {
        String baseUrl = normalizeBaseUrl(cfg.baseUrl());
        String authHeader = buildAuthHeader(cfg);

        Map<String, Object> fields = new LinkedHashMap<>();
        if (extraFields != null) {
            fields.putAll(extraFields);
        }
        fields.put("project", Map.of("key", cfg.projectKey().trim()));
        if (issueTypeId != null && !issueTypeId.isBlank()) {
            fields.put("issuetype", Map.of("id", issueTypeId.trim()));
        }
        fields.put("summary", summary);
        fields.put("description", description == null ? "" : description);

        Map<String, Object> payload = Map.of("fields", fields);
        HttpResponse<String> response = sendJson("POST", baseUrl + "/rest/api/2/issue", authHeader, payload);
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new ApiErrors.Conflict(formatJiraError(response.statusCode(), response.body()));
        }
        Map<String, Object> parsed = readMap(response.body());
        String key = parsed.get("key") == null ? null : String.valueOf(parsed.get("key"));
        if (key == null || key.isBlank()) {
            throw new ApiErrors.Conflict("Jira가 생성된 이슈 키를 반환하지 않았습니다.");
        }
        return new CreatedIssue(key, baseUrl + "/browse/" + key);
    }

    /**
     * Saga 보상 트랜잭션: 이미 생성된 Jira 이슈를 삭제 시도하고, 삭제 권한이 없으면
     * [ReqOps-Rollback] 라벨과 취소 사유 코멘트를 남겨 무효화 표시한다.
     */
    public boolean compensateIssue(JiraAuthConfig cfg, String issueKey, List<String> warnings) {
        if (cfg == null || issueKey == null || issueKey.isBlank()) {
            return false;
        }
        try {
            String baseUrl = normalizeBaseUrl(cfg.baseUrl());
            String authHeader = buildAuthHeader(cfg);
            String encodedKey = URLEncoder.encode(issueKey.trim(), StandardCharsets.UTF_8);

            HttpRequest deleteReq = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/rest/api/2/issue/" + encodedKey))
                    .timeout(Duration.ofSeconds(15))
                    .header("Authorization", authHeader)
                    .header("Accept", "application/json")
                    .DELETE()
                    .build();
            HttpResponse<String> delRes = httpClient.send(deleteReq, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (delRes.statusCode() >= 200 && delRes.statusCode() < 300) {
                log.info("Saga compensated Jira issue via DELETE: {}", issueKey);
                return true;
            }

            // Fallback when Jira denies DELETE (403/405): tag with rollback label + comment.
            Map<String, Object> updateBody = Map.of(
                    "update", Map.of("labels", List.of(Map.of("add", "ReqOps-Rollback")))
            );
            sendJson("PUT", baseUrl + "/rest/api/2/issue/" + encodedKey, authHeader, updateBody);
            sendJson("POST", baseUrl + "/rest/api/2/issue/" + encodedKey + "/comment", authHeader,
                    Map.of("body", "[ReqOps 자동 롤백] 후속 단계 실패로 인해 이 이슈는 무효 처리되었습니다."));
            warnings.add("Jira 이슈 " + issueKey + " 삭제 권한이 없어 [ReqOps-Rollback] 라벨과 취소 코멘트로 보상 처리했습니다.");
            return true;
        } catch (Exception e) {
            log.warn("Failed to compensate Jira issue {}: {}", issueKey, e.getMessage());
            warnings.add("Jira 이슈 " + issueKey + " 보상 롤백 실패: " + e.getMessage());
            return false;
        }
    }

    public String buildWikiDescription(String kind, String reqKey, String reqTitle, String issueDisplayId,
                                       String issueTitle, String issueQuote, Map<String, Object> content,
                                       String reqopsWebBaseUrl, Long projectId, Long requirementId) {
        StringBuilder sb = new StringBuilder();
        sb.append("h2. [").append(reqKey).append("] ").append(reqTitle == null ? "" : reqTitle).append("\n");
        sb.append("*개발 이슈*: ").append(issueDisplayId).append(" — ").append(issueTitle).append("\n");
        if (issueQuote != null && !issueQuote.isBlank()) {
            sb.append("{quote}").append(issueQuote).append("{quote}\n");
        }
        if (content != null && !content.isEmpty()) {
            sb.append("\nh3. 산출물 상세 (").append(kind).append(")\n");
            for (Map.Entry<String, Object> entry : content.entrySet()) {
                String k = entry.getKey();
                if ("legacyExtras".equals(k) || "evidence".equals(k) || entry.getValue() == null) {
                    continue;
                }
                Object val = entry.getValue();
                if (val instanceof String text && !text.isBlank()) {
                    if (k.toLowerCase(Locale.ROOT).contains("diagram")) {
                        sb.append("*").append(k).append("*\n{code:mermaid}\n").append(text).append("\n{code}\n");
                    } else {
                        sb.append("*").append(k).append("*: ").append(text).append("\n");
                    }
                } else if (val instanceof List<?> list && !list.isEmpty()) {
                    sb.append("*").append(k).append("*\n");
                    for (Object row : list) {
                        sb.append("# ").append(formatRow(row)).append("\n");
                    }
                }
            }
        }
        if (reqopsWebBaseUrl != null && !reqopsWebBaseUrl.isBlank()) {
            String web = reqopsWebBaseUrl.replaceAll("/+$", "");
            sb.append("\n----\nReqOps 상세 링크: ").append(web)
                    .append("/projects/").append(projectId)
                    .append("/requirements/").append(requirementId).append("/review\n");
        }
        return sb.toString();
    }

    private String formatRow(Object row) {
        if (row instanceof Map<?, ?> map) {
            List<String> parts = new ArrayList<>();
            for (Map.Entry<?, ?> e : map.entrySet()) {
                if (e.getValue() != null && !String.valueOf(e.getValue()).isBlank()) {
                    parts.add(e.getKey() + "=" + e.getValue());
                }
            }
            return String.join(" | ", parts);
        }
        return String.valueOf(row);
    }

    private HttpResponse<String> sendJson(String method, String url, String authHeader, Object body) {
        try {
            String json = objectMapper.writeValueAsString(body);
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(url))
                    .timeout(Duration.ofSeconds(20))
                    .header("Authorization", authHeader)
                    .header("Content-Type", "application/json; charset=UTF-8")
                    .header("Accept", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(json, StandardCharsets.UTF_8))
                    .build();
            return httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new ApiErrors.Conflict("사내 Jira 서버(" + url + ") 호출 실패: " + e.getMessage());
        }
    }

    private String normalizeBaseUrl(String raw) {
        String s = raw == null ? "" : raw.trim().replaceAll("/+$", "");
        if (!s.matches("(?i)^https?://[^/\\s]+.*")) {
            throw new ApiErrors.BadRequest("올바른 사내 Jira 주소(http:// 또는 https://)를 입력해주세요.");
        }
        return s;
    }

    private String buildAuthHeader(JiraAuthConfig cfg) {
        if ("basic".equalsIgnoreCase(cfg.authType())) {
            String user = cfg.username() == null ? "" : cfg.username().trim();
            String pass = cfg.password() == null ? "" : cfg.password();
            if (user.isEmpty() || pass.isEmpty()) {
                throw new ApiErrors.BadRequest("Jira Basic 인증에는 username과 password가 모두 필요합니다.");
            }
            String encoded = Base64.getEncoder().encodeToString((user + ":" + pass).getBytes(StandardCharsets.UTF_8));
            return "Basic " + encoded;
        }
        String token = cfg.token() == null ? "" : cfg.token().trim();
        if (token.isEmpty()) {
            throw new ApiErrors.BadRequest("Jira PAT 인증에는 token이 필요합니다.");
        }
        return "Bearer " + token;
    }

    private Map<String, Object> readMap(String raw) {
        try {
            if (raw == null || raw.isBlank()) return Map.of();
            return objectMapper.readValue(raw, new TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            return Map.of("raw", raw.length() > 400 ? raw.substring(0, 400) : raw);
        }
    }

    private String formatJiraError(int status, String rawBody) {
        Map<String, Object> body = readMap(rawBody);
        List<String> msgs = new ArrayList<>();
        Object errorMessages = body.get("errorMessages");
        if (errorMessages instanceof List<?> list) {
            for (Object item : list) {
                if (item != null && !String.valueOf(item).isBlank()) {
                    msgs.add(String.valueOf(item).trim());
                }
            }
        }
        Object errors = body.get("errors");
        if (errors instanceof Map<?, ?> map) {
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                msgs.add(entry.getKey() + ": " + entry.getValue());
            }
        }
        if (!msgs.isEmpty()) {
            return "Jira 거부 (HTTP " + status + ") — " + String.join(" / ", msgs);
        }
        return "Jira 요청 실패 (HTTP " + status + ")";
    }
}
