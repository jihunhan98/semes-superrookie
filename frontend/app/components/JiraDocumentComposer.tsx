"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AutoTextarea from "./AutoTextarea";
import MermaidDiagram from "./MermaidDiagram";
import Modal from "./Modal";
import {
  pickDefaultIssueType,
  type ProjectJiraConfig,
  type PublishedJiraDoc,
} from "../lib/jiraConfig";
import {
  buildCleanPlainFromModel,
  buildEditableModel,
  buildJiraWikiFromModel,
  buildRichHtmlFromModel,
  type ComparisonRow,
  type ComposerDocType,
  type EditableDocModel,
  type ScenarioRow,
} from "../lib/jiraFormatters";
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
  const [model, setModel] = useState<EditableDocModel>(() => buildEditableModel(docType, issueTitle, content));
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [issueTypeId, setIssueTypeId] = useState<string>("");
  const [aiInstruction, setAiInstruction] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Reset editable model when switching document tab/issue or after AI regeneration
  useEffect(() => {
    setModel(buildEditableModel(docType, issueTitle, content));
    setError(null);
    setNotice(null);
    setCopied(false);
  }, [docKey]);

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

  const selectedType = availableTypes.find((t) => t.id === issueTypeId);
  const willLinkParent = Boolean(selectedType?.subtask && parentIssueKey);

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
      const description = buildJiraWikiFromModel(model);
      const res = await fetch("/api/jira-test/issue", {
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
          summary: model.summary.trim() || issueTitle,
          description,
          issueKey: action === "update" ? publishedDoc?.key : undefined,
          parentKey: action === "create" && willLinkParent ? parentIssueKey ?? undefined : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Jira 업로드 실패 (HTTP ${res.status})`);
      }

      const nextDoc: PublishedJiraDoc = {
        key: data.key,
        browseUrl: data.browseUrl,
        issueTypeId,
        issueTypeName: selectedType?.name || publishedDoc?.issueTypeName || "이슈",
        projectKey: jiraConfig.projectKey,
        updatedAt: new Date().toISOString(),
      };
      onPublished(nextDoc);
      setNotice(
        action === "update"
          ? `${data.key}의 내용이 최신 상태로 덮어쓰기 업데이트되었습니다.`
          : `Jira 이슈 ${data.key}가 생성되어 새 탭으로 열렸습니다.`
      );
      if (data.browseUrl) {
        window.open(data.browseUrl, "_blank", "noopener,noreferrer");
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
            {willLinkParent && (
              <span className={styles.previewMetaParent}>상위 이슈: {parentIssueKey}</span>
            )}
            <span className={styles.previewMetaStatus}>
              {publishedDoc ? `반영됨 · ${publishedDoc.key}` : "Jira 등록 미리보기"}
            </span>
          </div>
          <div className={styles.previewTitle}>{model.summary || issueTitle}</div>
          <div className={styles.previewContent}>
            <div dangerouslySetInnerHTML={{ __html: buildRichHtmlFromModel(model) }} />
            {model.type === "detail-design" &&
              (model.classDiagram.trim() || model.seqAsIs.trim() || model.seqToBe.trim()) && (
                <div className={styles.previewDiagrams}>
                  {model.classDiagram.trim() && (
                    <MermaidDiagram appearance="jira" code={model.classDiagram} label="Class Diagram" copyable />
                  )}
                  {model.seqAsIs.trim() && (
                    <MermaidDiagram appearance="jira" code={model.seqAsIs} label="Sequence Diagram (AS-IS)" copyable />
                  )}
                  {model.seqToBe.trim() && (
                    <MermaidDiagram appearance="jira" code={model.seqToBe} label="Sequence Diagram (TO-BE)" copyable />
                  )}
                </div>
              )}
          </div>
          <details className={styles.previewWikiDetails}>
            <summary>Jira API로 전송되는 Wiki 마크업 원문 보기</summary>
            <pre className={styles.previewWikiPre}>{buildJiraWikiFromModel(model)}</pre>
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
          title="Jira 등록 미리보기"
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
            {willLinkParent && (
              <span className={styles.previewMetaParent}>상위 이슈: {parentIssueKey}</span>
            )}
            <span className={styles.previewMetaStatus}>
              {publishedDoc ? `반영됨 · ${publishedDoc.key}` : "등록 전 미리보기"}
            </span>
          </div>

          <div className={styles.previewTitle}>{model.summary || issueTitle}</div>

          <div className={styles.previewContent}>
            <div dangerouslySetInnerHTML={{ __html: buildRichHtmlFromModel(model) }} />
            {model.type === "detail-design" &&
              (model.classDiagram.trim() || model.seqAsIs.trim() || model.seqToBe.trim()) && (
                <div className={styles.previewDiagrams}>
                  {model.classDiagram.trim() && (
                    <MermaidDiagram appearance="jira" code={model.classDiagram} label="Class Diagram" copyable />
                  )}
                  {model.seqAsIs.trim() && (
                    <MermaidDiagram appearance="jira" code={model.seqAsIs} label="Sequence Diagram (AS-IS)" copyable />
                  )}
                  {model.seqToBe.trim() && (
                    <MermaidDiagram appearance="jira" code={model.seqToBe} label="Sequence Diagram (TO-BE)" copyable />
                  )}
                </div>
              )}
          </div>

          <details className={styles.previewWikiDetails}>
            <summary>Jira API로 전송되는 Wiki 마크업 원문 보기</summary>
            <pre className={styles.previewWikiPre}>{buildJiraWikiFromModel(model)}</pre>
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
