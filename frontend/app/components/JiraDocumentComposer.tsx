"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import AutoTextarea from "./AutoTextarea";
import MermaidDiagram from "./MermaidDiagram";
import Modal from "./Modal";
import {
  buildMappedJiraPayload,
  clearDocDraft,
  DELIVERABLE_SLOTS,
  loadDocDraft,
  loadFieldMappingOverrides,
  pickDefaultIssueType,
  resolveFieldMapping,
  saveDocDraft,
  saveFieldMappingOverrides,
  type JiraFieldMeta,
  type ProjectJiraConfig,
  type PublishedJiraDoc,
} from "../lib/jiraConfig";
import {
  buildCleanPlainFromModel,
  buildEditableModel,
  buildRichHtmlFromModel,
  type ComparisonRow,
  type ComposerDocType,
  type EditableDocModel,
  type ScenarioRow,
} from "../lib/jiraFormatters";
import { renderMermaidToPngBase64 } from "../lib/mermaidToPng";
import styles from "./JiraDocumentComposer.module.css";

async function copyRichHtmlToClipboard(html: string, plain: string): Promise<"rich" | "plain"> {
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    if (typeof ClipboardItem !== "undefined" && typeof navigator.clipboard.write === "function") {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" }),
          }),
        ]);
        return "rich";
      } catch {
        // Fall through to execCommand fallback (required on non-HTTPS internal servers)
      }
    }
  }

  if (typeof document !== "undefined") {
    // Rich HTML fallback that works on internal HTTP origins
    const container = document.createElement("div");
    container.contentEditable = "true";
    container.style.position = "fixed";
    container.style.left = "-9999px";
    container.style.top = "0";
    container.style.opacity = "0";
    container.innerHTML = html;
    document.body.appendChild(container);
    try {
      const range = document.createRange();
      range.selectNodeContents(container);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const ok = document.execCommand("copy");
      selection?.removeAllRanges();
      if (ok) return "rich";
    } finally {
      document.body.removeChild(container);
    }

    // Plain-text fallback
    const textarea = document.createElement("textarea");
    textarea.value = plain;
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    try {
      textarea.select();
      const ok = document.execCommand("copy");
      if (ok) return "plain";
    } finally {
      document.body.removeChild(textarea);
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(plain);
    return "plain";
  }
  throw new Error("브라우저 클립보드 복사가 허용되지 않았습니다.");
}

export default function JiraDocumentComposer({
  projectId,
  docKey,
  docType,
  issueTitle,
  content,
  jiraConfig,
  publishedDoc,
  parentIssueKey,
  onPublished,
  onAiRevise,
  aiBusy,
  disabled,
}: {
  projectId: number;
  docKey: string;
  docType: ComposerDocType;
  issueTitle: string;
  content: Record<string, unknown>;
  jiraConfig: ProjectJiraConfig | null;
  publishedDoc: PublishedJiraDoc | null;
  parentIssueKey?: string | null;
  onPublished: (doc: PublishedJiraDoc | null) => void;
  onAiRevise?: (instruction: string) => Promise<void>;
  aiBusy?: boolean;
  disabled?: boolean;
}) {
  const baseModel = useMemo(
    () => buildEditableModel(docType, issueTitle, content),
    [docKey]
  );
  const [model, setModel] = useState<EditableDocModel>(() => {
    const saved = loadDocDraft<EditableDocModel>(projectId, docKey);
    return saved && saved.type === docType ? saved : baseModel;
  });
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [issueTypeId, setIssueTypeId] = useState<string>("");
  const [jiraFields, setJiraFields] = useState<JiraFieldMeta[]>([]);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [fieldMapOpen, setFieldMapOpen] = useState(false);
  const [mappingOverrides, setMappingOverrides] = useState<Record<string, string>>({});
  const [priorityId, setPriorityId] = useState<string>("");
  const [labelsText, setLabelsText] = useState<string>("");
  const [aiInstruction, setAiInstruction] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fieldCacheRef = useRef<Record<string, JiraFieldMeta[]>>({});

  // Restore saved local draft or reset to fresh baseline when switching tab/issue or after AI regeneration
  useEffect(() => {
    const saved = loadDocDraft<EditableDocModel>(projectId, docKey);
    setModel(saved && saved.type === docType ? saved : baseModel);
    setError(null);
    setNotice(null);
    setCopied(false);
  }, [docKey, projectId, docType, baseModel]);

  const hasLocalDraft = useMemo(
    () => JSON.stringify(model) !== JSON.stringify(baseModel),
    [model, baseModel]
  );

  useEffect(() => {
    if (hasLocalDraft) {
      saveDocDraft(projectId, docKey, model);
    } else {
      clearDocDraft(projectId, docKey);
    }
  }, [hasLocalDraft, model, projectId, docKey]);

  const availableTypes = useMemo(() => {
    const types = jiraConfig?.issueTypes ?? [];
    if (!types.length) return [];
    // For Dev Issue, show standard types first; for 4 artifacts, allow both standard & sub-task types
    if (docType === "issue") {
      const std = types.filter((t) => !t.subtask);
      return std.length ? std : types;
    }
    return types;
  }, [jiraConfig, docType]);

  useEffect(() => {
    if (!availableTypes.length) {
      setIssueTypeId("");
      return;
    }
    if (publishedDoc?.issueTypeId && availableTypes.some((t) => t.id === publishedDoc.issueTypeId)) {
      setIssueTypeId(publishedDoc.issueTypeId);
      return;
    }
    const picked = pickDefaultIssueType(
      docType,
      availableTypes,
      jiraConfig?.defaultIssueTypeId,
      parentIssueKey
    );
    setIssueTypeId(picked.option?.id ?? "");
  }, [availableTypes, docKey, docType, parentIssueKey, publishedDoc?.issueTypeId, jiraConfig?.defaultIssueTypeId]);

  // Discover live Jira fields (customfield_*, priority, labels, etc.) for the selected Issue Type
  useEffect(() => {
    if (!jiraConfig || !issueTypeId) {
      setJiraFields([]);
      setMappingOverrides({});
      return;
    }
    setMappingOverrides(loadFieldMappingOverrides(projectId, issueTypeId));
    const cacheKey = `${jiraConfig.baseUrl}|${jiraConfig.projectKey}|${issueTypeId}|${publishedDoc?.key || ""}`;
    if (fieldCacheRef.current[cacheKey]) {
      setJiraFields(fieldCacheRef.current[cacheKey]);
      return;
    }
    let cancelled = false;
    setFieldsLoading(true);
    fetch("/api/jira-test/fields", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: jiraConfig.baseUrl,
        authType: jiraConfig.authType,
        token: jiraConfig.token,
        username: jiraConfig.username,
        password: jiraConfig.password,
        projectKey: jiraConfig.projectKey,
        issueTypeId,
        issueKey: publishedDoc?.key,
      }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const loaded: JiraFieldMeta[] = Array.isArray(data?.fields) ? data.fields : [];
        fieldCacheRef.current[cacheKey] = loaded;
        setJiraFields(loaded);
      })
      .catch(() => {
        if (!cancelled) setJiraFields([]);
      })
      .finally(() => {
        if (!cancelled) setFieldsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [jiraConfig, issueTypeId, projectId, publishedDoc?.key]);

  const selectedType = availableTypes.find((t) => t.id === issueTypeId);
  const willLinkParent = Boolean(selectedType?.subtask && parentIssueKey);
  const fieldById = useMemo(() => new Map(jiraFields.map((f) => [f.id, f])), [jiraFields]);
  const customFieldOptions = useMemo(
    () => jiraFields.filter((f) => f.custom),
    [jiraFields]
  );
  const priorityOptions = useMemo(
    () => fieldById.get("priority")?.allowedValues ?? [],
    [fieldById]
  );
  const deliverableSlots = DELIVERABLE_SLOTS[docType] ?? [];
  const fieldMapping = useMemo(
    () => resolveFieldMapping(docType, jiraFields, mappingOverrides),
    [docType, jiraFields, mappingOverrides]
  );
  const matchedCustomSlots = useMemo(
    () =>
      deliverableSlots
        .map((s) => {
          const fid = fieldMapping[s.slot];
          if (!fid || fid === "__description__") return null;
          const meta = fieldById.get(fid);
          return meta ? { slot: s.slot, label: s.label, fieldId: fid, fieldName: meta.name } : null;
        })
        .filter((x): x is { slot: string; label: string; fieldId: string; fieldName: string } => Boolean(x)),
    [deliverableSlots, fieldMapping, fieldById]
  );

  const previewAttachedDiagrams = useMemo(() => {
    const map: Record<string, string> = {};
    if (model.type === "detail-design") {
      if (model.classDiagram.trim()) map.dd_class_diagram = "class-diagram.png";
      if (model.seqAsIs.trim()) map.dd_seq_asis = "sequence-as-is.png";
      if (model.seqToBe.trim()) map.dd_seq_tobe = "sequence-to-be.png";
    }
    return map;
  }, [model]);

  const previewPayload = useMemo(
    () =>
      buildMappedJiraPayload({
        model,
        mapping: fieldMapping,
        metadata: { priorityId, labelsText },
        attachedDiagrams: previewAttachedDiagrams,
      }),
    [model, fieldMapping, priorityId, labelsText, previewAttachedDiagrams]
  );

  function handleOverrideChange(slot: string, nextFieldId: string) {
    const next = { ...mappingOverrides };
    if (!nextFieldId) {
      delete next[slot];
    } else {
      next[slot] = nextFieldId;
    }
    setMappingOverrides(next);
    if (issueTypeId) {
      saveFieldMappingOverrides(projectId, issueTypeId, next);
    }
  }

  function update<K extends keyof EditableDocModel>(key: K, value: EditableDocModel[K]) {
    setModel((prev) => ({ ...prev, [key]: value }));
  }

  function updateTableRow(index: number, field: keyof ComparisonRow, value: string) {
    setModel((prev) => ({
      ...prev,
      changeTable: prev.changeTable.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    }));
  }

  function addTableRow() {
    setModel((prev) => ({
      ...prev,
      includeTable: true,
      changeTable: [...prev.changeTable, { item: "", before: "", after: "" }],
    }));
  }

  function removeTableRow(index: number) {
    setModel((prev) => ({
      ...prev,
      changeTable: prev.changeTable.filter((_, i) => i !== index),
    }));
  }

  function updateScenario(index: number, field: keyof ScenarioRow, value: string) {
    setModel((prev) => ({
      ...prev,
      scenarios: prev.scenarios.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    }));
  }

  async function publishToJira(action: "create" | "update") {
    if (!jiraConfig) {
      setError("먼저 [프로젝트 설정]에서 사내 Jira 프로젝트를 연결해 주세요.");
      return;
    }
    if (action === "create" && selectedType?.subtask && !parentIssueKey) {
      setError("하위 작업(Sub-task) 유형은 먼저 ‘개발 이슈’ 탭을 Jira에 올린 뒤 사용할 수 있습니다. 일반 이슈 유형을 선택하거나 개발 이슈를 먼저 올려주세요.");
      return;
    }

    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      // 1. For Detail Design, render Mermaid diagrams into crisp 2x PNG images (NEVER dump raw Mermaid syntax!)
      const attachments: Array<{ filename: string; base64: string; mimeType: string }> = [];
      const attachedDiagrams: Record<string, string> = {};
      const diagramRenderErrors: string[] = [];

      if (model.type === "detail-design") {
        const jobs: Array<{ slot: string; filename: string; code: string; label: string }> = [];
        if (model.classDiagram.trim()) {
          jobs.push({ slot: "dd_class_diagram", filename: "class-diagram.png", code: model.classDiagram, label: "Class Diagram" });
        }
        if (model.seqAsIs.trim()) {
          jobs.push({ slot: "dd_seq_asis", filename: "sequence-as-is.png", code: model.seqAsIs, label: "Sequence Diagram (AS-IS)" });
        }
        if (model.seqToBe.trim()) {
          jobs.push({ slot: "dd_seq_tobe", filename: "sequence-to-be.png", code: model.seqToBe, label: "Sequence Diagram (TO-BE)" });
        }
        for (const job of jobs) {
          try {
            const base64 = await renderMermaidToPngBase64(job.code);
            attachments.push({ filename: job.filename, base64, mimeType: "image/png" });
            attachedDiagrams[job.slot] = job.filename;
          } catch (err) {
            diagramRenderErrors.push(
              `${job.label} PNG 변환 실패: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }

      // 2. Build clean Jira payload routing each section to its dedicated custom field (not dumping everything into description)
      const payload = buildMappedJiraPayload({
        model,
        mapping: fieldMapping,
        metadata: { priorityId, labelsText },
        attachedDiagrams,
      });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), 45000);
      let res: Response;
      try {
        res = await fetch("/api/jira-test/issue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            baseUrl: jiraConfig.baseUrl,
            authType: jiraConfig.authType,
            token: jiraConfig.token,
            username: jiraConfig.username,
            password: jiraConfig.password,
            projectKey: jiraConfig.projectKey,
            issueTypeId,
            summary: model.summary.trim() || issueTitle,
            description: payload.description,
            extraFields: payload.extraFields,
            attachments,
            postAttachmentFields: payload.postAttachmentFields,
            issueKey: action === "update" ? publishedDoc?.key : undefined,
            parentKey: action === "create" && willLinkParent ? parentIssueKey ?? undefined : undefined,
          }),
        });
      } catch (fetchErr) {
        clearTimeout(timer);
        if (controller.signal.aborted) {
          throw new Error("사내 Jira 응답 시간이 초과되었습니다(45초). 네트워크 상태를 확인하고 다시 시도해주세요.");
        }
        throw new Error(`사내 Jira 브리지에 연결하지 못했습니다: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`);
      }
      clearTimeout(timer);

      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        throw new Error(`사내 Jira 응답을 해석하지 못했습니다 (HTTP ${res.status}). 잠시 후 다시 시도해주세요.`);
      }
      if (!res.ok || !data.ok) {
        const rawErr = typeof data.error === "string" ? data.error : `Jira 업로드 실패 (HTTP ${res.status})`;
        if (res.status === 401 || res.status === 403 || /HTTP 401|HTTP 403/.test(rawErr)) {
          throw new Error(`Jira 인증 토큰(PAT)이 만료되었거나 권한이 없습니다. [프로젝트 설정]에서 Jira 연결을 다시 확인해주세요. (${rawErr})`);
        }
        throw new Error(rawErr);
      }

      const nextDoc: PublishedJiraDoc = {
        key: String(data.key ?? ""),
        browseUrl: String(data.browseUrl ?? ""),
        issueTypeId,
        issueTypeName: selectedType?.name || publishedDoc?.issueTypeName || "이슈",
        projectKey: jiraConfig.projectKey,
        updatedAt: new Date().toISOString(),
      };
      onPublished(nextDoc);

      const uploadedCount = Array.isArray(data.uploadedAttachments) ? data.uploadedAttachments.length : 0;
      const serverWarnings: string[] = Array.isArray(data.warnings) ? (data.warnings as string[]) : [];
      const allWarnings = [...diagramRenderErrors, ...serverWarnings];
      const baseMsg =
        action === "update"
          ? `${nextDoc.key}가 최신 상태로 덮어쓰기 업데이트되었습니다.`
          : `Jira 이슈 ${nextDoc.key}가 생성되어 새 탭으로 열렸습니다.`;
      const extraMsg = uploadedCount > 0 ? ` (다이어그램 이미지 ${uploadedCount}건 첨부·삽입 완료)` : "";
      const warnMsg = allWarnings.length > 0 ? ` · 참고: ${allWarnings.join(" / ")} (우측 '덮어쓰기 업데이트'로 첨부만 다시 시도할 수 있습니다)` : "";
      setNotice(`${baseMsg}${extraMsg}${warnMsg}`);

      if (nextDoc.browseUrl) {
        window.open(nextDoc.browseUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function copyRichFormat(openJira = false) {
    setError(null);
    const html = buildRichHtmlFromModel(model);
    const plain = buildCleanPlainFromModel(model);
    try {
      const mode = await copyRichHtmlToClipboard(html, plain);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
      setNotice(
        mode === "rich"
          ? "서식과 표가 클립보드에 복사되었습니다. Jira 설명칸에서 Ctrl+A → Ctrl+V로 붙여넣으세요."
          : "본문 텍스트가 클립보드에 복사되었습니다. Jira 설명칸에 Ctrl+V로 붙여넣으세요."
      );
      if (openJira && jiraConfig?.baseUrl) {
        window.open(jiraConfig.baseUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      setError(`클립보드 복사 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleAiSubmit() {
    if (!onAiRevise || aiBusy) return;
    setError(null);
    setNotice(null);
    try {
      await onAiRevise(aiInstruction.trim());
      setAiInstruction("");
      setNotice("AI가 문서를 다시 작성했습니다. 수정된 내용을 확인하고 Jira에 반영하세요.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI 재작성에 실패했습니다.");
    }
  }

  return (
    <article className={styles.sheet}>
      {/* ── Sleek 1-Line Toolbar: Project Badge + Issue Type Selector Only + Edit/Preview ── */}
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          {jiraConfig ? (
            <>
              <span className={styles.jiraBadgeOk}>
                <span className={styles.dotOk} />
                [{jiraConfig.projectKey}] {jiraConfig.projectName}
              </span>
              <label className={styles.typeSelectWrap}>
                이슈 유형
                <select
                  className={styles.typeSelect}
                  value={issueTypeId}
                  disabled={submitting || Boolean(publishedDoc)}
                  onChange={(e) => setIssueTypeId(e.target.value)}
                >
                  {availableTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.subtask ? " (하위 작업)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {willLinkParent && (
                <span className={styles.parentChip}>상위 이슈 {parentIssueKey} 자동 연결</span>
              )}
            </>
          ) : (
            <Link className={styles.connectLink} href={`/projects/${projectId}/settings`}>
              ⚠ Jira 미연결 · 프로젝트 설정에서 연결하기 →
            </Link>
          )}
        </div>

        <div className={styles.toolbarRight}>
          <div className={styles.segRow}>
            <button
              type="button"
              className={`${styles.segBtn} ${viewMode === "edit" ? styles.segBtnActive : ""}`}
              onClick={() => setViewMode("edit")}
            >
              편집 모드
            </button>
            <button
              type="button"
              className={`${styles.segBtn} ${viewMode === "preview" ? styles.segBtnActive : ""}`}
              onClick={() => setViewMode("preview")}
            >
              Jira 미리보기
            </button>
          </div>
        </div>
      </div>

      {/* ── Live Jira Custom Field Mapping & Metadata Strip (Priority / Labels / Dedicated Fields) ── */}
      {jiraConfig && (
        <div className={styles.fieldMapBar}>
          <div className={styles.fieldMapSummary}>
            <div className={styles.fieldMapChips}>
              {fieldsLoading ? (
                <span className={`${styles.fieldMapChip} ${styles.fieldMapChipMuted}`}>
                  Jira 전용 칸 조회 중...
                </span>
              ) : matchedCustomSlots.length > 0 ? (
                <>
                  <span>전용 칸 자동 분리:</span>
                  {matchedCustomSlots.map((m) => (
                    <span key={m.slot} className={styles.fieldMapChip}>
                      {m.label} → {m.fieldName}
                    </span>
                  ))}
                </>
              ) : (
                <span className={`${styles.fieldMapChip} ${styles.fieldMapChipMuted}`}>
                  {jiraFields.length > 0
                    ? `감지된 전용 칸 없음 (기본 설명칸 사용 · 커스텀 필드 ${customFieldOptions.length}개)`
                    : "Jira 필드 매핑 대기 중"}
                </span>
              )}
              {model.type === "detail-design" &&
                (model.classDiagram.trim() || model.seqAsIs.trim() || model.seqToBe.trim()) && (
                  <span className={styles.previewDiagramBadge}>
                    다이어그램 PNG 이미지 자동 변환·삽입
                  </span>
                )}
            </div>

            <button
              type="button"
              className={styles.fieldMapToggle}
              onClick={() => setFieldMapOpen((v) => !v)}
            >
              {fieldMapOpen ? "필드·속성 설정 접기 ▴" : "우선순위 · 레이블 · 칸 매핑 ▾"}
            </button>
          </div>

          {fieldMapOpen && (
            <div className={styles.fieldMapDrawer}>
              <div className={styles.fieldMapMetaRow}>
                <label className={styles.fieldMapLabel}>
                  우선순위 (Priority)
                  <select
                    className={styles.fieldMapSelect}
                    value={priorityId}
                    onChange={(e) => setPriorityId(e.target.value)}
                  >
                    <option value="">Jira 기본값 사용</option>
                    {priorityOptions.map((opt) => (
                      <option key={opt.id || opt.name} value={opt.id || ""}>
                        {opt.name || opt.value || opt.id}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={styles.fieldMapLabel}>
                  레이블 (Labels · 쉼표로 구분)
                  <input
                    className={styles.fieldMapInput}
                    value={labelsText}
                    onChange={(e) => setLabelsText(e.target.value)}
                    placeholder="예: reqops, vcs, amr"
                  />
                </label>
              </div>

              <div>
                <p className={styles.fieldMapHint} style={{ marginBottom: 8 }}>
                  사내 Jira의 <strong>{selectedType?.name || "선택된 이슈 유형"}</strong> 화면에서 조회된 전용 칸입니다. 각 항목을 전용 칸에 넣을지, 설명(description)에 합칠지 직접 바꿀 수 있으며 이 프로젝트에 자동 저장됩니다.
                </p>
                <div className={styles.fieldMapGrid}>
                  {deliverableSlots.map((slotDef) => {
                    const currentVal = fieldMapping[slotDef.slot] || "__description__";
                    return (
                      <label key={slotDef.slot} className={styles.fieldMapLabel}>
                        {slotDef.label}
                        <select
                          className={styles.fieldMapSelect}
                          value={currentVal}
                          onChange={(e) => handleOverrideChange(slotDef.slot, e.target.value)}
                        >
                          <option value="__description__">설명(description)에 포함</option>
                          {customFieldOptions.map((cf) => (
                            <option key={cf.id} value={cf.id}>
                              {cf.name} ({cf.id})
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Main Full-Width Document Canvas (Zero Inner Scrollbars!) ── */}
      {viewMode === "edit" ? (
        <div className={styles.body}>
          <div className={styles.titleBlock}>
            <div className={styles.titleKicker}>JIRA 이슈 제목 (SUMMARY)</div>
            <input
              className={styles.summaryInput}
              value={model.summary}
              onChange={(e) => update("summary", e.target.value)}
              placeholder="Jira 이슈 제목을 입력하세요"
            />
          </div>

          {/* 1) DEV ISSUE (Exact SEMES 6-item corporate template + comparison table) */}
          {model.type === "issue" && (
            <>
              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;요구사항 접수&gt;</span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 현상기록</span>
                    <span className={styles.itemHint}>줄바꿈마다 불릿 항목으로 정리됩니다</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.symptom}
                    placeholder="현재 발생 중인 현상이나 문제를 입력하세요"
                    onChange={(v) => update("symptom", v)}
                  />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 개선 요청사항</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.improvementReq}
                    placeholder="개선이 필요한 요구사항을 입력하세요"
                    onChange={(v) => update("improvementReq", v)}
                  />
                </div>
              </section>

              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;요구사항 개발&gt;</span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 변경 범위 입력</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.changeScope}
                    placeholder="변경 대상 모듈과 구현 범위를 입력하세요"
                    onChange={(v) => update("changeScope", v)}
                  />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 제약 사항 정의</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.constraintsNote}
                    placeholder="제약 조건 및 완료 기준을 입력하세요"
                    onChange={(v) => update("constraintsNote", v)}
                  />
                </div>
              </section>

              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;변경점 설계&gt;</span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 변경 전 (AS-IS)</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.beforeState}
                    placeholder="변경 전 상태를 입력하세요"
                    onChange={(v) => update("beforeState", v)}
                  />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 변경 후 (TO-BE)</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.afterState}
                    placeholder="변경 후 목표 상태를 입력하세요"
                    onChange={(v) => update("afterState", v)}
                  />
                </div>

                <div className={styles.tableWrap}>
                  <div className={styles.tableHeaderBar}>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={model.includeTable}
                        onChange={(e) => update("includeTable", e.target.checked)}
                      />
                      변경 전/후 비교 표 포함 (Jira 실제 표 렌더링)
                    </label>
                    <button type="button" className={styles.btnSecondary} onClick={addTableRow}>
                      + 행 추가
                    </button>
                  </div>
                  {model.includeTable && model.changeTable.length > 0 && (
                    <table className={styles.specTable}>
                      <thead>
                        <tr>
                          <th style={{ width: "22%" }}>항목</th>
                          <th style={{ width: "37%" }}>변경 전 (AS-IS)</th>
                          <th style={{ width: "37%" }}>변경 후 (TO-BE)</th>
                          <th style={{ width: "4%" }} />
                        </tr>
                      </thead>
                      <tbody>
                        {model.changeTable.map((row, idx) => (
                          <tr key={idx}>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.item}
                                minHeight={34}
                                placeholder="항목명"
                                onChange={(v) => updateTableRow(idx, "item", v)}
                              />
                            </td>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.before}
                                minHeight={34}
                                placeholder="변경 전"
                                onChange={(v) => updateTableRow(idx, "before", v)}
                              />
                            </td>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.after}
                                minHeight={34}
                                placeholder="변경 후"
                                onChange={(v) => updateTableRow(idx, "after", v)}
                              />
                            </td>
                            <td style={{ textAlign: "center", verticalAlign: "middle" }}>
                              <button
                                type="button"
                                className={styles.rowDelBtn}
                                title="행 삭제"
                                onClick={() => removeTableRow(idx)}
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </>
          )}

          {/* 2) SWVOC */}
          {model.type === "voc" && (
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <span className={styles.sectionTag}>&lt;SWVOC · 고객 요청 명세&gt;</span>
                <span className={styles.sectionLine} />
              </div>
              <div className={styles.itemBlock}>
                <div className={styles.itemTitle}>
                  <span>요청자</span>
                </div>
                <input
                  className={styles.singleInput}
                  value={model.requester}
                  placeholder="요청자 또는 고객 부서"
                  onChange={(e) => update("requester", e.target.value)}
                />
              </div>
              <div className={styles.itemBlock}>
                <div className={styles.itemTitle}>
                  <span>1. 고객 요청 내용</span>
                </div>
                <AutoTextarea
                  className={styles.autoTextarea}
                  value={model.requestContent}
                  minHeight={80}
                  onChange={(v) => update("requestContent", v)}
                />
              </div>
              <div className={styles.itemBlock}>
                <div className={styles.itemTitle}>
                  <span>2. 특이 사항</span>
                </div>
                <AutoTextarea
                  className={styles.autoTextarea}
                  value={model.specialNotes}
                  onChange={(v) => update("specialNotes", v)}
                />
              </div>
            </section>
          )}

          {/* 3) Functional / Non-functional Requirements (FR / NFR) */}
          {(model.type === "functional" || model.type === "nonfunctional") && (
            <>
              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>
                    {model.type === "functional" ? "<기능 요구사항 (FR)>" : "<비기능 요구사항 (NFR)>"}
                  </span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 요구사항 개요</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.overview}
                    onChange={(v) => update("overview", v)}
                  />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 제약 조건</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.constraintsNote}
                    onChange={(v) => update("constraintsNote", v)}
                  />
                </div>
              </section>

              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;동작 시나리오 표&gt;</span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.tableWrap} style={{ marginTop: 0 }}>
                  <table className={styles.specTable}>
                    <thead>
                      <tr>
                        <th style={{ width: "110px" }}>구분</th>
                        <th style={{ width: "24%" }}>선행 조건</th>
                        <th style={{ width: "40%" }}>수행 시나리오</th>
                        <th>후행 조건</th>
                      </tr>
                    </thead>
                    <tbody>
                      {model.scenarios.map((row, idx) => (
                        <tr key={row.type}>
                          <td>
                            <span className={styles.scenarioBadge}>{row.label}</span>
                          </td>
                          <td>
                            <AutoTextarea
                              className={styles.cellTextarea}
                              value={row.precondition}
                              minHeight={44}
                              placeholder="선행 조건"
                              onChange={(v) => updateScenario(idx, "precondition", v)}
                            />
                          </td>
                          <td>
                            <AutoTextarea
                              className={styles.cellTextarea}
                              value={row.scenario}
                              minHeight={44}
                              placeholder="수행 시나리오"
                              onChange={(v) => updateScenario(idx, "scenario", v)}
                            />
                          </td>
                          <td>
                            <AutoTextarea
                              className={styles.cellTextarea}
                              value={row.postcondition}
                              minHeight={44}
                              placeholder="후행 조건"
                              onChange={(v) => updateScenario(idx, "postcondition", v)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {/* 4) Detail Design (DD) */}
          {model.type === "detail-design" && (
            <>
              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;상세 설계 (DD)&gt;</span>
                  <span className={styles.sectionLine} />
                </div>
                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 설계 개요</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={model.designDescription}
                    onChange={(v) => update("designDescription", v)}
                  />
                </div>
              </section>

              <section className={styles.section}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;다이어그램 (실시간 미리보기 + 코드 편집)&gt;</span>
                  <span className={styles.sectionLine} />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 클래스 다이어그램</span>
                  </div>
                  {model.classDiagram.trim() && (
                    <div className={styles.diagramBox}>
                      <MermaidDiagram appearance="jira" code={model.classDiagram} label="클래스 구조" copyable />
                    </div>
                  )}
                  <AutoTextarea
                    className={styles.codeTextarea}
                    value={model.classDiagram}
                    placeholder="Mermaid classDiagram 코드"
                    onChange={(v) => update("classDiagram", v)}
                  />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>3. 변경 전 시퀀스 (AS-IS)</span>
                  </div>
                  {model.seqAsIs.trim() && (
                    <div className={styles.diagramBox}>
                      <MermaidDiagram appearance="jira" code={model.seqAsIs} label="변경 전 처리 흐름" copyable />
                    </div>
                  )}
                  <AutoTextarea
                    className={styles.codeTextarea}
                    value={model.seqAsIs}
                    placeholder="Mermaid sequenceDiagram (AS-IS)"
                    onChange={(v) => update("seqAsIs", v)}
                  />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>4. 변경 후 시퀀스 (TO-BE)</span>
                  </div>
                  {model.seqToBe.trim() && (
                    <div className={styles.diagramBox}>
                      <MermaidDiagram appearance="jira" code={model.seqToBe} label="변경 후 처리 흐름" copyable />
                    </div>
                  )}
                  <AutoTextarea
                    className={styles.codeTextarea}
                    value={model.seqToBe}
                    placeholder="Mermaid sequenceDiagram (TO-BE)"
                    onChange={(v) => update("seqToBe", v)}
                  />
                </div>
              </section>
            </>
          )}
        </div>
      ) : (
        <div className={styles.previewBody}>
          <div className={styles.previewMeta}>
            {jiraConfig && (
              <span className={styles.previewMetaProject}>
                [{jiraConfig.projectKey}] {jiraConfig.projectName}
              </span>
            )}
            <span className={styles.previewMetaType}>
              이슈 유형: {selectedType?.name || publishedDoc?.issueTypeName || "미선택"}
            </span>
            {priorityId && (
              <span className={styles.previewMetaType}>
                우선순위: {priorityOptions.find((p) => p.id === priorityId)?.name || priorityId}
              </span>
            )}
            {labelsText.trim() && (
              <span className={styles.previewMetaType}>레이블: {labelsText.trim()}</span>
            )}
            {willLinkParent && (
              <span className={styles.previewMetaParent}>상위 이슈: {parentIssueKey}</span>
            )}
            <span className={styles.previewMetaStatus}>
              {publishedDoc ? `반영됨 · ${publishedDoc.key}` : "Jira 등록 미리보기"}
            </span>
          </div>
          <div className={styles.previewTitle}>{model.summary || issueTitle}</div>

          <div className={styles.previewFieldList}>
            {/* Description card */}
            <div className={styles.previewFieldCard}>
              <div className={styles.previewFieldHead}>
                <span>설명 (Description)</span>
                <span className={styles.previewFieldId}>description</span>
              </div>
              <div className={styles.previewFieldBody}>
                {matchedCustomSlots.length === 0 ? (
                  <div dangerouslySetInnerHTML={{ __html: buildRichHtmlFromModel(model) }} />
                ) : (
                  previewPayload.description || "(모든 항목이 전용 칸으로 분리되었습니다)"
                )}
              </div>
            </div>

            {/* Dedicated mapped custom text fields */}
            {Object.entries(previewPayload.extraFields)
              .filter(([fid]) => fid.startsWith("customfield_"))
              .map(([fid, val]) => (
                <div key={fid} className={styles.previewFieldCard}>
                  <div className={styles.previewFieldHead}>
                    <span>{fieldById.get(fid)?.name || fid}</span>
                    <span className={styles.previewFieldId}>{fid}</span>
                  </div>
                  <div className={styles.previewFieldBody}>{String(val ?? "")}</div>
                </div>
              ))}

            {/* Visual diagram cards (routed to Class Diagram / Sequence Diagram custom fields or description) */}
            {model.type === "detail-design" &&
              (model.classDiagram.trim() || model.seqAsIs.trim() || model.seqToBe.trim()) && (
                <>
                  {model.classDiagram.trim() && (
                    <div className={styles.previewFieldCard}>
                      <div className={styles.previewFieldHead}>
                        <span>
                          {fieldMapping.dd_class_diagram && fieldMapping.dd_class_diagram !== "__description__"
                            ? `${fieldById.get(fieldMapping.dd_class_diagram)?.name || "Class Diagram"} (전용 칸)`
                            : "Class Diagram (설명칸에 PNG 이미지 삽입)"}
                        </span>
                        <span className={styles.previewDiagramBadge}>
                          class-diagram.png 자동 첨부·렌더링
                        </span>
                      </div>
                      <div className={styles.previewFieldBody}>
                        <MermaidDiagram appearance="jira" code={model.classDiagram} label="Class Diagram" copyable />
                      </div>
                    </div>
                  )}
                  {(model.seqAsIs.trim() || model.seqToBe.trim()) && (
                    <div className={styles.previewFieldCard}>
                      <div className={styles.previewFieldHead}>
                        <span>
                          {fieldMapping.dd_seq_combined && fieldMapping.dd_seq_combined !== "__description__"
                            ? `${fieldById.get(fieldMapping.dd_seq_combined)?.name || "Sequence Diagram"} (전용 칸)`
                            : fieldMapping.dd_seq_tobe && fieldMapping.dd_seq_tobe !== "__description__"
                              ? `${fieldById.get(fieldMapping.dd_seq_tobe)?.name || "Sequence Diagram"} (전용 칸)`
                              : "Sequence Diagram (설명칸에 PNG 이미지 삽입)"}
                        </span>
                        <span className={styles.previewDiagramBadge}>
                          PNG 이미지 자동 첨부·렌더링
                        </span>
                      </div>
                      <div className={styles.previewFieldBody}>
                        <div className={styles.previewDiagrams}>
                          {model.seqAsIs.trim() && (
                            <MermaidDiagram appearance="jira" code={model.seqAsIs} label="Sequence Diagram (AS-IS)" copyable />
                          )}
                          {model.seqToBe.trim() && (
                            <MermaidDiagram appearance="jira" code={model.seqToBe} label="Sequence Diagram (TO-BE)" copyable />
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
          </div>

          <details className={styles.previewWikiDetails}>
            <summary>Jira API로 전송되는 필드별 최종 페이로드 보기</summary>
            <pre className={styles.previewWikiPre}>
              {JSON.stringify(
                {
                  summary: model.summary || issueTitle,
                  description: previewPayload.description,
                  extraFields: previewPayload.extraFields,
                  postAttachmentFields: previewPayload.postAttachmentFields,
                },
                null,
                2
              )}
            </pre>
          </details>
        </div>
      )}

      {/* ── Inline AI Revision Bar (for 4 artifacts) ── */}
      {onAiRevise && !disabled && (
        <div className={styles.aiBar}>
          <div className={styles.aiBarTop}>
            <span className={styles.aiTitle}>✦ AI 문서 보완 · 재생성</span>
            <button
              type="button"
              className={styles.btnSecondary}
              disabled={aiBusy}
              onClick={handleAiSubmit}
            >
              {aiBusy ? "AI 작성 중..." : "현재 문서 전체 AI 재생성"}
            </button>
          </div>
          <div className={styles.aiRow}>
            <input
              className={styles.aiInput}
              value={aiInstruction}
              disabled={aiBusy}
              placeholder="예: 예외 시나리오에 최소 SOC 미달 시 대기 큐 유지 조건을 추가해줘"
              onChange={(e) => setAiInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && aiInstruction.trim()) handleAiSubmit();
              }}
            />
            <button
              type="button"
              className={styles.btnAi}
              disabled={aiBusy || !aiInstruction.trim()}
              onClick={handleAiSubmit}
            >
              {aiBusy ? "반영 중..." : "AI 수정 반영"}
            </button>
          </div>
        </div>
      )}

      {error && <div className={styles.alertErr}>{error}</div>}
      {notice && (
        <div className={styles.alertOk}>
          <span>{notice}</span>
          {publishedDoc && (
            <a
              href={publishedDoc.browseUrl}
              target="_blank"
              rel="noreferrer"
              style={{ color: "#0052cc", textDecoration: "underline", fontWeight: 700 }}
            >
              {publishedDoc.key} 바로 열기 ↗
            </a>
          )}
        </div>
      )}

      {/* ── Clean Non-Overlapping Action Footer ── */}
      <footer className={styles.footer}>
        <div className={styles.footerLeft}>
          {publishedDoc ? (
            <a
              className={styles.publishedChip}
              href={publishedDoc.browseUrl}
              target="_blank"
              rel="noreferrer"
            >
              ✓ Jira 반영됨 · {publishedDoc.key} ({publishedDoc.issueTypeName}) ↗
            </a>
          ) : hasLocalDraft ? (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12.2,
                fontWeight: 700,
                color: "#92400e",
                background: "#fffbeb",
                border: "1px solid #fde68a",
                padding: "4px 10px",
                borderRadius: 999,
              }}
            >
              ● 수정 내용 자동 임시저장됨
              <button
                type="button"
                onClick={() => {
                  clearDocDraft(projectId, docKey);
                  setModel(baseModel);
                }}
                style={{
                  border: "none",
                  background: "transparent",
                  color: "#b45309",
                  textDecoration: "underline",
                  cursor: "pointer",
                  fontSize: 11.8,
                  fontWeight: 700,
                  padding: 0,
                }}
              >
                원본 복원
              </button>
            </span>
          ) : (
            <span style={{ fontSize: 12.5, color: "#64748b" }}>
              직접 수정하거나 AI로 보완한 뒤 Jira 미리보기·등록을 진행할 수 있습니다.
            </span>
          )}
        </div>

        <div className={styles.footerRight}>
          <button type="button" className={styles.btnSecondary} onClick={() => setPreviewModalOpen(true)}>
            Jira 미리보기
          </button>

          <button type="button" className={styles.btnGhost} onClick={() => copyRichFormat(false)}>
            {copied ? "✓ 서식 복사됨" : "서식(표) 복사"}
          </button>

          {!publishedDoc ? (
            <button
              type="button"
              className={styles.btnPrimary}
              disabled={submitting || !jiraConfig || !issueTypeId}
              onClick={() => publishToJira("create")}
            >
              {submitting ? "Jira에 올리는 중..." : "Jira에 올리고 바로 열기 ↗"}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={styles.btnGreen}
                disabled={submitting || !jiraConfig}
                onClick={() => publishToJira("update")}
              >
                {submitting ? "업데이트 중..." : `${publishedDoc.key} 덮어쓰기 업데이트`}
              </button>
              <button
                type="button"
                className={styles.btnGhost}
                disabled={submitting}
                onClick={() => onPublished(null)}
              >
                새 이슈로 다시
              </button>
            </>
          )}
        </div>
      </footer>

      {previewModalOpen && (
        <Modal
          title="Jira 등록 미리보기 (필드별 분리 확인)"
          wide
          onClose={() => setPreviewModalOpen(false)}
        >
          <div className={styles.previewMeta}>
            {jiraConfig && (
              <span className={styles.previewMetaProject}>
                [{jiraConfig.projectKey}] {jiraConfig.projectName}
              </span>
            )}
            <span className={styles.previewMetaType}>
              이슈 유형: {selectedType?.name || publishedDoc?.issueTypeName || "미선택"}
            </span>
            {priorityId && (
              <span className={styles.previewMetaType}>
                우선순위: {priorityOptions.find((p) => p.id === priorityId)?.name || priorityId}
              </span>
            )}
            {labelsText.trim() && (
              <span className={styles.previewMetaType}>레이블: {labelsText.trim()}</span>
            )}
            {willLinkParent && (
              <span className={styles.previewMetaParent}>상위 이슈: {parentIssueKey}</span>
            )}
            <span className={styles.previewMetaStatus}>
              {publishedDoc ? `반영됨 · ${publishedDoc.key}` : "등록 전 미리보기"}
            </span>
          </div>

          <div className={styles.previewTitle}>{model.summary || issueTitle}</div>

          <div className={styles.previewFieldList}>
            <div className={styles.previewFieldCard}>
              <div className={styles.previewFieldHead}>
                <span>설명 (Description)</span>
                <span className={styles.previewFieldId}>description</span>
              </div>
              <div className={styles.previewFieldBody}>
                {matchedCustomSlots.length === 0 ? (
                  <div dangerouslySetInnerHTML={{ __html: buildRichHtmlFromModel(model) }} />
                ) : (
                  previewPayload.description || "(모든 항목이 전용 칸으로 분리되었습니다)"
                )}
              </div>
            </div>

            {Object.entries(previewPayload.extraFields)
              .filter(([fid]) => fid.startsWith("customfield_"))
              .map(([fid, val]) => (
                <div key={fid} className={styles.previewFieldCard}>
                  <div className={styles.previewFieldHead}>
                    <span>{fieldById.get(fid)?.name || fid}</span>
                    <span className={styles.previewFieldId}>{fid}</span>
                  </div>
                  <div className={styles.previewFieldBody}>{String(val ?? "")}</div>
                </div>
              ))}

            {model.type === "detail-design" &&
              (model.classDiagram.trim() || model.seqAsIs.trim() || model.seqToBe.trim()) && (
                <>
                  {model.classDiagram.trim() && (
                    <div className={styles.previewFieldCard}>
                      <div className={styles.previewFieldHead}>
                        <span>
                          {fieldMapping.dd_class_diagram && fieldMapping.dd_class_diagram !== "__description__"
                            ? `${fieldById.get(fieldMapping.dd_class_diagram)?.name || "Class Diagram"} (전용 칸)`
                            : "Class Diagram (설명칸에 PNG 이미지 삽입)"}
                        </span>
                        <span className={styles.previewDiagramBadge}>
                          class-diagram.png 자동 첨부·렌더링
                        </span>
                      </div>
                      <div className={styles.previewFieldBody}>
                        <MermaidDiagram appearance="jira" code={model.classDiagram} label="Class Diagram" copyable />
                      </div>
                    </div>
                  )}
                  {(model.seqAsIs.trim() || model.seqToBe.trim()) && (
                    <div className={styles.previewFieldCard}>
                      <div className={styles.previewFieldHead}>
                        <span>
                          {fieldMapping.dd_seq_combined && fieldMapping.dd_seq_combined !== "__description__"
                            ? `${fieldById.get(fieldMapping.dd_seq_combined)?.name || "Sequence Diagram"} (전용 칸)`
                            : fieldMapping.dd_seq_tobe && fieldMapping.dd_seq_tobe !== "__description__"
                              ? `${fieldById.get(fieldMapping.dd_seq_tobe)?.name || "Sequence Diagram"} (전용 칸)`
                              : "Sequence Diagram (설명칸에 PNG 이미지 삽입)"}
                        </span>
                        <span className={styles.previewDiagramBadge}>
                          PNG 이미지 자동 첨부·렌더링
                        </span>
                      </div>
                      <div className={styles.previewFieldBody}>
                        <div className={styles.previewDiagrams}>
                          {model.seqAsIs.trim() && (
                            <MermaidDiagram appearance="jira" code={model.seqAsIs} label="Sequence Diagram (AS-IS)" copyable />
                          )}
                          {model.seqToBe.trim() && (
                            <MermaidDiagram appearance="jira" code={model.seqToBe} label="Sequence Diagram (TO-BE)" copyable />
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
          </div>

          <details className={styles.previewWikiDetails}>
            <summary>Jira API로 전송되는 필드별 최종 페이로드 보기</summary>
            <pre className={styles.previewWikiPre}>
              {JSON.stringify(
                {
                  summary: model.summary || issueTitle,
                  description: previewPayload.description,
                  extraFields: previewPayload.extraFields,
                  postAttachmentFields: previewPayload.postAttachmentFields,
                },
                null,
                2
              )}
            </pre>
          </details>

          <div className={styles.previewModalFooter}>
            <button type="button" className={styles.btnGhost} onClick={() => copyRichFormat(false)}>
              {copied ? "✓ 서식 복사됨" : "서식(표 포함) 복사"}
            </button>
            <div className={styles.previewModalActions}>
              <button type="button" className={styles.btnSecondary} onClick={() => setPreviewModalOpen(false)}>
                닫기
              </button>
              {!publishedDoc ? (
                <button
                  type="button"
                  className={styles.btnPrimary}
                  disabled={submitting || !jiraConfig || !issueTypeId}
                  onClick={async () => {
                    await publishToJira("create");
                    setPreviewModalOpen(false);
                  }}
                >
                  {submitting ? "Jira에 올리는 중..." : "이대로 Jira에 올리기 ↗"}
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.btnGreen}
                  disabled={submitting || !jiraConfig}
                  onClick={async () => {
                    await publishToJira("update");
                    setPreviewModalOpen(false);
                  }}
                >
                  {submitting ? "업데이트 중..." : `${publishedDoc.key} 덮어쓰기 업데이트`}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </article>
  );
}
