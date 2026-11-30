package com.semes.reqops.domain.jira.dto;

import jakarta.validation.constraints.*;
import java.util.List;

public final class JiraDto {
    private JiraDto() {}

    public record TargetInput(
            @NotNull Long userId,
            @NotBlank @Size(max = 512) String baseUrl,
            @NotBlank @Size(max = 100) String jiraProjectKey,
            @NotBlank @Size(max = 200) String displayName,
            @Pattern(regexp = "[0-9]*") @Size(max = 40) String issueTypeId,
            Long expectedRevision
    ) {}

    public record TargetResponse(
            Long id,
            String baseUrl,
            String jiraProjectKey,
            String displayName,
            String issueTypeId,
            long revision
    ) {}

    public record OpenRequest(@NotNull Long userId, @NotNull Long targetId) {}

    public record IssueLinkResponse(
            Long targetId,
            Long devIssueId,
            String jiraIssueKey,
            String url,
            boolean created
    ) {}

    /** Jira-First 안 A: 프로젝트 내 전체 개발 이슈의 Jira 링크 일괄 조회·동기화·확정 DTO */
    public record DiffLine(String kind, String text) {}

    public record SyncResult(
            Long targetId,
            Long devIssueId,
            String jiraIssueKey,
            String url,
            String remoteSummary,
            String remoteStatus,
            String remoteUpdatedAt,
            String remoteAssignee,
            List<String> remoteLabels,
            String localDescription,
            String remoteDescription,
            boolean modifiedInJira,
            List<DiffLine> diffLines
    ) {}

    public record PushConfirmRequest(
            @NotNull Long userId,
            @NotNull Long targetId,
            boolean syncDescription
    ) {}

    public record PushConfirmResponse(
            Long targetId,
            Long devIssueId,
            String jiraIssueKey,
            String url,
            boolean labelsUpdated,
            boolean transitioned,
            String remoteStatus
    ) {}
}
