package com.semes.reqops.domain.jira.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.semes.reqops.domain.artifact.entity.ArtifactType;
import com.semes.reqops.domain.artifact.entity.DevIssueArtifact;
import com.semes.reqops.domain.artifact.repository.DevIssueArtifactRepository;
import com.semes.reqops.domain.issue.entity.DevIssue;
import com.semes.reqops.domain.issue.repository.DevIssueRepository;
import com.semes.reqops.domain.jira.dto.JiraDto.*;
import com.semes.reqops.domain.jira.entity.*;
import com.semes.reqops.domain.jira.repository.*;
import com.semes.reqops.domain.project.entity.Role;
import com.semes.reqops.domain.project.repository.MembershipRepository;
import com.semes.reqops.domain.requirement.entity.Requirement;
import com.semes.reqops.domain.requirement.repository.RequirementRepository;
import com.semes.reqops.domain.workflow.entity.BundleState;
import com.semes.reqops.domain.workflow.repository.WorkBundleRepository;
import com.semes.reqops.global.exception.ApiErrors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
@RequiredArgsConstructor
public class JiraService {
    private static final String LABEL_ROOT = "reqops";
    private static final String LABEL_DRAFT = "reqops-draft";
    private static final String LABEL_CONFIRMED = "reqops-confirmed";

    private final JiraTargetRepository targets;
    private final JiraIssueLinkRepository links;
    private final MembershipRepository members;
    private final DevIssueRepository issues;
    private final RequirementRepository requirements;
    private final DevIssueArtifactRepository artifacts;
    private final WorkBundleRepository bundles;
    private final JiraClient client;
    private final ObjectMapper mapper;

    @Transactional(readOnly = true)
    public List<TargetResponse> list(Long projectId, Long userId) {
        member(projectId, userId, false);
        return targets.findByProjectIdOrderByIdAsc(projectId).stream().map(this::response).toList();
    }

    @Transactional
    public TargetResponse save(Long projectId, Long id, TargetInput input) {
        member(projectId, input.userId(), true);
        String base = JiraAddress.normalize(input.baseUrl());
        String key = input.jiraProjectKey().trim().toUpperCase(Locale.ROOT);
        String name = input.displayName().trim();
        if (!key.matches("[A-Z][A-Z0-9_]*") || name.isBlank()) {
            throw new ApiErrors.BadRequest("프로젝트 키와 이름을 확인해주세요.");
        }
        String type = input.issueTypeId() == null || input.issueTypeId().isBlank() ? null : input.issueTypeId();
        JiraTarget target;
        if (id == null) {
            if (targets.existsByProjectIdAndBaseUrlAndJiraProjectKey(projectId, base, key)) {
                throw new ApiErrors.Conflict("이미 등록한 Jira 프로젝트입니다.");
            }
            target = new JiraTarget(projectId, base, key, name, type);
        } else {
            target = target(projectId, id);
            if (input.expectedRevision() == null || input.expectedRevision() != target.getRevision()) {
                throw new ApiErrors.Conflict("설정이 변경되었습니다. 새로고침 후 다시 수정해주세요.");
            }
            if (links.existsByTargetId(id) && (!target.getBaseUrl().equals(base) || !target.getJiraProjectKey().equals(key))) {
                throw new ApiErrors.Conflict("연결된 이슈가 있어 Jira 주소와 프로젝트 키를 바꿀 수 없습니다. 다른 프로젝트로 추가해주세요.");
            }
            boolean duplicate = targets.findByProjectIdOrderByIdAsc(projectId).stream()
                    .anyMatch(t -> !t.getId().equals(id) && t.getBaseUrl().equals(base) && t.getJiraProjectKey().equals(key));
            if (duplicate) {
                throw new ApiErrors.Conflict("이미 등록한 Jira 프로젝트입니다.");
            }
            target.update(base, key, name, type);
        }
        return response(targets.saveAndFlush(target));
    }

    @Transactional
    public void delete(Long projectId, Long id, Long userId) {
        member(projectId, userId, true);
        JiraTarget target = target(projectId, id);
        if (links.existsByTargetId(id)) {
            throw new ApiErrors.Conflict("Jira 이슈가 연결되어 있어 등록 정보를 삭제할 수 없습니다.");
        }
        targets.delete(target);
    }

    @Transactional(readOnly = true)
    public List<IssueLinkResponse> projectLinks(Long projectId, Long userId) {
        member(projectId, userId, false);
        return targets.findByProjectIdOrderByIdAsc(projectId).stream()
                .flatMap(t -> links.findByTargetId(t.getId()).stream().map(l -> link(t, l, false)))
                .toList();
    }

    @Transactional(readOnly = true)
    public List<IssueLinkResponse> issueLinks(Long projectId, Long requirementId, Long userId) {
        member(projectId, userId, false);
        requirement(projectId, requirementId);
        Set<Long> ids = new HashSet<>();
        issues.findByRequirementIdOrderByDisplayOrderAsc(requirementId).forEach(i -> ids.add(i.getId()));
        return targets.findByProjectIdOrderByIdAsc(projectId).stream()
                .flatMap(t -> links.findByTargetId(t.getId()).stream()
                        .filter(l -> ids.contains(l.getDevIssueId()))
                        .map(l -> link(t, l, false)))
                .toList();
    }

    @Transactional
    public IssueLinkResponse open(Long projectId, Long requirementId, Long issueId, OpenRequest input) {
        member(projectId, input.userId(), false);
        Requirement requirement = requirement(projectId, requirementId);
        DevIssue issue = activeIssue(requirementId, issueId);
        // Serialize creation for this target so repeated clicks reuse the same Jira issue.
        JiraTarget target = targets.lockTarget(input.targetId(), projectId)
                .orElseThrow(() -> new ApiErrors.BadRequest("등록된 Jira 프로젝트를 선택해주세요."));
        var existing = links.findByTargetIdAndDevIssueId(target.getId(), issueId);
        if (existing.isPresent()) {
            return link(target, existing.get(), false);
        }
        return createDraftIssue(target, requirementId, requirement, issueId, issue);
    }

    /** Jira-First 안 A: 요구사항에 연결된 모든 활성 개발 이슈를 사내 Jira에 초안으로 일괄 생성한다. */
    @Transactional
    public List<IssueLinkResponse> openAll(Long projectId, Long requirementId, OpenRequest input) {
        member(projectId, input.userId(), false);
        Requirement requirement = requirement(projectId, requirementId);
        JiraTarget target = targets.lockTarget(input.targetId(), projectId)
                .orElseThrow(() -> new ApiErrors.BadRequest("등록된 Jira 프로젝트를 선택해주세요."));
        List<DevIssue> active = issues.findByRequirementIdAndIssueStateNotOrderByDisplayOrderAsc(requirementId, "RETIRED");
        if (active.isEmpty()) {
            throw new ApiErrors.Conflict("Jira에 생성할 개발 이슈가 없습니다.");
        }
        List<IssueLinkResponse> results = new ArrayList<>();
        for (DevIssue issue : active) {
            var existing = links.findByTargetIdAndDevIssueId(target.getId(), issue.getId());
            if (existing.isPresent()) {
                results.add(link(target, existing.get(), false));
            } else {
                results.add(createDraftIssue(target, requirementId, requirement, issue.getId(), issue));
            }
        }
        return results;
    }

    /** Jira-First 안 A: 사내 Jira 창에서 직접 수정한 내용을 조회하고 ReqOps 스냅샷과의 Diff를 계산한다. */
    @Transactional(readOnly = true)
    public SyncResult sync(Long projectId, Long requirementId, Long issueId, OpenRequest input) {
        member(projectId, input.userId(), false);
        Requirement requirement = requirement(projectId, requirementId);
        DevIssue issue = activeIssue(requirementId, issueId);
        JiraTarget target = target(projectId, input.targetId());
        JiraIssueLink issueLink = links.findByTargetIdAndDevIssueId(target.getId(), issueId)
                .orElseThrow(() -> new ApiErrors.Conflict("아직 Jira 이슈가 연결되지 않았습니다. 먼저 Jira 초안을 생성해주세요."));

        String localDescription = buildDescription(issue, requirement, artifacts.findByDevIssueIdOrderByArtifactTypeAsc(issueId));
        JiraClient.RemoteIssue remote = client.fetch(target.getBaseUrl(), issueLink.getJiraIssueKey());
        String remoteDescription = remote.description() == null ? "" : remote.description();
        List<DiffLine> diff = diffLines(normalizeNewlines(localDescription), normalizeNewlines(remoteDescription));
        boolean modified = diff.stream().anyMatch(d -> !"SAME".equals(d.kind()));

        return new SyncResult(
                target.getId(),
                issueId,
                issueLink.getJiraIssueKey(),
                target.getBaseUrl() + "/browse/" + issueLink.getJiraIssueKey(),
                remote.summary(),
                remote.statusName(),
                remote.updatedAt(),
                remote.assigneeName(),
                remote.labels(),
                localDescription,
                remoteDescription,
                modified,
                diff
        );
    }

    /** ReqOps에서 AI로 수정한 최신 산출물 내용을 기존 연결된 사내 Jira 티켓에 반영(PUT)한다. */
    @Transactional(readOnly = true)
    public IssueLinkResponse pushUpdate(Long projectId, Long requirementId, Long issueId, OpenRequest input) {
        member(projectId, input.userId(), false);
        Requirement requirement = requirement(projectId, requirementId);
        DevIssue issue = activeIssue(requirementId, issueId);
        JiraTarget target = target(projectId, input.targetId());
        JiraIssueLink issueLink = links.findByTargetIdAndDevIssueId(target.getId(), issueId)
                .orElseThrow(() -> new ApiErrors.Conflict("연결된 Jira 이슈가 없습니다. 먼저 Jira 초안을 생성해주세요."));
        List<DevIssueArtifact> docs = requireFourArtifacts(requirementId, issueId);
        String description = buildDescription(issue, requirement, docs);
        client.update(target.getBaseUrl(), issueLink.getJiraIssueKey(), Map.of(
                "summary", issue.getTitle(),
                "description", description
        ));
        return link(target, issueLink, false);
    }

    /** Jira-First 안 A: 확정 시 사내 Jira 라벨(reqops-draft -> reqops-confirmed)과 워크플로 상태를 동기화한다. */
    @Transactional(readOnly = true)
    public PushConfirmResponse confirmInJira(Long projectId, Long requirementId, Long issueId, PushConfirmRequest input) {
        member(projectId, input.userId(), false);
        Requirement requirement = requirement(projectId, requirementId);
        DevIssue issue = activeIssue(requirementId, issueId);
        JiraTarget target = target(projectId, input.targetId());
        JiraIssueLink issueLink = links.findByTargetIdAndDevIssueId(target.getId(), issueId)
                .orElseThrow(() -> new ApiErrors.Conflict("연결된 Jira 이슈가 없습니다. 먼저 Jira 초안을 생성해주세요."));

        JiraClient.RemoteIssue before = client.fetch(target.getBaseUrl(), issueLink.getJiraIssueKey());
        List<String> nextLabels = new ArrayList<>();
        for (String existingLabel : before.labels()) {
            if (!LABEL_DRAFT.equals(existingLabel) && !nextLabels.contains(existingLabel)) {
                nextLabels.add(existingLabel);
            }
        }
        if (!nextLabels.contains(LABEL_ROOT)) nextLabels.add(LABEL_ROOT);
        if (!nextLabels.contains(LABEL_CONFIRMED)) nextLabels.add(LABEL_CONFIRMED);

        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("labels", nextLabels);
        if (input.syncDescription()) {
            List<DevIssueArtifact> docs = requireFourArtifacts(requirementId, issueId);
            fields.put("description", buildDescription(issue, requirement, docs));
        }
        client.update(target.getBaseUrl(), issueLink.getJiraIssueKey(), fields);
        boolean transitioned = client.transitionConfirmed(target.getBaseUrl(), issueLink.getJiraIssueKey());
        String latestStatus = before.statusName();
        if (transitioned) {
            try {
                latestStatus = client.fetch(target.getBaseUrl(), issueLink.getJiraIssueKey()).statusName();
            } catch (Exception ignored) {
                // Keep previous status if post-transition read fails transiently.
            }
        }
        return new PushConfirmResponse(
                target.getId(),
                issueId,
                issueLink.getJiraIssueKey(),
                target.getBaseUrl() + "/browse/" + issueLink.getJiraIssueKey(),
                true,
                transitioned,
                latestStatus
        );
    }

    private IssueLinkResponse createDraftIssue(JiraTarget target, Long requirementId, Requirement requirement, Long issueId, DevIssue issue) {
        if (target.getIssueTypeId() == null) {
            throw new ApiErrors.Conflict("프로젝트 설정에서 Jira 이슈 유형 ID를 입력해주세요.");
        }
        List<DevIssueArtifact> docs = requireFourArtifacts(requirementId, issueId);
        String description = buildDescription(issue, requirement, docs);
        // Jira summary has a 255-character limit; never silently cut off user content.
        if (issue.getTitle().length() > 255) {
            throw new ApiErrors.BadRequest("Jira 제목은 255자 이내여야 합니다.");
        }
        String stageLabel = "CONFIRMED".equals(issue.getIssueState()) ? LABEL_CONFIRMED : LABEL_DRAFT;
        String key = client.create(target.getBaseUrl(), Map.of(
                "project", Map.of("key", target.getJiraProjectKey()),
                "issuetype", Map.of("id", target.getIssueTypeId()),
                "summary", issue.getTitle(),
                "description", description,
                "labels", List.of(LABEL_ROOT, "reqops-dev-" + issueId, stageLabel)
        ));
        JiraIssueLink saved = links.saveAndFlush(new JiraIssueLink(target.getId(), issueId, key));
        return link(target, saved, true);
    }

    private List<DevIssueArtifact> requireFourArtifacts(Long requirementId, Long issueId) {
        bundles.findFirstByRequirementIdAndCurrentOrderByRevisionNoDesc(requirementId, 1).ifPresent(b -> {
            if (b.getState() == BundleState.GENERATING) {
                throw new ApiErrors.Conflict("산출물 생성이 끝난 후 Jira에 등록해주세요.");
            }
        });
        List<DevIssueArtifact> docs = artifacts.findByDevIssueIdOrderByArtifactTypeAsc(issueId);
        if (docs.size() != 4 || docs.stream().anyMatch(d -> "unavailable".equals(d.getEngine()))) {
            throw new ApiErrors.Conflict("산출물 4종을 생성한 후 Jira에 등록해주세요.");
        }
        return docs;
    }

    private String buildDescription(DevIssue issue, Requirement requirement, List<DevIssueArtifact> docs) {
        StringBuilder description = new StringBuilder(JiraContent.issue(issue, requirement));
        for (DevIssueArtifact doc : docs) {
            try {
                description.append(JiraContent.artifact(label(doc.getArtifactType()), mapper.readTree(doc.getContentJson())));
            } catch (Exception e) {
                throw new ApiErrors.Conflict("산출물 내용을 읽을 수 없습니다. 다시 생성한 후 시도해주세요.");
            }
        }
        return description.toString();
    }

    private static String normalizeNewlines(String text) {
        return text == null ? "" : text.replace("\r\n", "\n").replace("\r", "\n").trim();
    }

    private static List<DiffLine> diffLines(String localText, String remoteText) {
        List<String> a = localText.isEmpty() ? List.of() : List.of(localText.split("\n", -1));
        List<String> b = remoteText.isEmpty() ? List.of() : List.of(remoteText.split("\n", -1));
        int n = a.size(), m = b.size();
        // Guard against extreme documents while still producing clean exact diff for typical specs.
        if (n * m > 400_000) {
            if (localText.equals(remoteText)) return List.of(new DiffLine("SAME", localText));
            List<DiffLine> fallback = new ArrayList<>();
            for (String line : a) fallback.add(new DiffLine("REMOVED", line));
            for (String line : b) fallback.add(new DiffLine("ADDED", line));
            return fallback;
        }
        int[][] lcs = new int[n + 1][m + 1];
        for (int i = n - 1; i >= 0; i--) {
            for (int j = m - 1; j >= 0; j--) {
                lcs[i][j] = a.get(i).equals(b.get(j)) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
            }
        }
        List<DiffLine> out = new ArrayList<>();
        int i = 0, j = 0;
        while (i < n && j < m) {
            if (a.get(i).equals(b.get(j))) {
                out.add(new DiffLine("SAME", a.get(i)));
                i++;
                j++;
            } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
                out.add(new DiffLine("REMOVED", a.get(i)));
                i++;
            } else {
                out.add(new DiffLine("ADDED", b.get(j)));
                j++;
            }
        }
        while (i < n) out.add(new DiffLine("REMOVED", a.get(i++)));
        while (j < m) out.add(new DiffLine("ADDED", b.get(j++)));
        return out;
    }

    private DevIssue activeIssue(Long requirementId, Long issueId) {
        return issues.findById(issueId)
                .filter(i -> i.getRequirementId().equals(requirementId) && !"RETIRED".equals(i.getIssueState()))
                .orElseThrow(() -> new ApiErrors.DevIssueNotFound(issueId.toString()));
    }

    private String label(ArtifactType type) {
        return switch (type) {
            case VOC -> "SWVOC";
            case FUNCTIONAL -> "기능 요구사항";
            case NONFUNCTIONAL -> "비기능 요구사항";
            case DETAIL_DESIGN -> "Detail Design";
        };
    }

    private Requirement requirement(Long projectId, Long id) {
        return requirements.findById(id)
                .filter(r -> r.getProjectId().equals(projectId))
                .orElseThrow(() -> new ApiErrors.RequirementNotFound(id));
    }

    private JiraTarget target(Long projectId, Long id) {
        return targets.findByIdAndProjectId(id, projectId)
                .orElseThrow(() -> new ApiErrors.BadRequest("등록된 Jira 프로젝트를 찾을 수 없습니다."));
    }

    private void member(Long projectId, Long userId, boolean owner) {
        var m = members.findByUserIdAndProjectId(userId, projectId)
                .orElseThrow(ApiErrors.NotProjectMember::new);
        if (owner && m.getRole() != Role.OWNER) {
            throw new ApiErrors.NotProjectOwner();
        }
    }

    private TargetResponse response(JiraTarget t) {
        return new TargetResponse(t.getId(), t.getBaseUrl(), t.getJiraProjectKey(), t.getDisplayName(), t.getIssueTypeId(), t.getRevision());
    }

    private IssueLinkResponse link(JiraTarget t, JiraIssueLink l, boolean created) {
        return new IssueLinkResponse(t.getId(), l.getDevIssueId(), l.getJiraIssueKey(), t.getBaseUrl() + "/browse/" + l.getJiraIssueKey(), created);
    }
}
