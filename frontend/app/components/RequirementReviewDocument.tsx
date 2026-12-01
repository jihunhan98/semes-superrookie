"use client";
import { useEffect, useRef } from "react";
import type { Finding, ProposalDecision } from "../lib/api";
import { placeholders } from "../lib/review/edits.mjs";
import styles from "./RequirementReviewDocument.module.css";

type Range = { id: number; start: number; end: number; kind: string };
type Props = {
  baseline: string;
  content: string;
  findings: Finding[];
  choices: Record<number, ProposalDecision>;
  ranges: Range[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  reqKey: string;
  error?: string | null;
};

function isConflictFinding(finding?: Finding) {
  return Boolean(finding && (finding.severity === "BLOCKING" || finding.conflictReqKey));
}

export default function RequirementReviewDocument({
  baseline,
  content,
  findings,
  choices,
  ranges,
  selectedId,
  onSelect,
  reqKey,
  error,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const findingById = new Map(findings.map((f) => [f.id, f]));
  const numbers = new Map(findings.map((f, i) => [f.id, i + 1]));

  const slots = placeholders(content);
  const safe = ranges.filter((r) => r.start >= 0 && r.end >= r.start && r.end <= content.length);
  const edges = [
    ...new Set([0, content.length, ...safe.flatMap((r) => [r.start, r.end]), ...slots.flatMap((r) => [r.start, r.end])]),
  ].sort((a, b) => a - b);

  useEffect(() => {
    if (selectedId == null) return;
    const el = containerRef.current?.querySelector<HTMLElement>(`[data-review-id="${selectedId}"]`);
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 80 || rect.bottom > window.innerHeight - 100) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [selectedId]);

  const appliedCount = findings.filter((f) => choices[f.id]?.action === "APPLY" || choices[f.id]?.action === "EDIT").length;
  const keptCount = findings.filter((f) => choices[f.id]?.action === "EXCLUDE").length;
  const pendingCount = findings.length - appliedCount - keptCount;

  return (
    <section id="review-document" className={styles.document} aria-label="요구사항 원문 실시간 반영 미리보기">
      <header className={styles.head}>
        <div className={styles.headTitle}>
          <strong>요구사항 원문 (실시간 반영 미리보기)</strong>
          <span className={styles.reqKey}>{reqKey}</span>
        </div>
        <span className={styles.hint}>강조된 구절을 클릭하면 오른쪽에 상세가 뜹니다</span>
      </header>

      <div ref={containerRef} className={styles.body} data-review-document="result">
        {edges.map((start, i) => {
          const end = edges[i + 1] ?? start;
          const covering = safe.filter((r) => r.start <= start && r.end >= end && r.start !== r.end);
          const range =
            covering.find((r) => r.id === selectedId) ??
            covering.find((r) => ["ai", "manual"].includes(r.kind)) ??
            covering[0];
          const slot = slots.some((r) => r.start <= start && r.end >= end);
          const removed = safe.filter((r) => r.start === start && r.end === start && ["ai", "manual"].includes(r.kind));

          const finding = range ? findingById.get(range.id) : undefined;
          const isStartOfRange = range ? start === range.start : false;
          const isChanged = range && (range.kind === "ai" || range.kind === "manual");
          const isKept = range && range.kind === "kept";
          const isConflict = range && range.kind === "pending" && isConflictFinding(finding);

          const kindClass = isChanged
            ? styles[range.kind as "ai" | "manual"]
            : isKept
              ? styles.kept
              : isConflict
                ? styles.conflict
                : styles.pending;

          const badgeClass = isChanged
            ? styles.badgeDone
            : isKept
              ? styles.badgeKept
              : isConflict
                ? styles.badgeConflict
                : styles.badgePending;

          const sliceText = content.slice(start, end);
          const targetSpan = finding?.targetSpan ?? "";
          const showInlineOld =
            Boolean(isChanged && isStartOfRange && targetSpan) &&
            targetSpan !== sliceText &&
            targetSpan.length <= 160 &&
            baseline.includes(targetSpan);

          return (
            <span key={start}>
              {removed.map((r) => {
                const removedFinding = findingById.get(r.id);
                return (
                  <button
                    type="button"
                    key={`del-${r.id}`}
                    data-review-id={r.id}
                    className={`${styles.mark} ${styles.deletion} ${r.id === selectedId ? styles.selected : ""}`}
                    onClick={() => onSelect(r.id)}
                    title="삭제 반영된 구절"
                  >
                    <span className={`${styles.badge} ${styles.badgeDone}`} aria-hidden="true">
                      ✓
                    </span>
                    {removedFinding?.targetSpan ? `${removedFinding.targetSpan} (삭제됨)` : `${numbers.get(r.id)}번 삭제됨`}
                  </button>
                );
              })}

              {start !== end &&
                (range ? (
                  <span
                    role="button"
                    tabIndex={0}
                    data-review-id={range.id}
                    onClick={() => onSelect(range.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(range.id);
                      }
                    }}
                    className={`${styles.mark} ${kindClass} ${range.id === selectedId ? styles.selected : ""} ${slot ? styles.placeholder : ""}`}
                    title={`${numbers.get(range.id)}번 검토 항목 보기`}
                  >
                    {isStartOfRange && (
                      <span className={`${styles.badge} ${badgeClass}`} aria-hidden="true">
                        {isChanged || isKept ? "✓" : numbers.get(range.id)}
                      </span>
                    )}
                    {showInlineOld && <span className={styles.oldInline}>{targetSpan}</span>}
                    <span className={isChanged ? styles.newInline : undefined}>{sliceText}</span>
                  </span>
                ) : (
                  <span className={slot ? styles.placeholder : undefined}>{sliceText}</span>
                ))}
            </span>
          );
        })}
      </div>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <footer className={styles.legendBar}>
        <div className={styles.legendItems}>
          <span>
            <i className={`${styles.dot} ${styles.dotPending}`} />
            검토 필요
          </span>
          <span>
            <i className={`${styles.dot} ${styles.dotConflict}`} />
            상충 주의
          </span>
          <span>
            <i className={`${styles.dot} ${styles.dotDone}`} />
            수정 반영됨
          </span>
          <span>
            <i className={`${styles.dot} ${styles.dotKept}`} />
            원문 유지
          </span>
        </div>
        <span>
          반영 {appliedCount} · 유지 {keptCount} · 남음 {pendingCount}
        </span>
      </footer>
    </section>
  );
}
