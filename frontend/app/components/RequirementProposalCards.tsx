"use client";
import { useEffect, useState } from "react";
import type { Finding, ProposalDecision } from "../lib/api";
import ReviewIcon from "./ReviewIcon";
import ReviewMarkdown from "./ReviewMarkdown";
import styles from "./RequirementProposalCards.module.css";

type Props = {
  findings: Finding[];
  choices: Record<number, ProposalDecision>;
  selectedId: number | null;
  onSelect: (id: number) => void;
  onChange: (id: number, decision: ProposalDecision) => void;
  onDirtyChange: (dirty: boolean) => void;
  disabled: boolean;
};

function isConflict(f: Finding) {
  return f.severity === "BLOCKING" || Boolean(f.conflictReqKey);
}

export default function RequirementProposalCards({
  findings,
  choices,
  selectedId,
  onSelect,
  onChange,
  onDirtyChange,
  disabled,
}: Props) {
  const [candidates, setCandidates] = useState<Record<number, number>>({});
  const [editors, setEditors] = useState<Record<number, string>>({});

  const dirty = Object.entries(editors).some(
    ([id, text]) => choices[Number(id)]?.action !== "EDIT" || choices[Number(id)].replacement !== text,
  );
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  function closeEditor(id: number) {
    setEditors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function commit(id: number, d: ProposalDecision) {
    onChange(id, d);
    closeEditor(id);
  }

  if (!findings.length) {
    return (
      <section className={styles.empty} role="status">
        <span className={styles.emptyIcon}>
          <ReviewIcon name="check" size={24} />
        </span>
        <h2>수정할 검토 항목이 없습니다.</h2>
        <p>
          AI 검토 결과 본문에서 보완이 필요한 항목이 발견되지 않았습니다.
          <br />
          왼쪽 원문을 확인한 뒤 바로 확정할 수 있습니다.
        </p>
      </section>
    );
  }

  const index = Math.max(0, findings.findIndex((f) => f.id === selectedId));
  const f = findings[index];
  const d = choices[f.id];
  const excluded = d?.action === "EXCLUDE";
  const editing = Object.prototype.hasOwnProperty.call(editors, f.id);
  const candidate = candidates[f.id] ?? d?.proposalIndex ?? 0;
  const activeProposal = f.proposals?.[candidate];
  const hasDraft = editing && !(d?.action === "EDIT" && d.replacement === editors[f.id]);
  const conflict = isConflict(f);
  const isAppliedCurrentProposal = d?.action === "APPLY" && (d.proposalIndex ?? 0) === candidate;

  const afterPreviewText =
    d?.action === "EDIT" && d.replacement?.trim()
      ? d.replacement
      : activeProposal
        ? activeProposal.operation === "DELETE"
          ? "이 구절을 원문에서 삭제합니다."
          : activeProposal.after
        : null;

  const statusText =
    d?.action === "APPLY"
      ? "수정 반영됨"
      : d?.action === "EDIT"
        ? "직접 수정 반영됨"
        : excluded
          ? "원문 유지"
          : "검토 중";

  return (
    <div className={styles.wrap}>
      {/* Item Selector Chips */}
      <nav className={styles.chipBar} aria-label="검토 항목 선택">
        {findings.map((item, i) => {
          const itemDecision = choices[item.id];
          const itemConflict = isConflict(item);
          const isCurrent = item.id === f.id;
          const isEditingItem = Object.prototype.hasOwnProperty.call(editors, item.id);
          const isChanged = itemDecision?.action === "APPLY" || itemDecision?.action === "EDIT";
          const isKept = itemDecision?.action === "EXCLUDE";

          const prefix = isCurrent ? "●" : isChanged || isKept ? "✓" : itemConflict ? "!" : "";
          const label = item.conflictReqKey ? `${item.conflictReqKey} 상충` : item.findingType;
          const suffix = isCurrent ? " (검토 중)" : isChanged ? " (반영됨)" : isKept ? " (유지)" : "";

          const chipStateClass = isCurrent
            ? styles.chipActive
            : isChanged
              ? styles.chipDone
              : isKept
                ? styles.chipKept
                : itemConflict
                  ? styles.chipConflict
                  : "";

          return (
            <button
              type="button"
              key={item.id}
              aria-pressed={isCurrent}
              onClick={() => onSelect(item.id)}
              className={`${styles.chip} ${chipStateClass}`}
            >
              <span>
                {prefix ? `${prefix} ` : ""}
                {i + 1}. {label}
                {suffix}
              </span>
              {isEditingItem && <small className={styles.chipDraft}>작성 중</small>}
            </button>
          );
        })}
      </nav>

      {/* Focused Single-Column 3-Block Review Card */}
      <article data-review-card id={`finding-${f.id}`} className={styles.body}>
        {/* Block 1: 어디가 문제인가 */}
        <section className={styles.block} aria-label="어디가 문제인가">
          <div className={styles.blockHead}>
            <div className={styles.blockLabelRow}>
              <span className={`${styles.stepTag} ${conflict ? styles.stepWhereConflict : styles.stepWhere}`}>
                1. 어디가 문제인가
              </span>
              <span className={styles.metaText}>
                원문 {index + 1}번 · {f.findingType}
                {f.conflictReqKey ? ` · ${f.conflictReqKey} 상충` : ""}
              </span>
            </div>
            <span
              className={`${styles.statusPill} ${
                d?.action === "APPLY" || d?.action === "EDIT"
                  ? styles.statusPillDone
                  : excluded
                    ? styles.statusPillKept
                    : ""
              }`}
            >
              {(d?.action === "APPLY" || d?.action === "EDIT" || excluded) && <ReviewIcon name="check" size={12} />}
              {statusText}
            </span>
          </div>

          <div className={`${styles.quoteBox} ${conflict ? styles.quoteBoxConflict : ""}`}>
            “{f.targetSpan}”
          </div>

          {f.conflictReqKey && f.conflictQuote && (
            <div className={styles.conflictCompare}>
              <div className={styles.conflictCompareHeader}>
                <ReviewIcon name="alert" size={14} />
                기존 확정 요구사항 {f.conflictReqKey}와 상충
              </div>
              <p>“{f.conflictQuote}”</p>
            </div>
          )}
        </section>

        {/* Block 2: 왜 문제인가 */}
        <section className={styles.block} aria-label="왜 문제인가">
          <div className={styles.blockHead}>
            <span className={`${styles.stepTag} ${styles.stepWhy}`}>2. 왜 문제인가</span>
          </div>

          <div className={styles.whyBox}>
            <ReviewMarkdown text={f.reason || "이 구절의 구현 기준이 모호하거나 누락되어 개발자마다 다르게 구현할 위험이 있습니다."} />
            {f.interpretations && (
              <details className={styles.details}>
                <summary>상세 해석 차이 및 판단 근거 보기</summary>
                <div className={styles.detailsBody}>
                  <ReviewMarkdown text={f.interpretations} />
                </div>
              </details>
            )}
          </div>
        </section>

        {/* Block 3: 고치면 이렇게 변합니다 */}
        <section className={styles.block} aria-label="고치면 이렇게 변합니다">
          <div className={styles.blockHead}>
            <span className={`${styles.stepTag} ${styles.stepHow}`}>3. 고치면 이렇게 변합니다</span>

            {f.proposals && f.proposals.length > 1 && (
              <div className={styles.proposalTabs} role="radiogroup" aria-label="적용할 AI 수정안">
                {f.proposals.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    role="radio"
                    aria-checked={candidate === i}
                    disabled={disabled}
                    className={`${styles.proposalTab} ${candidate === i ? styles.proposalTabActive : ""}`}
                    onClick={() => setCandidates((prev) => ({ ...prev, [f.id]: i }))}
                  >
                    제안 {i + 1}
                    {p.label ? ` · ${p.label}` : ""}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={styles.diffBox}>
            <div className={styles.diffBefore}>
              <span className={`${styles.diffTag} ${styles.diffTagBefore}`}>변경 전</span>
              <div className={styles.diffBeforeText}>{f.targetSpan}</div>
            </div>

            {excluded ? (
              <div className={`${styles.diffAfter} ${styles.diffAfterMuted}`}>
                <span className={`${styles.diffTag} ${styles.diffTagMuted}`}>유지됨</span>
                <div className={styles.diffMutedText}>원문을 변경하지 않고 그대로 유지합니다.</div>
              </div>
            ) : afterPreviewText ? (
              <div className={styles.diffAfter}>
                <span className={`${styles.diffTag} ${styles.diffTagAfter}`}>
                  {d?.action === "EDIT" ? "직접 수정" : "변경 후"}
                </span>
                <div className={styles.diffAfterText}>
                  <ReviewMarkdown text={afterPreviewText} />
                </div>
              </div>
            ) : (
              <div className={`${styles.diffAfter} ${styles.diffAfterMuted}`}>
                <span className={`${styles.diffTag} ${styles.diffTagMuted}`}>직접 입력</span>
                <div className={styles.diffMutedText}>
                  완성된 AI 자동 수정안이 없습니다. 아래 <strong>‘직접 고치기’</strong>를 눌러 문장을 입력하거나{" "}
                  <strong>‘원문 유지’</strong>를 선택해주세요.
                </div>
              </div>
            )}
          </div>

          {f.suggestion && (!activeProposal || f.suggestion.trim() !== activeProposal.after?.trim()) && (
            <div className={styles.guidanceNote}>
              <ReviewMarkdown text={f.suggestion} />
            </div>
          )}
        </section>

        {/* Inline Custom Editor */}
        {editing && (
          <div data-proposal-custom className={styles.customEditor}>
            <label htmlFor={`custom-${f.id}`}>
              <ReviewIcon name="edit" size={14} />
              원문 구절을 대신할 문장 직접 입력
            </label>
            <textarea
              id={`custom-${f.id}`}
              rows={4}
              maxLength={12000}
              value={editors[f.id]}
              disabled={disabled}
              onChange={(e) => setEditors((prev) => ({ ...prev, [f.id]: e.target.value }))}
            />
            <div className={styles.customActions}>
              <small>
                {hasDraft ? "작성 중 · 반영 버튼을 눌러야 왼쪽 원문에 적용됩니다." : "현재 왼쪽 원문에 반영된 문장입니다."}
              </small>
              <div className={styles.customButtons}>
                <button type="button" className={styles.btn} disabled={disabled} onClick={() => closeEditor(f.id)}>
                  취소
                </button>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={disabled || !editors[f.id].trim()}
                  onClick={() => commit(f.id, { findingId: f.id, action: "EDIT", replacement: editors[f.id] })}
                >
                  <ReviewIcon name="check" size={14} />
                  직접 수정한 문장 반영
                </button>
              </div>
            </div>
          </div>
        )}

        {excluded && (
          <div className={styles.excludeNotice}>
            <ReviewIcon name="check" size={14} />
            원문을 유지합니다. 이 항목은 최종 본문을 바꾸지 않습니다.
          </div>
        )}
      </article>

      {/* Clean Footer: Prev / Next + 3 Primary Decisions */}
      <footer className={styles.footer}>
        <div className={styles.pager}>
          <button
            type="button"
            className={styles.btn}
            disabled={index === 0}
            onClick={() => onSelect(findings[index - 1].id)}
          >
            ← 이전
          </button>
          <span className={styles.pagerCount}>
            {index + 1} / {findings.length}
          </span>
          <button
            type="button"
            className={styles.btn}
            disabled={index === findings.length - 1}
            onClick={() => onSelect(findings[index + 1].id)}
          >
            다음 →
          </button>
        </div>

        <div className={styles.actionGroup}>
          <button
            type="button"
            className={`${styles.btn} ${excluded ? styles.btnExcluded : ""}`}
            disabled={disabled}
            aria-pressed={excluded}
            onClick={() => commit(f.id, { findingId: f.id, action: "EXCLUDE" })}
          >
            원문 유지
          </button>

          <button
            type="button"
            className={`${styles.btn} ${editing ? styles.btnActive : ""}`}
            disabled={disabled}
            aria-expanded={editing}
            onClick={() => {
              if (editing) {
                closeEditor(f.id);
              } else {
                setEditors((prev) => ({
                  ...prev,
                  [f.id]:
                    prev[f.id] ??
                    (d?.action === "EDIT"
                      ? d.replacement
                      : activeProposal?.operation === "DELETE"
                        ? f.targetSpan
                        : activeProposal?.after) ??
                    f.targetSpan ??
                    "",
                }));
              }
            }}
          >
            직접 고치기
          </button>

          {activeProposal && (
            <button
              type="button"
              className={`${styles.btn} ${isAppliedCurrentProposal ? styles.btnApplied : styles.btnPrimary}`}
              disabled={disabled}
              aria-pressed={isAppliedCurrentProposal}
              onClick={() => commit(f.id, { findingId: f.id, action: "APPLY", proposalIndex: candidate })}
            >
              ✓ {isAppliedCurrentProposal ? "이대로 반영됨" : "이대로 고치기"}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
