package com.semes.reqops.domain.knowledge;

import com.semes.reqops.domain.project.repository.ProjectRepository;
import com.semes.reqops.domain.requirement.entity.RequirementAttachment;
import com.semes.reqops.domain.requirement.repository.RequirementAttachmentRepository;
import com.semes.reqops.domain.requirement.service.ReviewAnalysisStore;
import com.semes.reqops.global.ai.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

@Service
public class RequirementReviewRunner {
    private static final int MAX_ATTACHMENT_CHARS = 3000;
    private static final int MAX_TOTAL_ATTACHMENT_CHARS = 6000;

    private final ReviewAnalysisStore store;
    private final GlossaryService glossary;
    private final AiClient ai;
    private final ProjectRepository projects;
    private final RequirementAttachmentRepository attachments;

    @Autowired
    public RequirementReviewRunner(ReviewAnalysisStore store, GlossaryService glossary, AiClient ai,
                                   ProjectRepository projects, RequirementAttachmentRepository attachments) {
        this.store = store;
        this.glossary = glossary;
        this.ai = ai;
        this.projects = projects;
        this.attachments = attachments;
    }

    public RequirementReviewRunner(ReviewAnalysisStore store, GlossaryService glossary, AiClient ai,
                                   ProjectRepository projects) {
        this(store, glossary, ai, projects, null);
    }

    public void run(Long project, Long req, String content, String base, String reason, boolean initialOnly) {
        runInternal(project, req, content, base, reason, initialOnly, false);
    }

    public void runForWorker(Long project, Long req, String content, boolean willRetry) {
        runInternal(project, req, content, null, null, true, willRetry);
    }

    private void runInternal(Long project, Long req, String content, String base, String reason,
                             boolean initialOnly, boolean deferUnavailableSave) {
        var existing = store.existing(project, req);
        var terms = glossary.forAnalysis(project);
        var projectInfo = projects.findById(project)
                .orElseThrow(() -> new IllegalStateException("프로젝트를 찾지 못했습니다."));
        var projectCtx = new AiAnalyzeDto.ProjectContext(projectInfo.getName(), projectInfo.getDescription());
        var extractedAttachments = collectAttachments(req);
        var response = extractedAttachments.isEmpty()
                ? ai.analyzeWithGlossary(content, base, reason, existing, terms, projectCtx)
                : ai.analyzeWithGlossary(content, base, reason, existing, terms, projectCtx, extractedAttachments);
        if (deferUnavailableSave && "unavailable".equals(response.engine())) {
            throw new IllegalStateException("AI 서버 응답을 받지 못해 재시도를 예약합니다.");
        }
        store.save(req, content, response, existing, initialOnly, glossary.hash(terms));
    }

    private List<AiAnalyzeDto.Attachment> collectAttachments(Long requirementId) {
        if (attachments == null || requirementId == null) {
            return List.of();
        }
        List<RequirementAttachment> rows = attachments.findByRequirementIdOrderByIdAsc(requirementId);
        if (rows == null || rows.isEmpty()) {
            return List.of();
        }
        List<AiAnalyzeDto.Attachment> result = new ArrayList<>();
        int totalChars = 0;
        for (RequirementAttachment row : rows) {
            if (row == null || !"EXTRACTED".equals(row.getExtractionState())) {
                continue;
            }
            String raw = row.getExtractedText();
            if (raw == null || raw.isBlank()) {
                continue;
            }
            int remaining = MAX_TOTAL_ATTACHMENT_CHARS - totalChars;
            if (remaining <= 0) {
                break;
            }
            String trimmed = raw.strip();
            int limit = Math.min(MAX_ATTACHMENT_CHARS, remaining);
            if (trimmed.length() > limit) {
                trimmed = trimmed.substring(0, limit);
            }
            if (trimmed.isEmpty()) {
                continue;
            }
            result.add(new AiAnalyzeDto.Attachment(row.getFileName(), trimmed));
            totalChars += trimmed.length();
        }
        return result;
    }
}
