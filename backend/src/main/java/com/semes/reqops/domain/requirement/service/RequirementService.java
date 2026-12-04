package com.semes.reqops.domain.requirement.service;

import com.semes.reqops.domain.project.entity.Membership;
import com.semes.reqops.domain.project.repository.MembershipRepository;
import com.semes.reqops.domain.requirement.dto.RequirementDto.CompareResponse;
import com.semes.reqops.domain.requirement.dto.RequirementDto.ConfirmRequest;
import com.semes.reqops.domain.requirement.dto.RequirementDto.ConsensusRequest;
import com.semes.reqops.domain.requirement.dto.RequirementDto.ConsensusResponse;
import com.semes.reqops.domain.requirement.dto.RequirementDto.CreateRequest;
import com.semes.reqops.domain.requirement.dto.RequirementDto.DiffAnalyzeRequest;
import com.semes.reqops.domain.requirement.dto.RequirementDto.DetailResponse;
import com.semes.reqops.domain.requirement.dto.RequirementDto.DiffRow;
import com.semes.reqops.domain.requirement.dto.RequirementDto.FindingResponse;
import com.semes.reqops.domain.requirement.dto.RequirementDto.SummaryResponse;
import com.semes.reqops.domain.requirement.dto.RequirementDto.VersionResponse;
import com.semes.reqops.domain.requirement.entity.Requirement;
import com.semes.reqops.domain.requirement.entity.RequirementAiDraft;
import com.semes.reqops.domain.requirement.entity.RequirementConsensus;
import com.semes.reqops.domain.requirement.entity.RequirementFinding;
import com.semes.reqops.domain.requirement.entity.RequirementVersion;
import com.semes.reqops.domain.requirement.repository.RequirementAiDraftRepository;
import com.semes.reqops.domain.requirement.repository.RequirementConsensusRepository;
import com.semes.reqops.domain.requirement.repository.RequirementFindingRepository;
import com.semes.reqops.domain.requirement.repository.RequirementRepository;
import com.semes.reqops.domain.requirement.repository.RequirementVersionRepository;
import com.semes.reqops.domain.review.entity.ReviewItem;
import com.semes.reqops.domain.review.entity.UserDecision;
import com.semes.reqops.domain.review.repository.ReviewItemRepository;
import com.semes.reqops.domain.review.repository.UserDecisionRepository;
import com.semes.reqops.domain.user.entity.User;
import com.semes.reqops.domain.user.repository.UserRepository;
import com.semes.reqops.global.ai.AiAnalyzeDto;
import com.semes.reqops.global.ai.AiClient;
import com.semes.reqops.global.exception.ApiErrors;
import com.semes.reqops.domain.workflow.service.BundleService;
import com.semes.reqops.domain.job.service.AiJobService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.HexFormat;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class RequirementService {

    private static final DateTimeFormatter TS = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final DateTimeFormatter D = DateTimeFormatter.ofPattern("yyyy-MM-dd");

    /** 최초 확정 버전. 이후 수정은 patch 만 올린다(1.0.1, 1.0.2 …). */
    private static final String FIRST_VERSION = "1.0.0";

    private final RequirementRepository requirementRepository;
    private final RequirementFindingRepository findingRepository;
    private final RequirementAiDraftRepository aiDraftRepository;
    private final RequirementConsensusRepository consensusRepository;
    private final RequirementVersionRepository versionRepository;
    private final MembershipRepository membershipRepository;
    private final UserRepository userRepository;
    private final AiClient aiClient;
    private final ReviewAnalysisStore reviewStore;
    private final com.semes.reqops.domain.knowledge.RequirementReviewRunner reviewRunner;
    private final com.semes.reqops.domain.knowledge.GlossaryService glossaryService;
    private final com.semes.reqops.domain.knowledge.ClarificationStore clarificationStore;
    private final BundleService bundleService;
    private final AiJobService aiJobService;
    private final com.semes.reqops.domain.workflow.service.WorkflowReadService workflowRead;
    private final ReviewItemRepository reviewItemRepository;
    private final UserDecisionRepository userDecisionRepository;

    /**
     * 요구사항 최초 등록.
     *
     * <p>저장과 <b>AI 초기 검토를 같은 요청 안에서</b> 끝낸다. 그래서 프론트는 이 호출이
     * 끝날 때까지 로딩을 보여주고, 응답이 오면 AI 참고 의견까지 이미 준비된 상태가 된다.
     * AI가 죽어 있으면 검출 0건으로 진행된다({@link AiClient} 참고) — 등록 자체는 막지 않는다.
     */
    @Transactional
    public DetailResponse create(Long projectId, CreateRequest req) {
        requireMember(projectId, req.userId());

        String resolvedReqKey = (req.reqKey() == null || req.reqKey().isBlank())
                ? nextAutoReqKey(projectId)
                : req.reqKey().trim();

        if (requirementRepository.existsByProjectIdAndReqKey(projectId, resolvedReqKey)) {
            throw new ApiErrors.DuplicateReqKey(resolvedReqKey);
        }

        String resolvedTitle = (req.title() == null || req.title().isBlank())
                ? resolvedReqKey
                : req.title().trim();

        Requirement requirement = new Requirement(
                projectId, resolvedReqKey, resolvedTitle, req.content(),
                req.requesterDept(), req.requesterName(), req.userId());
        requirementRepository.save(requirement);

        aiDraftRepository.save(new RequirementAiDraft(requirement.getId(), req.content(), "unavailable"));
        aiJobService.enqueueAnalysis(projectId, requirement.getId(), req.userId(), req.content());

        return detail(projectId, requirement.getId(), req.userId());
    }

    private String nextAutoReqKey(Long projectId) {
        List<Requirement> existing = requirementRepository.findByProjectIdOrderByCreatedAtDesc(projectId);
        int maxNum = 0;
        java.util.regex.Pattern pattern = java.util.regex.Pattern.compile("^REQ-(\\d+)$", java.util.regex.Pattern.CASE_INSENSITIVE);
        for (Requirement item : existing) {
            if (item.getReqKey() == null) continue;
            java.util.regex.Matcher matcher = pattern.matcher(item.getReqKey().trim());
            if (matcher.matches()) {
                try {
                    maxNum = Math.max(maxNum, Integer.parseInt(matcher.group(1)));
                } catch (NumberFormatException ignored) {
                }
            }
        }
        int next = maxNum + 1;
        String candidate = String.format("REQ-%02d", next);
        while (requirementRepository.existsByProjectIdAndReqKey(projectId, candidate)) {
            next += 1;
            candidate = String.format("REQ-%02d", next);
        }
        return candidate;
    }

    /** 프로젝트의 요구사항 목록. 화면 1의 플랫 리스트. */
    @Transactional(readOnly = true)
    public List<SummaryResponse> list(Long projectId, Long userId) {
        requireMember(projectId, userId);

        List<Requirement> requirements = requirementRepository.findByProjectIdOrderByCreatedAtDesc(projectId);
        Map<Long, String> names = userNames(requirements.stream().map(Requirement::getAssigneeId).toList());

        var workflow = workflowRead.load(requirements);
        return requirements.stream()
                .map(r -> new SummaryResponse(
                        r.getId(),
                        r.getReqKey(),
                        r.getTitle(),
                        r.getContent(),
                        r.getState().name(),
                        r.getState().label(),
                        r.getVersion(),
                        r.getAssigneeId(),
                        names.get(r.getAssigneeId()),
                        (int) findingRepository.findByRequirementIdOrderByIdAsc(r.getId()).stream()
                            .filter(f -> "OPEN".equals(f.getResolutionState()) && ReviewFindingTypes.normalize(f.getFindingType()) != null).count(),
                        r.getUpdatedAt() == null ? null : r.getUpdatedAt().format(TS), workflow.get(r.getId()).progress()))
                .toList();
    }

    /** 요구사항 상세 — AI 검토 결과와 draft 를 함께 내려준다. */
    @Transactional(readOnly = true)
    public DetailResponse detail(Long projectId, Long requirementId, Long userId) {
        requireMember(projectId, userId);
        Requirement r = findInProject(projectId, requirementId);

        List<FindingResponse> findings = findingRepository.findByRequirementIdOrderByIdAsc(requirementId).stream()
                .filter(f -> "OPEN".equals(f.getResolutionState()) || "KEPT".equals(f.getResolutionState()))
                .filter(f -> ReviewFindingTypes.normalize(f.getFindingType()) != null)
                .map(reviewStore::response)
                .toList();

        // draft 가 없으면(=AI 미가동으로 저장 안 됨) 원문을 그대로 쓴다.
        RequirementAiDraft aiDraft = aiDraftRepository
                .findFirstByRequirementIdOrderByIdDesc(requirementId).orElse(null);
        String draft = aiDraft == null ? r.getContent() : aiDraft.getDraftContent();
        String engine = aiDraft == null ? "unavailable" : aiDraft.getEngine();

        String assigneeName = r.getAssigneeId() == null ? null
                : userRepository.findById(r.getAssigneeId()).map(User::getName).orElse(null);

        List<RequirementVersion> versionEntities =
                versionRepository.findByRequirementIdOrderByIdDesc(requirementId);
        RequirementVersion lastVersion = versionEntities.isEmpty() ? null : versionEntities.get(0);
        List<VersionResponse> versions = toVersionResponses(versionEntities);

        ConsensusResponse consensus = consensusRepository
                .findFirstByRequirementIdOrderByIdDesc(requirementId)
                .map(c -> toConsensusResponse(c, versionEntities))
                .orElse(null);

        // The registered/current confirmed body already represents the customer's
        // agreement. Only changes to that body need a new consensus record.
        boolean canConfirm = normalizeLines(draft).equals(normalizeLines(r.getContent()))
                || (consensus != null && isUnusedConsensus(consensus.id(), lastVersion));

        return new DetailResponse(
                r.getId(), r.getProjectId(), r.getReqKey(), r.getTitle(), r.getContent(),
                r.getRequesterDept(), r.getRequesterName(),
                r.getState().name(), r.getState().label(), r.getVersion(),
                r.getAssigneeId(), assigneeName,
                draft,
                engine,
                reviewStore.context(aiDraft),
                findings,
                consensus,
                canConfirm,
                nextVersionOf(requirementId),
                versions,
                r.getCreatedAt() == null ? null : r.getCreatedAt().format(TS),
                r.getUpdatedAt() == null ? null : r.getUpdatedAt().format(TS), workflowRead.load(List.of(r)).get(r.getId()).progress());
    }

    /**
     * 요구사항 수정 화면의 AI 검토 — 현재 저장된 본문(등록 원문 또는 확정본) 대비
     * <b>바뀐 부분과 수정 사유만</b> 본다. 최초 확정도 이 경로를 그대로 탄다 —
     * 등록 원문 자체가 이미 "다시 확정에 쓸 기준 본문"이기 때문에, 굳이 전체를
     * 다시 훑는 별도 경로를 두지 않는다.
     *
     * <p>이미 확정된 요구사항이면, 고객과 합의된 나머지 문장은 다시 건드리지 않는다.
     * 결과는 매번 기존 검출을 지우고 새로 저장한다 — 화면이 언제나 "가장 최근 검토
     * 결과"만 보여주도록.
     *
     * <p>본문 자체는 아직 저장하지 않는다. 확정 단계에서 최종 문장을 받아 반영한다.
     */
    @Transactional
    public DetailResponse diffAnalyze(Long projectId, Long requirementId, DiffAnalyzeRequest req) {
        requireMember(projectId, req.userId());
        Requirement r = findInProject(projectId, requirementId);

        // Lock before analysis so simultaneous edits cannot publish stale review results.
        requirementRepository.findLockedById(requirementId).orElseThrow();
        // 과거 확정에서 수용 근거가 연결된 finding은 감사 이력으로 보존한다.
        // 현재 분석의 미해결 항목만 교체해야 review_items FK와 사용자 결정이 유지된다.
        reviewRunner.run(projectId, requirementId, req.content(), r.getContent(), req.reason(), false);

        // 목록에서 "지금 손대는 중"으로 보이게 한다. 버전은 재확정 전까지 그대로.
        r.startRevision();
        requirementRepository.save(r);

        return detail(projectId, requirementId, req.userId());
    }

    /**
     * 고객 합의 기록 — 확정의 전제 조건.
     *
     * <p>AI 의견이 합리적이어도 그것만으로는 확정할 수 없다. 이 기록이 남아야 확정
     * 버튼이 열린다. 합의할 때마다 새 행을 쌓고, 확정은 항상 마지막 행을 근거로 삼는다.
     */
    @Transactional
    public DetailResponse recordConsensus(Long projectId, Long requirementId, ConsensusRequest req) {
        requireMember(projectId, req.userId());
        Requirement r = findInProject(projectId, requirementId);

        consensusRepository.save(new RequirementConsensus(
                requirementId, req.method().trim(), req.customerContact().trim(),
                parseDate(req.agreedOn()), blankToNull(req.note()),
                req.agreedContent(), req.userId()));

        // 합의까지 끝났으니 "고객 합의 대기"로 올린다. 확정은 아직 별도 단계.
        r.markPendingConsensus();
        requirementRepository.save(r);

        return detail(projectId, requirementId, req.userId());
    }

    /**
     * 확정 — 합의된 본문을 확정본으로 삼고 버전을 부여한다. 최초 확정과 재확정 공통.
     *
     * <p>등록·기존 확정 본문을 그대로 유지하면 합의를 다시 입력하지 않는다.
     * 본문을 변경한 경우에는 미사용 합의와 합의 당시 본문의 일치를 확인한다.
     */
    @Transactional
    public DetailResponse confirm(Long projectId, Long requirementId, ConfirmRequest req) {
        requireMember(projectId, req.userId());
        Requirement r = findInProject(projectId, requirementId);
        r = requirementRepository.findLockedById(requirementId).orElseThrow();
        if (req.content().contains("⟦") || req.content().contains("⟧")) {
            throw new ApiErrors.Conflict("본문에 입력이 필요한 항목이 남아 있습니다. 표시된 값을 채워주세요.");
        }
        RequirementAiDraft latestReview = aiDraftRepository.findFirstByRequirementIdOrderByIdDesc(requirementId).orElse(null);
        AiAnalyzeDto.ReviewContext context = reviewStore.context(latestReview);
        if (context == null || !ReviewAnalysisStore.hash(req.content()).equals(context.inputHash())) {
            throw new ApiErrors.Conflict("현재 본문으로 AI 재검토를 먼저 실행해주세요.");
        }
        if (!reviewStore.existingHash(reviewStore.existing(projectId, requirementId)).equals(context.existingHash())) {
            throw new ApiErrors.Conflict("다른 요구사항이 변경되었습니다. 최신 내용으로 다시 검토해주세요.");
        }
        if (context.glossaryHash() == null || !context.glossaryHash().equals(glossaryService.hash(glossaryService.forAnalysis(projectId)))) {
            throw new ApiErrors.Conflict("용어사전이 변경되었거나 아직 참고하지 않은 검토입니다. 최신 용어로 다시 검토해주세요.");
        }
        if ("FAILED".equals(context.status()) || "PARTIAL".equals(context.status())) {
            throw new ApiErrors.Conflict("검토가 완료되지 않았습니다. AI 재검토를 다시 실행해주세요.");
        }

        if (!"USER_REVIEWED".equals(context.status())) {
            throw new ApiErrors.Conflict("AI 변경 제안의 적용·직접 수정·제외 결정을 저장한 뒤 확정해주세요.");
        }

        boolean contentChanged = !normalizeLines(r.getContent()).equals(normalizeLines(req.content()));
        RequirementVersion lastVersion = versionRepository
                .findFirstByRequirementIdOrderByIdDesc(requirementId).orElse(null);
        RequirementConsensus consensus = null;
        if (contentChanged) {
            consensus = req.consensusId() == null
                    ? consensusRepository.findFirstByRequirementIdOrderByIdDesc(requirementId)
                        .orElseThrow(ApiErrors.ConsensusRequired::new)
                    : consensusRepository.findById(req.consensusId())
                        .filter(c -> c.getRequirementId().equals(requirementId))
                        .orElseThrow(ApiErrors.ConsensusRequired::new);
            if (!isUnusedConsensus(consensus.getId(), lastVersion)) {
                throw new ApiErrors.ConsensusRequired();
            }
            if (!normalizeLines(consensus.getAgreedContent()).equals(normalizeLines(req.content()))) {
                throw new ApiErrors.Conflict("합의 당시 본문과 확정하려는 본문이 다릅니다. 변경된 본문으로 다시 합의해주세요.");
            }
        }

        List<RequirementFinding> openBlocking = findingRepository.findByRequirementIdOrderByIdAsc(requirementId).stream()
                .filter(f -> ReviewFindingTypes.normalize(f.getFindingType()) != null && "BLOCKING".equals(f.getSeverity()) && List.of("OPEN", "KEPT").contains(f.getResolutionState())).toList();
        String decisionReason = blankToNull(req.blockingDecisionReason());
        if (!contentChanged && decisionReason == null) {
            // Record the explicit decision to retain the previously agreed body;
            // do not invent a meeting, contact, date, or new customer agreement.
            decisionReason = "등록·기존 확정 본문을 변경하지 않고 유지했습니다.";
        }
        Map<Long, String> reasons = req.decisions() == null ? Map.of() : req.decisions().stream()
            .filter(d -> "ACCEPT_WITH_REASON".equals(d.action()) && blankToNull(d.reason()) != null)
            .collect(Collectors.toMap(com.semes.reqops.domain.requirement.dto.RequirementDto.FindingDecision::findingId,
                com.semes.reqops.domain.requirement.dto.RequirementDto.FindingDecision::reason, (a, b) -> b));
        if (openBlocking.stream().anyMatch(f -> !reasons.containsKey(f.getId())) && decisionReason == null) {
            throw new ApiErrors.Conflict(
                    "필수 확인 항목이 남아 있습니다. 본문을 수정해 다시 검토하거나 고객 결정 근거를 기록해주세요.");
        }
        for (RequirementFinding finding : openBlocking) {
            finding.acceptWithReason();
            findingRepository.save(finding);
            String sourceJson = "{\"targetSpan\":\"" + jsonEscape(finding.getTargetSpan())
                    + "\",\"inputHash\":\"" + jsonEscape(finding.getInputHash()) + "\"}";
            ReviewItem item = reviewItemRepository.save(new ReviewItem(
                    requirementId, finding.getId(), finding.getFindingType(), finding.getReason(), sourceJson,
                    sha256(requirementId + ":" + finding.getId() + ":" + finding.getInputHash())));
            item.accept();
            reviewItemRepository.save(item);
            userDecisionRepository.save(new UserDecision(
                    item.getId(), "ACCEPT_WITH_REASON", req.content(), reasons.getOrDefault(finding.getId(), decisionReason), req.userId()));
        }

        // Reopening or retrying an unchanged confirmed requirement must preserve
        // its version, bundle, saved issues, artifacts, and Jira connections.
        if (!contentChanged && lastVersion != null) {
            r.confirm(req.content(), lastVersion.getVersion());
            requirementRepository.save(r);
            return detail(projectId, requirementId, req.userId());
        }

        String version = nextVersionOf(requirementId);
        String title = blankToNull(req.title()) == null
                ? (contentChanged ? "최초 확정" : "등록 본문 그대로 확정") : req.title().trim();

        r.confirm(req.content(), version);
        requirementRepository.save(r);

        RequirementVersion savedVersion = versionRepository.save(new RequirementVersion(
                requirementId, version, title, req.content(), consensus == null ? null : consensus.getId(), req.userId()));
        bundleService.start(requirementId, savedVersion.getId(), req.userId());

        return detail(projectId, requirementId, req.userId());
    }

    @Transactional
    public DetailResponse completeReview(Long projectId, Long requirementId,
            com.semes.reqops.domain.requirement.dto.RequirementDto.CompleteReviewRequest req) {
        requireMember(projectId,req.userId());
        Requirement r=findInProject(projectId,requirementId);
        requirementRepository.findLockedById(requirementId).orElseThrow();
        var latest=aiDraftRepository.findFirstByRequirementIdOrderByIdDesc(requirementId).orElse(null);
        var context=reviewStore.context(latest);
        if(context==null || latest==null || !context.inputHash().equals(req.inputHash()))
            throw new ApiErrors.Conflict("AI 검토 결과가 변경되었습니다. 새 결과를 확인해주세요.");
        if(List.of("FAILED","PARTIAL").contains(context.status()))
            throw new ApiErrors.Conflict("AI 분석을 완료하지 못했습니다. 다시 분석해주세요.");
        if(!context.existingHash().equals(reviewStore.existingHash(reviewStore.existing(projectId,requirementId)))
                || !Objects.equals(context.glossaryHash(),glossaryService.hash(glossaryService.forAnalysis(projectId))))
            throw new ApiErrors.Conflict("다른 요구사항이나 용어가 변경되었습니다. 다시 분석해주세요.");
        var active=findingRepository.findByRequirementIdOrderByIdAsc(requirementId).stream()
            .filter(f->List.of("OPEN","KEPT").contains(f.getResolutionState())).toList();
        if(active.stream().anyMatch(f->!Objects.equals(f.getInputHash(),context.inputHash())))
            throw new ApiErrors.Conflict("이전 분석 항목이 섞여 있습니다. 다시 분석해주세요.");
        var choices=ProposalReview.validate(latest.getDraftContent(),req.content(),req.manualContent(),active,
                req.decisions(),f->reviewStore.response(f).proposals());
        for(var f:active) {
            var d=choices.get(f.getId());
            // Excluded confirmed conflicts still require the customer's explicit reason at confirmation.
            if("EXCLUDE".equals(d.action()) && "BLOCKING".equals(f.getSeverity())) f.keepOriginal();
            else f.resolve();
            findingRepository.save(f);
            ReviewItem item=reviewItemRepository.save(new ReviewItem(requirementId,f.getId(),f.getFindingType(),
                f.getReason(),reviewStore.json(Map.of("targetSpan",f.getTargetSpan(),"analysisInputHash",req.inputHash())),
                sha256(requirementId+":"+f.getId()+":proposal:"+UUID.randomUUID())));
            Map<String,Object> audit=new LinkedHashMap<>();audit.put("decision",d);audit.put("finalContent",req.content());
            audit.put("manualContent",req.manualContent());
            userDecisionRepository.save(new UserDecision(item.getId(),d.action(),reviewStore.json(audit),d.reason(),req.userId()));
        }
        var reviewed=new RequirementAiDraft(requirementId,req.content(),latest.getEngine());
        reviewed.setReviewData(reviewStore.json(new AiAnalyzeDto.ReviewContext(ReviewAnalysisStore.hash(req.content()),
            context.existingHash(),"USER_REVIEWED",context.comparedCount(),context.totalCount(),context.glossaryHash(),context.newTermCount())));
        aiDraftRepository.saveAndFlush(reviewed);
        clarificationStore.reconcile(requirementId,req.content(),List.of(),"USER_REVIEWED",0,"COMPLETE",context.glossaryHash());
        return detail(projectId,requirementId,req.userId());
    }

    @Transactional
    public DetailResponse decide(Long projectId, Long requirementId, Long findingId,
            com.semes.reqops.domain.requirement.dto.RequirementDto.DecisionRequest req) {
        requireMember(projectId, req.userId());
        findInProject(projectId, requirementId);
        requirementRepository.findLockedById(requirementId).orElseThrow();
        RequirementFinding f = findingRepository.findById(findingId)
            .filter(item -> item.getRequirementId().equals(requirementId))
            .orElseThrow(() -> new ApiErrors.Conflict("검토 항목을 찾지 못했습니다."));
        if (ReviewFindingTypes.normalize(f.getFindingType()) == null) {
            throw new ApiErrors.Conflict("더 이상 사용하는 검출 항목이 아닙니다. 다시 검토해주세요.");
        }
        if (!List.of("KEEP", "APPLY", "UNDO").contains(req.action())) throw new ApiErrors.Conflict("지원하지 않는 검토 결정입니다.");
        if (!"OPEN".equals(f.getResolutionState()) && !"KEPT".equals(f.getResolutionState())) {
            throw new ApiErrors.Conflict("이전 검토의 제안입니다. 현재 검토 항목을 사용해주세요.");
        }
        RequirementAiDraft latest = aiDraftRepository.findFirstByRequirementIdOrderByIdDesc(requirementId).orElse(null);
        AiAnalyzeDto.ReviewContext latestContext = reviewStore.context(latest);
        if (latestContext == null || !java.util.Objects.equals(latestContext.inputHash(), f.getInputHash())) {
            throw new ApiErrors.Conflict("검토 기준이 변경되었습니다. 다시 검토해주세요.");
        }
        if ("KEEP".equals(req.action())) {
            if (!ReviewAnalysisStore.hash(req.content()).equals(f.getInputHash())) {
                throw new ApiErrors.Conflict("본문이 변경되었습니다. 다시 검토한 뒤 원문 유지를 선택해주세요.");
            }
            f.keepOriginal();
            findingRepository.save(f);
        } else {
            List<AiAnalyzeDto.Proposal> proposals = reviewStore.response(f).proposals();
            if (req.proposalIndex() == null || req.proposalIndex() < 0 || req.proposalIndex() >= proposals.size()
                || req.start() == null || req.end() == null || req.start() < 0 || req.end() < req.start()
                || req.end() > req.content().length() || req.resultContent() == null) {
                throw new ApiErrors.Conflict("적용 위치 또는 제안을 확인할 수 없습니다.");
            }
            AiAnalyzeDto.Proposal p = proposals.get(req.proposalIndex());
            String before = p.before(), after = p.after();
            if ("INSERT_BEFORE".equals(p.operation())) after = p.after() + "\n";
            if ("INSERT_AFTER".equals(p.operation())) after = "\n" + p.after();
            int start = req.start(), end = req.end();
            if ("UNDO".equals(req.action())) {
                before = "REPLACE".equals(p.operation()) || "DELETE".equals(p.operation()) ? p.before() : "";
                if ("DELETE".equals(p.operation())) after = "";
                String swap = before; before = after; after = swap;
            } else {
                if (!req.content().substring(start, end).equals(before)) throw new ApiErrors.Conflict("대상 문장이 바뀌었습니다.");
                if ("INSERT_BEFORE".equals(p.operation())) end = start;
                if ("INSERT_AFTER".equals(p.operation())) start = end;
                if ("DELETE".equals(p.operation())) after = "";
                before = req.content().substring(start, end);
            }
            String expected = req.content().substring(0, start) + after + req.content().substring(end);
            if (!req.content().substring(start, end).equals(before) || !expected.equals(req.resultContent())) {
                throw new ApiErrors.Conflict("선택한 제안과 변경된 본문이 일치하지 않습니다.");
            }
        }
        ReviewItem item = reviewItemRepository.save(new ReviewItem(requirementId, f.getId(), f.getFindingType(),
            f.getReason(), reviewStore.json(Map.of("targetSpan", f.getTargetSpan())),
            sha256(requirementId + ":" + f.getId() + ":" + req.action() + ":" + UUID.randomUUID())));
        userDecisionRepository.save(new UserDecision(item.getId(), req.action(), reviewStore.json(req), blankToNull(req.reason()), req.userId()));

        return detail(projectId, requirementId, req.userId());
    }

    /**
     * 두 버전 비교 — 화면 6의 split diff.
     *
     * <p>base/head 를 생략하면 "직전 버전 ↔ 최신 버전"을 기본으로 본다. 확정이 한 번
     * 뿐이면 비교할 이전 버전이 없으므로 base 를 빈 문자열로 두고 전부 추가로 보여준다.
     */
    @Transactional(readOnly = true)
    public CompareResponse compare(Long projectId, Long requirementId, Long userId,
                                   String baseVersion, String headVersion) {
        requireMember(projectId, userId);
        findInProject(projectId, requirementId);

        // 오래된 것부터 — 기본값(직전 ↔ 최신)을 고르기 쉽게.
        List<RequirementVersion> all = new ArrayList<>(
                versionRepository.findByRequirementIdOrderByIdDesc(requirementId));
        Collections.reverse(all);

        if (all.isEmpty()) {
            throw new ApiErrors.VersionNotFound("확정 이력이 없습니다");
        }

        RequirementVersion head = pickVersion(all, headVersion, all.get(all.size() - 1));
        RequirementVersion base = baseVersion == null || baseVersion.isBlank()
                ? previousOf(all, head)
                : pickVersion(all, baseVersion, null);

        String baseText = base == null ? "" : base.getContent();
        List<DiffRow> rows = LineDiff.rows(baseText, head.getContent());

        int added = (int) rows.stream().filter(r -> r.headText() != null && !"ctx".equals(r.type())).count();
        int removed = (int) rows.stream().filter(r -> r.baseText() != null && !"ctx".equals(r.type())).count();

        return new CompareResponse(
                base == null ? null : base.getVersion(),
                head.getVersion(),
                head.getTitle(),
                userName(head.getConfirmedBy()),
                head.getCreatedAt() == null ? null : head.getCreatedAt().format(TS),
                added, removed, rows);
    }

    /** 보류 — 고객 협의가 더 필요할 때. 나중에 이어서 확정할 수 있다. */
    @Transactional
    public DetailResponse hold(Long projectId, Long requirementId, Long userId) {
        requireMember(projectId, userId);
        Requirement r = findInProject(projectId, requirementId);
        r.hold();
        requirementRepository.save(r);
        return detail(projectId, requirementId, userId);
    }

    // ── 내부 구현 ────────────────────────────────────────────────

    /**
     * 이 합의 기록이 아직 확정에 쓰이지 않았는지.
     *
     * <p>확정 한 번은 합의 한 건을 "소비"한다. 같은 합의로 두 번 확정하면 두 번째
     * 버전은 근거 없이 올라간 셈이 되므로, 마지막 버전이 근거로 삼은 합의보다 뒤에
     * 기록된 합의가 있을 때만 확정을 연다.
     */
    private boolean isUnusedConsensus(Long consensusId, RequirementVersion lastVersion) {
        if (lastVersion == null) {
            return true;   // 아직 확정한 적이 없다 — 최초 확정
        }
        Long used = lastVersion.getConsensusId();
        return used == null || consensusId > used;
    }

    private String normalizeLines(String value) {
        return value == null ? "" : value.replace("\r\n", "\n").replace('\r', '\n');
    }

    /**
     * 버전 이력 응답 — 각 줄에 MAJOR/MINOR/PATCH 를 붙인다.
     *
     * <p>이력은 최신순으로 들어오므로, 바로 다음 원소(=한 단계 이전 버전)와 비교한다.
     */
    private List<VersionResponse> toVersionResponses(List<RequirementVersion> newestFirst) {
        List<VersionResponse> out = new ArrayList<>();
        for (int i = 0; i < newestFirst.size(); i++) {
            RequirementVersion v = newestFirst.get(i);
            RequirementVersion prev = i + 1 < newestFirst.size() ? newestFirst.get(i + 1) : null;
            out.add(new VersionResponse(
                    v.getId(), v.getVersion(), v.getTitle(), v.getContent(),
                    kindOf(prev == null ? null : prev.getVersion(), v.getVersion()),
                    userName(v.getConfirmedBy()),
                    v.getCreatedAt() == null ? null : v.getCreatedAt().format(TS)));
        }
        return out;
    }

    /**
     * 두 버전을 비교해 어느 자리가 올랐는지 판정한다.
     *
     * <p>첫 확정(이전 버전 없음)은 MINOR 로 본다 — 문구를 다듬은 게 아니라 해석을
     * 처음 확정한 것이기 때문.
     */
    private String kindOf(String prev, String cur) {
        if (prev == null) {
            return "MINOR";
        }
        String[] p = prev.split("\\.");
        String[] c = cur.split("\\.");
        if (p.length != 3 || c.length != 3) {
            return "PATCH";
        }
        if (!p[0].equals(c[0])) {
            return "MAJOR";
        }
        if (!p[1].equals(c[1])) {
            return "MINOR";
        }
        return "PATCH";
    }

    /** 이력에서 특정 버전을 찾는다. 없으면 fallback, fallback 도 없으면 404. */
    private RequirementVersion pickVersion(List<RequirementVersion> all, String version,
                                           RequirementVersion fallback) {
        if (version != null && !version.isBlank()) {
            for (RequirementVersion v : all) {
                if (v.getVersion().equals(version.trim())) {
                    return v;
                }
            }
            if (fallback == null) {
                throw new ApiErrors.VersionNotFound(version);
            }
        }
        if (fallback == null) {
            throw new ApiErrors.VersionNotFound(version);
        }
        return fallback;
    }

    /** 이력에서 head 바로 앞 버전. head 가 첫 버전이면 null. */
    private RequirementVersion previousOf(List<RequirementVersion> oldestFirst, RequirementVersion head) {
        int idx = oldestFirst.indexOf(head);
        return idx > 0 ? oldestFirst.get(idx - 1) : null;
    }

    /** versions 에서 이 합의로 확정된 버전을 찾는다. 없으면 아직 확정에 안 쓰인 것이다. */
    private ConsensusResponse toConsensusResponse(RequirementConsensus c, List<RequirementVersion> versions) {
        String usedForVersion = versions.stream()
                .filter(v -> c.getId().equals(v.getConsensusId()))
                .map(RequirementVersion::getVersion)
                .findFirst()
                .orElse(null);
        return new ConsensusResponse(
                c.getId(), c.getMethod(), c.getCustomerContact(),
                c.getAgreedOn() == null ? null : c.getAgreedOn().format(D),
                c.getNote(), c.getAgreedContent(),
                userName(c.getRecordedBy()),
                c.getCreatedAt() == null ? null : c.getCreatedAt().format(TS),
                usedForVersion);
    }

    /**
     * 다음에 부여될 버전.
     *
     * <p>확정 이력이 없으면 1.0.0, 있으면 patch 를 하나 올린다. 지금은 확정본 수정이
     * 아직 없어 실질적으로 항상 1.0.0 이지만, 화면이 "확정 시 v?" 를 미리 보여줘야 해서
     * 조회 시점에도 계산해 내려준다.
     */
    private String nextVersionOf(Long requirementId) {
        return versionRepository.findFirstByRequirementIdOrderByIdDesc(requirementId)
                .map(v -> bumpPatch(v.getVersion()))
                .orElse(FIRST_VERSION);
    }

    private String bumpPatch(String version) {
        String[] parts = version.split("\\.");
        if (parts.length != 3) {
            return FIRST_VERSION;
        }
        try {
            return parts[0] + "." + parts[1] + "." + (Integer.parseInt(parts[2]) + 1);
        } catch (NumberFormatException e) {
            return FIRST_VERSION;
        }
    }

    private LocalDate parseDate(String value) {
        try {
            return LocalDate.parse(value.trim(), D);
        } catch (DateTimeParseException e) {
            throw new ApiErrors.InvalidAgreedDate(value);
        }
    }

    private String userName(Long userId) {
        return userId == null ? null
                : userRepository.findById(userId).map(User::getName).orElse(null);
    }

    private String blankToNull(String s) {
        return (s == null || s.isBlank()) ? null : s;
    }

    private String sha256(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private String jsonEscape(String value) {
        if (value == null) return "";
        return value.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r");
    }

    private Requirement findInProject(Long projectId, Long requirementId) {
        Requirement r = requirementRepository.findById(requirementId)
                .orElseThrow(() -> new ApiErrors.RequirementNotFound(requirementId));
        if (!r.getProjectId().equals(projectId)) {
            throw new ApiErrors.RequirementNotFound(requirementId);
        }
        return r;
    }

    private void requireMember(Long projectId, Long userId) {
        membershipRepository.findByUserIdAndProjectId(userId, projectId)
                .orElseThrow(ApiErrors.NotProjectMember::new);
    }

    /** 담당자 id → 이름. 목록에서 사용자마다 조회하지 않도록 한 번에 모아 온다. */
    private Map<Long, String> userNames(List<Long> userIds) {
        List<Long> ids = userIds.stream().filter(java.util.Objects::nonNull).distinct().toList();
        if (ids.isEmpty()) return Map.of();
        return userRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(User::getId, User::getName));
    }

    /** 담당자 필터 후보 — 프로젝트 멤버 전원(화면 1의 이름 칩). */
    @Transactional(readOnly = true)
    public List<Map<String, Object>> assigneeCandidates(Long projectId, Long userId) {
        requireMember(projectId, userId);
        return membershipRepository.findByProjectId(projectId).stream()
                .map(Membership::getUserId)
                .map(id -> userRepository.findById(id).orElse(null))
                .filter(java.util.Objects::nonNull)
                .map(u -> Map.<String, Object>of("userId", u.getId(), "name", u.getName()))
                .toList();
    }
}
