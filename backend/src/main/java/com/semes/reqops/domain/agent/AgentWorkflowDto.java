package com.semes.reqops.domain.agent;

import com.semes.reqops.domain.issue.dto.IssueDto;
import com.semes.reqops.domain.jira.dto.JiraDto;
import com.semes.reqops.domain.requirement.dto.RequirementDto;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.util.List;
import java.util.Map;

/**
 * 사내 Agent AI 전용 원스톱 오케스트레이션(Facade) 및 Saga 보상 롤백 DTO 모음.
 */
public final class AgentWorkflowDto {

    private AgentWorkflowDto() {}

    // ── Step 1: 등록 + 동기 AI 검토 ───────────────────────────────────────────

    public record RegisterRequest(
            @NotNull Long userId,
            @Size(max = 50) String reqKey,
            @Size(max = 200) String title,
            @NotBlank String content,
            @Size(max = 100) String requesterDept,
            @Size(max = 50) String requesterName,
            Boolean skipAi,
            Boolean requireAiSuccess,
            Boolean rollbackOnFailure
    ) {}

    public record RegisterResponse(
            boolean ok,
            Long requirementId,
            Long projectId,
            String reqKey,
            String title,
            String state,
            String aiEngine,
            String reviewStatus,
            String inputHash,
            List<String> reviewWarnings,
            int findingCount,
            List<RequirementDto.FindingResponse> findings,
            String nextStep
    ) {}

    // ── Step 2: 검토 완료 + 합의 + 확정 + 이슈 분할 + 선택 산출물 ──────────────

    public record ConsensusInput(
            @Size(max = 40) String method,
            @Size(max = 100) String customerContact,
            /** yyyy-MM-dd (생략 시 오늘 날짜 자동 사용) */
            String agreedOn,
            @Size(max = 2000) String note
    ) {}

    public record DeliverRequest(
            @NotNull Long userId,
            /** 수정된 최종 본문 (생략 시 등록 원문 그대로 유지) */
            String revisedContent,
            String analyzeReason,
            @Valid ConsensusInput consensus,
            @Size(max = 200) String versionTitle,
            /** 직접 지정할 개발 이슈 목록 (생략 또는 비어 있으면 AI 자동 분할 사용) */
            List<@Valid IssueDto.IssueInput> issues,
            /** 생성할 산출물 종류 (voc, functional, nonfunctional, detail-design). 생략 시 4종 전체 */
            List<String> artifactTypes,
            /** true(기본): 각 산출물을 동기 생성해 응답에 바로 포함. false: 플레이스홀더만 생성 */
            Boolean generateArtifacts,
            /** true: 중간 단계 실패 시 해당 요구사항 전체를 Saga 보상 롤백 */
            Boolean rollbackOnFailure
    ) {}

    public record DeliverArtifactItem(
            Long issueId,
            String issueKey,
            String issueDisplayId,
            String issueTitle,
            String type,
            String state,
            String engine,
            Map<String, Object> content
    ) {}

    public record DeliverResponse(
            boolean ok,
            Long requirementId,
            Long projectId,
            String reqKey,
            String title,
            String version,
            String state,
            List<IssueDto.IssueResponse> issues,
            List<DeliverArtifactItem> artifacts,
            List<String> warnings,
            String nextStep
    ) {}

    // ── Step 3: 헤드리스 Jira 발행 + Saga 보상 롤백 ────────────────────────────

    public record JiraAuthConfig(
            @NotBlank String baseUrl,
            /** "pat"(기본) 또는 "basic" */
            String authType,
            /** PAT 인증 시 토큰 (환경변수에서 주입, 스킬에 하드코딩 금지) */
            String token,
            String username,
            String password,
            @NotBlank String projectKey,
            /** 기본 이슈 타입 ID (예: "10001") */
            String defaultIssueTypeId,
            /** 유형별 이슈 타입 ID 맵: dev-issue, voc, functional, nonfunctional, detail-design */
            Map<String, String> issueTypeByKind,
            /** 추가 커스텀 필드 맵 (선택) */
            Map<String, Object> extraFields
    ) {}

    public record PublishJiraRequest(
            @NotNull Long userId,
            @NotNull @Valid JiraAuthConfig jira,
            /** 발행 대상: "dev-issue", "voc", "functional", "nonfunctional", "detail-design" (생략 시 이슈 + 생성된 산출물 전체) */
            List<String> includeKinds,
            /** true: Jira에 실제 생성하지 않고 발행 예정 목록만 미리보기 반환 */
            Boolean dryRun,
            /** true(기본): 발행 중간 실패 시 이미 생성한 Jira 티켓을 즉시 보상 삭제/취소 */
            Boolean rollbackOnFailure,
            /** true: Jira 발행 실패 시 ReqOps 요구사항 DB까지 함께 전체 롤백 */
            Boolean rollbackRequirementOnFailure,
            /** Detail Design 본문에 포함할 ReqOps 웹 주소 (선택, 예: http://localhost:3000) */
            String reqopsWebBaseUrl
    ) {}

    public record PublishedJiraItem(
            String kind,
            Long issueId,
            String issueDisplayId,
            String summary,
            String jiraIssueTypeId,
            String jiraIssueKey,
            String jiraUrl,
            boolean created
    ) {}

    public record PublishJiraResponse(
            boolean ok,
            boolean dryRun,
            Long requirementId,
            String reqKey,
            List<PublishedJiraItem> items,
            boolean rolledBack,
            List<String> compensatedJiraKeys,
            boolean requirementRolledBack,
            List<String> warnings,
            String error
    ) {}

    // ── Step 4: 명시적 Saga 보상 롤백 ─────────────────────────────────────────

    public record RollbackRequest(
            @NotNull Long userId,
            @Valid JiraAuthConfig jira,
            List<String> jiraIssueKeys
    ) {}

    public record RollbackResponse(
            boolean ok,
            Long requirementId,
            Map<String, Integer> deletedRows,
            List<String> compensatedJiraKeys,
            List<String> warnings
    ) {}

    // ── 코드 구현용 통합 컨텍스트 조회 ─────────────────────────────────────────

    public record AgentContextResponse(
            RequirementDto.DetailResponse requirement,
            List<IssueDto.IssueResponse> issues,
            List<DeliverArtifactItem> artifacts,
            List<JiraDto.IssueLinkResponse> jiraLinks
    ) {}
}
