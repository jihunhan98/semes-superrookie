package com.semes.reqops.domain.agent;

import com.semes.reqops.domain.agent.AgentWorkflowDto.JiraAuthConfig;
import com.semes.reqops.domain.agent.AgentWorkflowDto.RollbackResponse;
import com.semes.reqops.domain.project.repository.MembershipRepository;
import com.semes.reqops.domain.requirement.repository.RequirementRepository;
import com.semes.reqops.global.exception.ApiErrors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

/**
 * Saga 보상 트랜잭션(Compensation) 기반 요구사항 전체 롤백 서비스.
 *
 * <p>중간 단계(AI 분석·이슈 분할·산출물 생성·Jira 발행) 실패 시,
 * 이미 생성된 외부 Jira 티켓과 Oracle DB 하위 25개 테이블 데이터를 FK 역순으로 깔끔히 정리한다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AgentRollbackService {

    private final JdbcTemplate jdbcTemplate;
    private final MembershipRepository membershipRepository;
    private final RequirementRepository requirementRepository;
    private final AgentJiraClient jiraClient;

    /**
     * 외부 Jira 보상 후, 별도 트랜잭션(REQUIRES_NEW)으로 Oracle DB의 요구사항 및 모든 하위 데이터를 일괄 삭제한다.
     *
     * <p>REQUIRES_NEW를 사용하는 이유: 상위 워크플로우가 예외로 롤백 마킹되어 있더라도 보상 삭제가 독립적으로 커밋되어야 한다.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public RollbackResponse rollbackRequirement(Long projectId, Long requirementId, Long userId,
                                                JiraAuthConfig jira, List<String> jiraIssueKeys) {
        membershipRepository.findByUserIdAndProjectId(userId, projectId)
                .orElseThrow(ApiErrors.NotProjectMember::new);

        List<String> warnings = new ArrayList<>();
        List<String> compensatedKeys = new ArrayList<>();

        // 1. External Jira compensation first (reverse order of creation).
        if (jira != null && jiraIssueKeys != null && !jiraIssueKeys.isEmpty()) {
            List<String> reversed = new ArrayList<>(jiraIssueKeys);
            Collections.reverse(reversed);
            for (String key : reversed) {
                if (jiraClient.compensateIssue(jira, key, warnings)) {
                    compensatedKeys.add(key);
                }
            }
        }

        // Verify requirement belongs to this project if it still exists.
        var existing = requirementRepository.findById(requirementId);
        if (existing.isPresent() && !existing.get().getProjectId().equals(projectId)) {
            throw new ApiErrors.RequirementNotFound(requirementId);
        }

        Map<String, Integer> deleted = new LinkedHashMap<>();
        if (existing.isPresent()) {
            // 2. Oracle FK-safe bottom-up cascade delete across all baseline + V002~V009 child tables.
            deleteStep(deleted, warnings, "evidence_links",
                    "DELETE FROM evidence_links WHERE target_id IN (SELECT id FROM dev_issue_artifacts WHERE dev_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?))",
                    requirementId);
            deleteStep(deleted, warnings, "knowledge_entries",
                    "DELETE FROM knowledge_entries WHERE source_type = 'REQUIREMENT' AND source_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "user_decisions",
                    "DELETE FROM user_decisions WHERE review_item_id IN (SELECT id FROM review_items WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "review_items",
                    "DELETE FROM review_items WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_impact_reads",
                    "DELETE FROM requirement_impact_reads WHERE event_id IN (SELECT id FROM requirement_impact_events WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_impact_events",
                    "DELETE FROM requirement_impact_events WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "clarification_questions",
                    "DELETE FROM clarification_questions WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_refinements",
                    "DELETE FROM requirement_refinements WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "project_term_usages",
                    "DELETE FROM project_term_usages WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "jira_issue_links",
                    "DELETE FROM jira_issue_links WHERE dev_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "artifact_revisions",
                    "DELETE FROM artifact_revisions WHERE artifact_id IN (SELECT id FROM dev_issue_artifacts WHERE dev_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?))",
                    requirementId);
            deleteStep(deleted, warnings, "dev_issue_artifacts",
                    "DELETE FROM dev_issue_artifacts WHERE dev_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "issue_revisions",
                    "DELETE FROM issue_revisions WHERE issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "issue_lineage",
                    "DELETE FROM issue_lineage WHERE source_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?) OR target_issue_id IN (SELECT id FROM dev_issues WHERE requirement_id = ?)",
                    requirementId, requirementId);
            deleteStep(deleted, warnings, "dev_issues",
                    "DELETE FROM dev_issues WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "ai_tasks",
                    "DELETE FROM ai_tasks WHERE job_id IN (SELECT id FROM ai_jobs WHERE requirement_id = ?)",
                    requirementId);
            deleteStep(deleted, warnings, "ai_jobs",
                    "DELETE FROM ai_jobs WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "work_bundles",
                    "DELETE FROM work_bundles WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "req_working_copies",
                    "DELETE FROM req_working_copies WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "req_state_events",
                    "DELETE FROM req_state_events WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "req_attachments",
                    "DELETE FROM req_attachments WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_versions",
                    "DELETE FROM requirement_versions WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_consensus",
                    "DELETE FROM requirement_consensus WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_findings",
                    "DELETE FROM requirement_findings WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirement_ai_drafts",
                    "DELETE FROM requirement_ai_drafts WHERE requirement_id = ?",
                    requirementId);
            deleteStep(deleted, warnings, "requirements",
                    "DELETE FROM requirements WHERE id = ?",
                    requirementId);
            log.info("Saga rollback completed for projectId={} requirementId={} deletedTables={}",
                    projectId, requirementId, deleted.size());
        } else {
            warnings.add("요구사항 ID " + requirementId + "는 이미 DB에 존재하지 않습니다.");
        }

        return new RollbackResponse(true, requirementId, deleted, compensatedKeys, warnings);
    }

    private void deleteStep(Map<String, Integer> deleted, List<String> warnings,
                            String tableName, String sql, Object... args) {
        try {
            int count = jdbcTemplate.update(sql, args);
            if (count > 0) {
                deleted.put(tableName, count);
            }
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "" : e.getMessage();
            // Optional migration tables may not exist in lightweight/H2 test schemas.
            if (msg.contains("ORA-00942") || msg.toLowerCase(Locale.ROOT).contains("not found")) {
                log.debug("Skipping optional table {} during rollback", tableName);
            } else {
                warnings.add(tableName + " 정리 중 경고: " + msg);
                throw e;
            }
        }
    }
}
