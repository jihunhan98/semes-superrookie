package com.semes.reqops.domain.agent;

import com.semes.reqops.domain.agent.AgentWorkflowDto.*;
import com.semes.reqops.domain.artifact.dto.ArtifactDto;
import com.semes.reqops.domain.artifact.service.ArtifactService;
import com.semes.reqops.domain.issue.dto.IssueDto;
import com.semes.reqops.domain.issue.service.DevIssueService;
import com.semes.reqops.domain.jira.service.JiraService;
import com.semes.reqops.domain.knowledge.RequirementReviewRunner;
import com.semes.reqops.domain.requirement.dto.RequirementDto;
import com.semes.reqops.domain.requirement.service.RequirementService;
import com.semes.reqops.domain.workflow.repository.WorkBundleRepository;
import com.semes.reqops.global.ai.AiAnalyzeDto;
import com.semes.reqops.global.exception.ApiErrors;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class AgentWorkflowServiceTest {

    private RequirementDto.DetailResponse detail(Long id, String reqKey, String content, String state,
                                                 String version, String reviewStatus, String inputHash,
                                                 List<RequirementDto.FindingResponse> findings,
                                                 RequirementDto.ConsensusResponse consensus) {
        return new RequirementDto.DetailResponse(
                id, 1L, reqKey, "제목", content, "부서", "담당자",
                state, state, version, 1L, "홍길동", content, "internal",
                reviewStatus == null ? null : new AiAnalyzeDto.ReviewContext(inputHash, "eh", reviewStatus, 0, 0, "gh", 0, List.of()),
                findings, consensus, true, "v1.0.0", List.of(), "2026-12-09 10:00", "2026-12-09 10:00", null
        );
    }

    @Test
    void registerRollsBackWhenRequireAiSuccessFails() {
        var reqService = mock(RequirementService.class);
        var runner = mock(RequirementReviewRunner.class);
        var issueService = mock(DevIssueService.class);
        var artService = mock(ArtifactService.class);
        var jiraService = mock(JiraService.class);
        var bundles = mock(WorkBundleRepository.class);
        var rollback = mock(AgentRollbackService.class);
        var jiraClient = mock(AgentJiraClient.class);
        var jdbc = mock(JdbcTemplate.class);

        when(reqService.create(eq(1L), any())).thenReturn(detail(10L, "REQ-01", "본문", "RECEIVED", null, null, null, List.of(), null));
        when(reqService.detail(1L, 10L, 1L)).thenReturn(detail(10L, "REQ-01", "본문", "RECEIVED", null, "FAILED", "h1", List.of(), null));

        var svc = new AgentWorkflowService(reqService, runner, issueService, artService, jiraService, bundles, rollback, jiraClient, jdbc);

        assertThrows(ApiErrors.Conflict.class, () -> svc.registerAndAnalyze(
                1L, new RegisterRequest(1L, null, "제목", "본문", null, null, false, true, true)
        ));
        verify(rollback).rollbackRequirement(1L, 10L, 1L, null, List.of());
    }

    @Test
    void publishJiraCompensatesAlreadyCreatedIssuesOnPartialFailure() {
        var reqService = mock(RequirementService.class);
        var runner = mock(RequirementReviewRunner.class);
        var issueService = mock(DevIssueService.class);
        var artService = mock(ArtifactService.class);
        var jiraService = mock(JiraService.class);
        var bundles = mock(WorkBundleRepository.class);
        var rollback = mock(AgentRollbackService.class);
        var jiraClient = mock(AgentJiraClient.class);
        var jdbc = mock(JdbcTemplate.class);

        when(reqService.detail(1L, 10L, 1L)).thenReturn(detail(10L, "REQ-01", "본문", "CONFIRMED", "v1.0.0", "USER_REVIEWED", "h1", List.of(), null));
        var iss = new IssueDto.IssueResponse(101L, "I-1", "이슈1", "본문", null, "개선", "범위", null, null, null, null, null, "OPEN", 1L, 0, "홍길동", "2026-12-09");
        when(issueService.list(1L, 10L, 1L)).thenReturn(List.of(iss));
        when(artService.get(1L, 10L, "I-1", "voc", 1L)).thenReturn(new ArtifactDto.ArtifactResponse("voc", "DRAFT", Map.of("requestContent", "요청"), "internal", "2026-12-09"));
        when(artService.get(eq(1L), eq(10L), eq("I-1"), argThat(s -> !"voc".equals(s)), eq(1L)))
                .thenThrow(new ApiErrors.Conflict("없음"));

        when(jiraClient.buildWikiDescription(any(), any(), any(), any(), any(), any(), any(), any(), any(), any())).thenReturn("wiki");
        when(jiraClient.createIssue(any(), any(), contains("DEV-000101"), any(), any()))
                .thenReturn(new AgentJiraClient.CreatedIssue("VCS-101", "https://jira/browse/VCS-101"));
        when(jiraClient.createIssue(any(), any(), contains("[VOC]"), any(), any()))
                .thenThrow(new ApiErrors.Conflict("Jira 거부 (HTTP 400)"));
        when(jiraClient.compensateIssue(any(), eq("VCS-101"), any())).thenReturn(true);

        var svc = new AgentWorkflowService(reqService, runner, issueService, artService, jiraService, bundles, rollback, jiraClient, jdbc);
        var jiraCfg = new JiraAuthConfig("https://jira.internal", "pat", "tok", null, null, "VCS", "10001", Map.of(), Map.of());
        PublishJiraResponse res = svc.publishJira(1L, 10L, new PublishJiraRequest(
                1L, jiraCfg, List.of("dev-issue", "voc"), false, true, false, null));

        assertFalse(res.ok());
        assertTrue(res.rolledBack());
        assertEquals(List.of("VCS-101"), res.compensatedJiraKeys());
        assertFalse(res.requirementRolledBack());
        verify(jiraClient).compensateIssue(eq(jiraCfg), eq("VCS-101"), any());
    }

    @Test
    void deliverOrchestratesConfirmSplitAndSelectedArtifactsSynchronously() {
        var reqService = mock(RequirementService.class);
        var runner = mock(RequirementReviewRunner.class);
        var issueService = mock(DevIssueService.class);
        var artService = mock(ArtifactService.class);
        var jiraService = mock(JiraService.class);
        var bundles = mock(WorkBundleRepository.class);
        var rollback = mock(AgentRollbackService.class);
        var jiraClient = mock(AgentJiraClient.class);
        var jdbc = mock(JdbcTemplate.class);

        var initial = detail(10L, "REQ-01", "원문", "RECEIVED", null, "COMPLETE", "h1", List.of(), null);
        var diffed = detail(10L, "REQ-01", "원문", "REVISING", null, "COMPLETE", "h2", List.of(), null);
        var reviewed = detail(10L, "REQ-01", "원문", "REVISING", null, "USER_REVIEWED", "h2", List.of(), null);
        var agreed = detail(10L, "REQ-01", "원문", "PENDING_CONSENSUS", null, "USER_REVIEWED", "h2", List.of(),
                new RequirementDto.ConsensusResponse(77L, "메일", "김담당", "2026-12-09", "합의", "수정본", "홍길동", "2026-12-09", null));
        var confirmed = detail(10L, "REQ-01", "수정본", "CONFIRMED", "v1.0.0", "USER_REVIEWED", "h2", List.of(), agreed.consensus());

        when(reqService.detail(1L, 10L, 1L)).thenReturn(initial);
        when(reqService.diffAnalyze(eq(1L), eq(10L), any())).thenReturn(diffed);
        when(reqService.completeReview(eq(1L), eq(10L), any())).thenReturn(reviewed);
        when(reqService.recordConsensus(eq(1L), eq(10L), any())).thenReturn(agreed);
        when(reqService.confirm(eq(1L), eq(10L), any())).thenReturn(confirmed);

        when(issueService.preview(eq(1L), eq(10L), any()))
                .thenReturn(new IssueDto.SplitPreviewResponse(List.of(new IssueDto.IssueCandidate("이슈1", "수정본")), "internal"));
        var savedIssue = new IssueDto.IssueResponse(201L, "I-1", "이슈1", "수정본", null, null, null, null, null, null, null, null, "OPEN", 1L, 0, "홍길동", "2026-12-09");
        when(issueService.confirmSplit(eq(1L), eq(10L), any())).thenReturn(List.of(savedIssue));
        when(artService.regenerate(eq(1L), eq(10L), eq("I-1"), eq("voc"), any()))
                .thenReturn(new ArtifactDto.ArtifactResponse("voc", "DRAFT", Map.of("requestContent", "수정본"), "internal", "2026-12-09"));
        when(bundles.findFirstByRequirementIdAndCurrentOrderByRevisionNoDesc(10L, 1)).thenReturn(Optional.empty());

        var svc = new AgentWorkflowService(reqService, runner, issueService, artService, jiraService, bundles, rollback, jiraClient, jdbc);
        DeliverResponse res = svc.deliver(1L, 10L, new DeliverRequest(
                1L, "수정본", null, new ConsensusInput("메일", "김담당", "2026-12-09", "합의"),
                "초기 확정", null, List.of("voc"), true, true
        ));

        assertTrue(res.ok());
        assertEquals("v1.0.0", res.version());
        assertEquals(1, res.issues().size());
        assertEquals(1, res.artifacts().size());
        assertEquals("voc", res.artifacts().get(0).type());
        verify(artService).ensurePlaceholders(201L, 1L, List.of("voc"));
    }
}
