package com.semes.reqops.domain.agent;

import com.semes.reqops.domain.agent.AgentWorkflowDto.*;
import com.semes.reqops.domain.artifact.dto.ArtifactDto;
import com.semes.reqops.domain.artifact.entity.ArtifactType;
import com.semes.reqops.domain.artifact.service.ArtifactService;
import com.semes.reqops.domain.issue.dto.IssueDto;
import com.semes.reqops.domain.issue.service.DevIssueService;
import com.semes.reqops.domain.jira.dto.JiraDto;
import com.semes.reqops.domain.jira.service.JiraService;
import com.semes.reqops.domain.knowledge.RequirementReviewRunner;
import com.semes.reqops.domain.requirement.dto.RequirementDto;
import com.semes.reqops.domain.requirement.service.RequirementService;
import com.semes.reqops.domain.workflow.repository.WorkBundleRepository;
import com.semes.reqops.global.exception.ApiErrors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.net.HttpURLConnection;
import java.net.URI;
import java.time.LocalDate;
import java.util.*;

/**
 * 사내 Agent AI 전용 원스톱 오케스트레이션(Facade) 서비스.
 *
 * <p>웹 UI용 12단계 미세 API를 Agent가 직접 조립하다가 inputHash/revision/폴링 오류를 겪지 않도록,
 * 서버 내부에서 <b>1) 등록+동기분석 → 2) 확정+이슈분할+선택산출물 → 3) 헤드리스 Jira 발행 → 4) Saga 보상 롤백</b>을
 * 3~4개의 거친 단위 API로 묶어 제공한다.
 *
 * <p>주의: 각 하위 서비스 호출은 자체 짧은 DB 트랜잭션을 사용하며(Oracle 3분 락 방지),
 * 중간 실패 시 {@link AgentRollbackService}의 Saga 보상 트랜잭션으로 외부 Jira와 DB를 일괄 원복한다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AgentWorkflowService {

    private static final List<String> ALL_ARTIFACT_SLUGS = List.of("voc", "functional", "nonfunctional", "detail-design");

    private final RequirementService requirementService;
    private final RequirementReviewRunner reviewRunner;
    private final DevIssueService devIssueService;
    private final ArtifactService artifactService;
    private final JiraService jiraService;
    private final WorkBundleRepository workBundleRepository;
    private final AgentRollbackService rollbackService;
    private final AgentJiraClient jiraClient;
    private final JdbcTemplate jdbcTemplate;

    @Value("${app.ai.base-url:http://localhost:8001}")
    private String aiBaseUrl;

    public Map<String, Object> health() {
        boolean dbUp = checkDb();
        boolean aiUp = checkAi();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", dbUp ? "UP" : "DEGRADED");
        result.put("db", dbUp ? "UP" : "DOWN");
        result.put("ai", aiUp ? "UP" : "DOWN");
        return result;
    }

    /** Step 1: 요구사항 등록 + 동기 AI 누락/상충 분석 (폴링 불필요). */
    public RegisterResponse registerAndAnalyze(Long projectId, RegisterRequest req) {
        boolean skipAi = Boolean.TRUE.equals(req.skipAi());
        boolean requireAiSuccess = Boolean.TRUE.equals(req.requireAiSuccess());
        boolean rollbackOnFailure = req.rollbackOnFailure() == null || Boolean.TRUE.equals(req.rollbackOnFailure());

        RequirementDto.DetailResponse created = requirementService.create(
                projectId,
                new RequirementDto.CreateRequest(
                        req.userId(), req.reqKey(), req.title(), req.content(),
                        req.requesterDept(), req.requesterName()
                )
        );

        Long reqId = created.id();
        try {
            if (!skipAi) {
                reviewRunner.run(projectId, reqId, created.content(), null, null, false);
            }
            RequirementDto.DetailResponse detail = requirementService.detail(projectId, reqId, req.userId());
            var ctx = detail.reviewContext();
            String reviewStatus = ctx == null ? (skipAi ? "SKIPPED" : "PENDING") : ctx.status();
            List<String> warnings = ctx == null || ctx.reviewWarnings() == null ? List.of() : ctx.reviewWarnings();

            if (requireAiSuccess && ("FAILED".equals(reviewStatus) || "unavailable".equals(detail.aiEngine()))) {
                throw new ApiErrors.Conflict("AI 분석을 완료하지 못했습니다. (reviewStatus=" + reviewStatus + ")");
            }

            List<RequirementDto.FindingResponse> findings = detail.findings() == null ? List.of() : detail.findings();
            String nextStep = findings.isEmpty()
                    ? "추가 누락이 발견되지 않았습니다. 사용자 확인 후 Step 2 (POST /api/agent/projects/" + projectId + "/requirements/" + reqId + "/deliver)를 호출하세요."
                    : "검출된 " + findings.size() + "건의 누락·모호성을 사용자에게 요약 보고하고(특히 needsInput=true 안전 수치는 질문 필수), 수정본으로 Step 2 (/deliver)를 호출하세요.";

            return new RegisterResponse(
                    true, detail.id(), detail.projectId(), detail.reqKey(), detail.title(),
                    detail.state(), detail.aiEngine(), reviewStatus,
                    ctx == null ? null : ctx.inputHash(), warnings,
                    findings.size(), findings, nextStep
            );
        } catch (RuntimeException ex) {
            if (rollbackOnFailure) {
                log.warn("Step 1 registerAndAnalyze failed for reqId={}; triggering Saga rollback: {}", reqId, ex.getMessage());
                safeRollback(projectId, reqId, req.userId(), null, List.of());
            }
            throw ex;
        }
    }

    /** Step 2: 검토 완료 + (변경 시 합의) + 확정 + 개발이슈 분할 + 선택 산출물 동기 생성. */
    public DeliverResponse deliver(Long projectId, Long requirementId, DeliverRequest req) {
        boolean generateArtifacts = req.generateArtifacts() == null || Boolean.TRUE.equals(req.generateArtifacts());
        boolean rollbackOnFailure = Boolean.TRUE.equals(req.rollbackOnFailure());
        List<String> warnings = new ArrayList<>();

        try {
            RequirementDto.DetailResponse detail = requirementService.detail(projectId, requirementId, req.userId());
            String originalContent = detail.content();
            String targetContent = (req.revisedContent() == null || req.revisedContent().isBlank())
                    ? originalContent
                    : req.revisedContent();

            if (targetContent.contains("⟦") || targetContent.contains("⟧")) {
                throw new ApiErrors.Conflict("본문에 미입력 마커(⟦...⟧)가 남아 있습니다. 사용자에게 기준값을 확인해 채운 뒤 다시 호출해주세요.");
            }

            boolean contentChanged = !normalizeLines(originalContent).equals(normalizeLines(targetContent));

            // 1. Ensure an up-to-date AI review exists for targetContent.
            if (contentChanged) {
                detail = requirementService.diffAnalyze(
                        projectId, requirementId,
                        new RequirementDto.DiffAnalyzeRequest(req.userId(), targetContent, req.analyzeReason())
                );
            } else if (detail.reviewContext() == null || List.of("FAILED", "PARTIAL").contains(detail.reviewContext().status())) {
                reviewRunner.run(projectId, requirementId, targetContent, null, null, false);
                detail = requirementService.detail(projectId, requirementId, req.userId());
            }

            // 2. Complete review unless already USER_REVIEWED for this exact content.
            var ctx = detail.reviewContext();
            if (ctx == null) {
                throw new ApiErrors.Conflict("AI 검토 컨텍스트를 생성하지 못했습니다.");
            }
            if (!"USER_REVIEWED".equals(ctx.status())) {
                List<RequirementDto.ProposalDecision> decisions = (detail.findings() == null ? List.<RequirementDto.FindingResponse>of() : detail.findings())
                        .stream()
                        .filter(f -> "OPEN".equals(f.resolutionState()) || "KEPT".equals(f.resolutionState()))
                        .map(f -> new RequirementDto.ProposalDecision(
                                f.id(), "EXCLUDE", null, null,
                                contentChanged ? "수정된 최종 본문에 반영 완료" : "원본 고객 요구사항 유지"
                        ))
                        .toList();
                detail = requirementService.completeReview(
                        projectId, requirementId,
                        new RequirementDto.CompleteReviewRequest(
                                req.userId(), ctx.inputHash(), targetContent, true, decisions
                        )
                );
            }

            // 3. Record consensus if content changed (required by backend confirm rule).
            Long consensusId = null;
            if (contentChanged) {
                ConsensusInput cIn = req.consensus();
                String method = (cIn != null && cIn.method() != null && !cIn.method().isBlank()) ? cIn.method().trim() : "화상회의";
                String contact = (cIn != null && cIn.customerContact() != null && !cIn.customerContact().isBlank()) ? cIn.customerContact().trim() : "고객 담당자 확인";
                String agreedOn = (cIn != null && cIn.agreedOn() != null && !cIn.agreedOn().isBlank()) ? cIn.agreedOn().trim() : LocalDate.now().toString();
                String note = (cIn != null && cIn.note() != null && !cIn.note().isBlank()) ? cIn.note().trim() : "Agent 검토 및 사용자 승인 후 확정";

                detail = requirementService.recordConsensus(
                        projectId, requirementId,
                        new RequirementDto.ConsensusRequest(req.userId(), method, contact, agreedOn, note, targetContent)
                );
                if (detail.consensus() != null) {
                    consensusId = detail.consensus().id();
                }
            }

            // 4. Confirm requirement (assigns Semver v1.0.0 etc. and initializes WorkBundle).
            detail = requirementService.confirm(
                    projectId, requirementId,
                    new RequirementDto.ConfirmRequest(
                            req.userId(), targetContent, req.versionTitle(), consensusId, null, List.of()
                    )
            );

            // 5. Resolve dev issues (user-supplied or AI split preview with safe fallback).
            List<IssueDto.IssueInput> issueInputs = resolveIssueInputs(projectId, requirementId, req.userId(), detail, req.issues(), warnings);
            List<String> selectedSlugs = normalizeArtifactTypes(req.artifactTypes());

            List<IssueDto.IssueResponse> confirmedIssues = devIssueService.confirmSplit(
                    projectId, requirementId,
                    new IssueDto.ConfirmSplitRequest(req.userId(), issueInputs, selectedSlugs)
            );

            // 6. Ensure placeholders & synchronously generate selected artifacts (zero polling).
            List<DeliverArtifactItem> generatedArtifacts = new ArrayList<>();
            for (IssueDto.IssueResponse issue : confirmedIssues) {
                artifactService.ensurePlaceholders(issue.id(), req.userId(), selectedSlugs);
                if (generateArtifacts) {
                    for (String slug : selectedSlugs) {
                        try {
                            ArtifactDto.ArtifactResponse art = artifactService.regenerate(
                                    projectId, requirementId, issue.issueKey(), slug,
                                    new ArtifactDto.RegenerateRequest(req.userId(), null)
                            );
                            generatedArtifacts.add(new DeliverArtifactItem(
                                    issue.id(), issue.issueKey(), issue.displayId(), issue.title(),
                                    art.type(), art.state(), art.engine(), art.content()
                            ));
                        } catch (Exception artErr) {
                            if (rollbackOnFailure) {
                                throw new ApiErrors.Conflict("산출물(" + slug + ") 생성 실패: " + artErr.getMessage());
                            }
                            warnings.add(issue.displayId() + " [" + slug + "] 생성 실패: " + artErr.getMessage());
                        }
                    }
                }
            }

            // Mark bundle as REVIEW ready once synchronous artifact generation completes.
            workBundleRepository.findFirstByRequirementIdAndCurrentOrderByRevisionNoDesc(requirementId, 1)
                    .ifPresent(bundle -> {
                        bundle.generating();
                        bundle.review();
                        workBundleRepository.save(bundle);
                    });

            String nextStep = "확정(" + detail.version() + "), 개발이슈 " + confirmedIssues.size() + "건, 산출물 "
                    + generatedArtifacts.size() + "건이 준비되었습니다. Jira 발행은 Step 3 (POST /api/agent/projects/"
                    + projectId + "/requirements/" + requirementId + "/publish-jira, 먼저 dryRun=true 권장)을 호출하세요.";

            return new DeliverResponse(
                    true, detail.id(), detail.projectId(), detail.reqKey(), detail.title(),
                    detail.version(), detail.state(), confirmedIssues, generatedArtifacts, warnings, nextStep
            );
        } catch (RuntimeException ex) {
            if (rollbackOnFailure) {
                log.warn("Step 2 deliver failed for reqId={}; triggering Saga rollback: {}", requirementId, ex.getMessage());
                safeRollback(projectId, requirementId, req.userId(), null, List.of());
            }
            throw ex;
        }
    }

    /** Step 3: 헤드리스 사내 Jira 발행 + 중간 실패 시 자동 Saga 보상 롤백. */
    public PublishJiraResponse publishJira(Long projectId, Long requirementId, PublishJiraRequest req) {
        boolean dryRun = Boolean.TRUE.equals(req.dryRun());
        boolean rollbackOnFailure = req.rollbackOnFailure() == null || Boolean.TRUE.equals(req.rollbackOnFailure());
        boolean rollbackReqOnFailure = Boolean.TRUE.equals(req.rollbackRequirementOnFailure());

        RequirementDto.DetailResponse detail = requirementService.detail(projectId, requirementId, req.userId());
        List<IssueDto.IssueResponse> issues = devIssueService.list(projectId, requirementId, req.userId());
        if (issues.isEmpty()) {
            throw new ApiErrors.Conflict("발행할 개발 이슈가 없습니다. 먼저 Step 2 (/deliver)로 이슈를 도출해주세요.");
        }

        Set<String> includeKinds = resolveIncludeKinds(req.includeKinds());
        JiraAuthConfig jiraCfg = req.jira();
        List<String> warnings = new ArrayList<>();

        // Build deterministic publish plan before touching Jira.
        record PlanRow(String kind, Long issueId, String issueDisplayId, String summary,
                       String issueTypeId, String description) {}
        List<PlanRow> plan = new ArrayList<>();

        for (IssueDto.IssueResponse issue : issues) {
            if (includeKinds.contains("dev-issue")) {
                Map<String, Object> issueFields = new LinkedHashMap<>();
                if (issue.symptom() != null) issueFields.put("현상", issue.symptom());
                if (issue.improvementReq() != null) issueFields.put("개선 요구 및 완료 기준", issue.improvementReq());
                if (issue.changeScope() != null) issueFields.put("변경 범위", issue.changeScope());
                if (issue.constraintsNote() != null) issueFields.put("제약 사항", issue.constraintsNote());
                if (issue.beforeState() != null) issueFields.put("변경 전", issue.beforeState());
                if (issue.afterState() != null) issueFields.put("변경 후", issue.afterState());
                plan.add(new PlanRow(
                        "dev-issue", issue.id(), issue.displayId(),
                        "[" + detail.reqKey() + "][" + issue.displayId() + "] " + issue.title(),
                        resolveJiraIssueTypeId(jiraCfg, "dev-issue"),
                        jiraClient.buildWikiDescription("dev-issue", detail.reqKey(), detail.title(),
                                issue.displayId(), issue.title(), issue.quote(), issueFields,
                                req.reqopsWebBaseUrl(), projectId, requirementId)
                ));
            }
            for (String slug : ALL_ARTIFACT_SLUGS) {
                if (!includeKinds.contains(slug)) continue;
                try {
                    ArtifactDto.ArtifactResponse art = artifactService.get(
                            projectId, requirementId, issue.issueKey(), slug, req.userId());
                    plan.add(new PlanRow(
                            slug, issue.id(), issue.displayId(),
                            "[" + detail.reqKey() + "][" + slug.toUpperCase(Locale.ROOT) + "] " + issue.title(),
                            resolveJiraIssueTypeId(jiraCfg, slug),
                            jiraClient.buildWikiDescription(slug, detail.reqKey(), detail.title(),
                                    issue.displayId(), issue.title(), issue.quote(), art.content(),
                                    req.reqopsWebBaseUrl(), projectId, requirementId)
                    ));
                } catch (Exception ignored) {
                    // Artifact not generated for this issue (selective generation) -> skip cleanly.
                }
            }
        }

        if (plan.isEmpty()) {
            throw new ApiErrors.Conflict("발행 조건(includeKinds)에 해당하는 개발 이슈 또는 산출물이 없습니다.");
        }

        if (dryRun) {
            List<PublishedJiraItem> preview = plan.stream()
                    .map(row -> new PublishedJiraItem(row.kind(), row.issueId(), row.issueDisplayId(),
                            row.summary(), row.issueTypeId(), null, null, false))
                    .toList();
            return new PublishJiraResponse(true, true, requirementId, detail.reqKey(),
                    preview, false, List.of(), false, warnings, null);
        }

        List<PublishedJiraItem> published = new ArrayList<>();
        List<String> createdKeys = new ArrayList<>();
        try {
            for (PlanRow row : plan) {
                AgentJiraClient.CreatedIssue created = jiraClient.createIssue(
                        jiraCfg, row.issueTypeId(), row.summary(), row.description(), jiraCfg.extraFields());
                createdKeys.add(created.key());
                published.add(new PublishedJiraItem(
                        row.kind(), row.issueId(), row.issueDisplayId(), row.summary(),
                        row.issueTypeId(), created.key(), created.url(), true
                ));
            }
            return new PublishJiraResponse(true, false, requirementId, detail.reqKey(),
                    published, false, List.of(), false, warnings, null);
        } catch (Exception ex) {
            log.warn("Step 3 publishJira failed after {} created issues: {}", createdKeys.size(), ex.getMessage());
            List<String> compensatedKeys = new ArrayList<>();
            boolean reqRolledBack = false;
            if (rollbackOnFailure) {
                if (rollbackReqOnFailure) {
                    RollbackResponse rb = rollbackService.rollbackRequirement(
                            projectId, requirementId, req.userId(), jiraCfg, createdKeys);
                    compensatedKeys.addAll(rb.compensatedJiraKeys());
                    warnings.addAll(rb.warnings());
                    reqRolledBack = true;
                } else {
                    List<String> reversed = new ArrayList<>(createdKeys);
                    Collections.reverse(reversed);
                    for (String key : reversed) {
                        if (jiraClient.compensateIssue(jiraCfg, key, warnings)) {
                            compensatedKeys.add(key);
                        }
                    }
                }
            }
            return new PublishJiraResponse(
                    false, false, requirementId, detail.reqKey(),
                    published, rollbackOnFailure, compensatedKeys, reqRolledBack, warnings, ex.getMessage()
            );
        }
    }

    /** 코드 구현용 통합 컨텍스트 1회 조회 (요구사항 + 이슈 + 모든 산출물 + Jira 링크). */
    public AgentContextResponse getContext(Long projectId, Long requirementId, Long userId) {
        RequirementDto.DetailResponse detail = requirementService.detail(projectId, requirementId, userId);
        List<IssueDto.IssueResponse> issues = devIssueService.list(projectId, requirementId, userId);
        List<DeliverArtifactItem> artifacts = new ArrayList<>();
        for (IssueDto.IssueResponse issue : issues) {
            for (String slug : ALL_ARTIFACT_SLUGS) {
                try {
                    ArtifactDto.ArtifactResponse art = artifactService.get(
                            projectId, requirementId, issue.issueKey(), slug, userId);
                    artifacts.add(new DeliverArtifactItem(
                            issue.id(), issue.issueKey(), issue.displayId(), issue.title(),
                            art.type(), art.state(), art.engine(), art.content()
                    ));
                } catch (Exception ignored) {
                    // Not generated for this issue.
                }
            }
        }
        List<JiraDto.IssueLinkResponse> links = jiraService.issueLinks(projectId, requirementId, userId);
        return new AgentContextResponse(detail, issues, artifacts, links);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private List<IssueDto.IssueInput> resolveIssueInputs(Long projectId, Long requirementId, Long userId,
                                                         RequirementDto.DetailResponse detail,
                                                         List<IssueDto.IssueInput> supplied,
                                                         List<String> warnings) {
        if (supplied != null && !supplied.isEmpty()) {
            return supplied;
        }
        String fullContent = detail.content();
        List<IssueDto.IssueInput> out = new ArrayList<>();
        Set<String> usedQuotes = new HashSet<>();
        try {
            IssueDto.SplitPreviewResponse preview = devIssueService.preview(
                    projectId, requirementId, new IssueDto.SplitPreviewRequest(userId, null));
            for (IssueDto.IssueCandidate c : preview.issues() == null ? List.<IssueDto.IssueCandidate>of() : preview.issues()) {
                if (c.title() == null || c.title().isBlank() || c.quote() == null || c.quote().isBlank()) continue;
                String q = c.quote().trim();
                if (!fullContent.contains(q) || !usedQuotes.add(q)) continue;
                out.add(new IssueDto.IssueInput(null, c.title().trim(), q, null, null, null, null, null, null, null));
            }
        } catch (Exception e) {
            warnings.add("AI 자동 이슈 분할 실패로 전체 요구사항 1개 이슈로 폴백했습니다: " + e.getMessage());
        }
        if (out.isEmpty()) {
            String fallbackQuote = fullContent.length() > 3900 ? fullContent.substring(0, 3900) : fullContent;
            String fallbackTitle = (detail.title() == null || detail.title().isBlank()) ? detail.reqKey() : detail.title();
            out.add(new IssueDto.IssueInput(null, fallbackTitle, fallbackQuote, null, null, null, null, null, null, null));
        }
        return out;
    }

    private List<String> normalizeArtifactTypes(List<String> requested) {
        if (requested == null || requested.isEmpty()) {
            return ALL_ARTIFACT_SLUGS;
        }
        List<String> out = new ArrayList<>();
        for (String raw : requested) {
            if (raw == null || raw.isBlank()) continue;
            ArtifactType parsed = ArtifactType.fromSlug(raw.trim().toLowerCase(Locale.ROOT));
            if (!out.contains(parsed.slug())) {
                out.add(parsed.slug());
            }
        }
        return out.isEmpty() ? ALL_ARTIFACT_SLUGS : out;
    }

    private Set<String> resolveIncludeKinds(List<String> includeKinds) {
        if (includeKinds == null || includeKinds.isEmpty()) {
            return Set.of("dev-issue", "voc", "functional", "nonfunctional", "detail-design");
        }
        Set<String> set = new LinkedHashSet<>();
        for (String k : includeKinds) {
            if (k != null && !k.isBlank()) {
                set.add(k.trim().toLowerCase(Locale.ROOT));
            }
        }
        return set;
    }

    private String resolveJiraIssueTypeId(JiraAuthConfig cfg, String kind) {
        if (cfg.issueTypeByKind() != null) {
            String mapped = cfg.issueTypeByKind().get(kind);
            if (mapped != null && !mapped.isBlank()) {
                return mapped.trim();
            }
        }
        return cfg.defaultIssueTypeId();
    }

    private void safeRollback(Long projectId, Long requirementId, Long userId,
                              JiraAuthConfig jira, List<String> jiraKeys) {
        try {
            rollbackService.rollbackRequirement(projectId, requirementId, userId, jira, jiraKeys);
        } catch (Exception rbErr) {
            log.error("Saga rollback failed for reqId={}: {}", requirementId, rbErr.getMessage(), rbErr);
        }
    }

    private String normalizeLines(String value) {
        return value == null ? "" : value.replace("\r\n", "\n").replace('\r', '\n');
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
