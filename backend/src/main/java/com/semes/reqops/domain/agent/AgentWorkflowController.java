package com.semes.reqops.domain.agent;

import com.semes.reqops.domain.agent.AgentWorkflowDto.*;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * 사내 Agent AI 전용 원스톱 오케스트레이션 REST 컨트롤러 (/api/agent).
 *
 * <p>표준 3단계 시퀀스:
 * <ol>
 *   <li>{@code POST /api/agent/projects/{projectId}/requirements/register} — 등록 + 동기 AI 누락 검토</li>
 *   <li>{@code POST /api/agent/projects/{projectId}/requirements/{requirementId}/deliver} — 확정 + 이슈 분할 + 선택 산출물 동기 생성</li>
 *   <li>{@code POST /api/agent/projects/{projectId}/requirements/{requirementId}/publish-jira} — 헤드리스 Jira 발행 (+ 실패 시 자동 Saga 보상 롤백)</li>
 * </ol>
 * 중간 실패 또는 사용자 취소 시 {@code POST/DELETE .../rollback} 으로 DB 및 외부 Jira 티켓을 일괄 보상 롤백한다.
 */
@RestController
@RequestMapping("/api/agent")
@RequiredArgsConstructor
public class AgentWorkflowController {

    private final AgentWorkflowService workflowService;
    private final AgentRollbackService rollbackService;

    @GetMapping("/health")
    public Map<String, Object> health() {
        return workflowService.health();
    }

    @PostMapping("/projects/{projectId}/requirements/register")
    @ResponseStatus(HttpStatus.CREATED)
    public RegisterResponse register(@PathVariable Long projectId,
                                     @Valid @RequestBody RegisterRequest request) {
        return workflowService.registerAndAnalyze(projectId, request);
    }

    @PostMapping("/projects/{projectId}/requirements/{requirementId}/deliver")
    public DeliverResponse deliver(@PathVariable Long projectId,
                                   @PathVariable Long requirementId,
                                   @Valid @RequestBody DeliverRequest request) {
        return workflowService.deliver(projectId, requirementId, request);
    }

    @PostMapping("/projects/{projectId}/requirements/{requirementId}/publish-jira")
    public PublishJiraResponse publishJira(@PathVariable Long projectId,
                                           @PathVariable Long requirementId,
                                           @Valid @RequestBody PublishJiraRequest request) {
        return workflowService.publishJira(projectId, requirementId, request);
    }

    @PostMapping("/projects/{projectId}/requirements/{requirementId}/rollback")
    public RollbackResponse rollbackPost(@PathVariable Long projectId,
                                         @PathVariable Long requirementId,
                                         @Valid @RequestBody RollbackRequest request) {
        return rollbackService.rollbackRequirement(
                projectId, requirementId, request.userId(), request.jira(), request.jiraIssueKeys());
    }

    @DeleteMapping("/projects/{projectId}/requirements/{requirementId}/rollback")
    public RollbackResponse rollbackDelete(@PathVariable Long projectId,
                                           @PathVariable Long requirementId,
                                           @RequestParam Long userId) {
        return rollbackService.rollbackRequirement(projectId, requirementId, userId, null, List.of());
    }

    @GetMapping("/projects/{projectId}/requirements/{requirementId}/context")
    public AgentContextResponse context(@PathVariable Long projectId,
                                        @PathVariable Long requirementId,
                                        @RequestParam Long userId) {
        return workflowService.getContext(projectId, requirementId, userId);
    }
}
