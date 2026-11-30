package com.semes.reqops.domain.jira.service;

import com.fasterxml.jackson.databind.*;
import com.semes.reqops.global.exception.ApiErrors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;

@Component
public class JiraClient {
    private static final List<String> CONFIRM_TRANSITION_KEYWORDS = List.of(
            "확정", "완료", "승인", "done", "approved", "resolved", "closed"
    );

    private final String configuredBase, token;
    private final ObjectMapper mapper;
    private final HttpClient client = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();

    public record RemoteIssue(
            String key,
            String summary,
            String description,
            String statusName,
            List<String> labels,
            String updatedAt,
            String assigneeName
    ) {}

    public JiraClient(
            @Value("${JIRA_BASE_URL:}") String base,
            @Value("${JIRA_API_TOKEN:}") String token,
            ObjectMapper mapper
    ) {
        this.configuredBase = base.isBlank() ? "" : JiraAddress.normalize(base);
        this.token = token;
        this.mapper = mapper;
    }

    private void verifyOrigin(String base) {
        // Only the configured Jira origin can receive the server-side credential.
        if (configuredBase.isBlank() || token.isBlank()) {
            throw new ApiErrors.Conflict("Jira 인증 연결이 아직 설정되지 않았습니다. 프로젝트 등록은 저장되어 있습니다. 관리자에게 Jira 연결 설정을 요청해주세요.");
        }
        if (!JiraAddress.normalize(base).equals(configuredBase)) {
            throw new ApiErrors.Conflict("등록한 Jira 주소가 서버의 인증 연결 주소와 다릅니다. Jira 주소를 확인해주세요.");
        }
    }

    public String create(String base, Map<String, Object> fields) {
        verifyOrigin(base);
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(base + "/rest/api/2/issue"))
                    .timeout(Duration.ofSeconds(30))
                    .header("Authorization", "Bearer " + token)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(Map.of("fields", fields))))
                    .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 401 || response.statusCode() == 403) {
                throw new ApiErrors.Conflict("Jira 인증 또는 이슈 생성 권한을 확인해주세요.");
            }
            if (response.statusCode() != 201) {
                throw new ApiErrors.Conflict("Jira가 이슈 생성을 완료하지 못했습니다. 프로젝트 키, 이슈 유형 ID와 Jira 필수 항목을 확인해주세요. (HTTP " + response.statusCode() + ")");
            }
            String key = mapper.readTree(response.body()).path("key").asText();
            if (!key.matches("[A-Za-z][A-Za-z0-9_]*-[0-9]+")) {
                throw new ApiErrors.Conflict("Jira 응답에서 이슈 번호를 확인하지 못했습니다. 중복 생성하지 않도록 Jira에서 먼저 확인해주세요.");
            }
            return key;
        } catch (ApiErrors.Conflict e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiErrors.Conflict("Jira 요청이 중단되었습니다. 재시도 전에 Jira에서 생성 여부를 확인해주세요.");
        } catch (Exception e) {
            throw new ApiErrors.Conflict("Jira 응답을 확인하지 못했습니다. 사내망 연결을 확인하고, 중복 생성하지 않도록 Jira에서 생성 여부를 먼저 확인해주세요.");
        }
    }

    public RemoteIssue fetch(String base, String issueKey) {
        verifyOrigin(base);
        String encodedKey = URLEncoder.encode(issueKey, StandardCharsets.UTF_8);
        try {
            HttpRequest request = HttpRequest.newBuilder(
                            URI.create(base + "/rest/api/2/issue/" + encodedKey + "?fields=summary,description,status,labels,updated,assignee"))
                    .timeout(Duration.ofSeconds(20))
                    .header("Authorization", "Bearer " + token)
                    .header("Accept", "application/json")
                    .GET()
                    .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 401 || response.statusCode() == 403) {
                throw new ApiErrors.Conflict("Jira 인증 또는 이슈 조회 권한을 확인해주세요.");
            }
            if (response.statusCode() == 404) {
                throw new ApiErrors.Conflict("연결된 Jira 이슈(" + issueKey + ")를 찾을 수 없습니다.");
            }
            if (response.statusCode() != 200) {
                throw new ApiErrors.Conflict("Jira 이슈를 불러오지 못했습니다. (HTTP " + response.statusCode() + ")");
            }
            JsonNode root = mapper.readTree(response.body());
            JsonNode fields = root.path("fields");
            List<String> labels = new ArrayList<>();
            if (fields.path("labels").isArray()) {
                for (JsonNode n : fields.path("labels")) {
                    if (n.isTextual()) labels.add(n.asText());
                }
            }
            String assignee = fields.path("assignee").isMissingNode() || fields.path("assignee").isNull()
                    ? null
                    : fields.path("assignee").path("displayName").asText(fields.path("assignee").path("name").asText(null));
            return new RemoteIssue(
                    root.path("key").asText(issueKey),
                    fields.path("summary").asText(""),
                    fields.path("description").isNull() ? "" : fields.path("description").asText(""),
                    fields.path("status").path("name").asText(""),
                    labels,
                    fields.path("updated").asText(null),
                    assignee
            );
        } catch (ApiErrors.Conflict e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiErrors.Conflict("Jira 조회가 중단되었습니다.");
        } catch (Exception e) {
            throw new ApiErrors.Conflict("사내 Jira에서 최신 이슈 내용을 불러오지 못했습니다. 사내망 연결을 확인해주세요.");
        }
    }

    public void update(String base, String issueKey, Map<String, Object> fields) {
        verifyOrigin(base);
        String encodedKey = URLEncoder.encode(issueKey, StandardCharsets.UTF_8);
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(base + "/rest/api/2/issue/" + encodedKey))
                    .timeout(Duration.ofSeconds(30))
                    .header("Authorization", "Bearer " + token)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .PUT(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(Map.of("fields", fields))))
                    .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 401 || response.statusCode() == 403) {
                throw new ApiErrors.Conflict("Jira 인증 또는 이슈 수정 권한을 확인해주세요.");
            }
            if (response.statusCode() != 204 && response.statusCode() != 200) {
                throw new ApiErrors.Conflict("Jira 이슈 수정에 실패했습니다. (HTTP " + response.statusCode() + ")");
            }
        } catch (ApiErrors.Conflict e) {
            throw e;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiErrors.Conflict("Jira 수정 요청이 중단되었습니다.");
        } catch (Exception e) {
            throw new ApiErrors.Conflict("Jira 이슈를 수정하지 못했습니다. 사내망 연결을 확인해주세요.");
        }
    }

    /**
     * Jira 워크플로에서 확정/완료 계열 전환(transition)이 있으면 실행한다.
     * 사내 워크플로 이름이 다르거나 이미 완료 상태여도 에러로 중단하지 않고 false를 반환한다.
     */
    public boolean transitionConfirmed(String base, String issueKey) {
        verifyOrigin(base);
        String encodedKey = URLEncoder.encode(issueKey, StandardCharsets.UTF_8);
        try {
            HttpRequest listReq = HttpRequest.newBuilder(URI.create(base + "/rest/api/2/issue/" + encodedKey + "/transitions"))
                    .timeout(Duration.ofSeconds(15))
                    .header("Authorization", "Bearer " + token)
                    .header("Accept", "application/json")
                    .GET()
                    .build();
            HttpResponse<String> listRes = client.send(listReq, HttpResponse.BodyHandlers.ofString());
            if (listRes.statusCode() != 200) {
                return false;
            }
            JsonNode transitions = mapper.readTree(listRes.body()).path("transitions");
            if (!transitions.isArray()) {
                return false;
            }
            String matchedId = null;
            for (JsonNode tr : transitions) {
                String name = tr.path("name").asText("").toLowerCase(Locale.ROOT);
                String toName = tr.path("to").path("name").asText("").toLowerCase(Locale.ROOT);
                if (matchesConfirmKeyword(name) || matchesConfirmKeyword(toName)) {
                    matchedId = tr.path("id").asText(null);
                    break;
                }
            }
            if (matchedId == null || matchedId.isBlank()) {
                return false;
            }
            HttpRequest postReq = HttpRequest.newBuilder(URI.create(base + "/rest/api/2/issue/" + encodedKey + "/transitions"))
                    .timeout(Duration.ofSeconds(15))
                    .header("Authorization", "Bearer " + token)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(Map.of("transition", Map.of("id", matchedId)))))
                    .build();
            HttpResponse<String> postRes = client.send(postReq, HttpResponse.BodyHandlers.ofString());
            return postRes.statusCode() == 204 || postRes.statusCode() == 200;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean matchesConfirmKeyword(String value) {
        if (value == null || value.isBlank()) return false;
        for (String kw : CONFIRM_TRANSITION_KEYWORDS) {
            if (value.contains(kw)) return true;
        }
        return false;
    }
}
