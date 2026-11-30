"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  confirmJiraIssue,
  openAllJiraIssues,
  openJiraIssue,
  pushJiraIssue,
  syncJiraIssue,
  type JiraIssueLink,
  type JiraSyncResult,
  type JiraTarget,
} from "../lib/api";
import styles from "./JiraFirstPanel.module.css";

type Props = {
  projectId: number;
  requirementId: number;
  userId: number;
  issueId: number;
  issueCount: number;
  targets: JiraTarget[];
  links: JiraIssueLink[];
  disabled?: boolean;
  confirmed?: boolean;
  onLinksChange: (next: JiraIssueLink[]) => void;
};

export default function JiraFirstPanel({
  projectId,
  requirementId,
  userId,
  issueId,
  issueCount,
  targets,
  links,
  disabled = false,
  confirmed = false,
  onLinksChange,
}: Props) {
  const [targetId, setTargetId] = useState<number>(() => targets[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [syncResult, setSyncResult] = useState<JiraSyncResult | null>(null);

  useEffect(() => {
    if (targets.length && !targets.some((t) => t.id === targetId)) {
      setTargetId(targets[0].id);
    }
  }, [targets, targetId]);

  useEffect(() => {
    setSyncResult(null);
    setMessage(null);
  }, [issueId, targetId]);

  const currentLink = links.find((l) => l.devIssueId === issueId && l.targetId === targetId) ?? null;
  const linkedCount = links.filter((l) => l.targetId === targetId).length;

  function upsertLinks(incoming: JiraIssueLink[]) {
    const merged = [...links];
    for (const item of incoming) {
      const idx = merged.findIndex((x) => x.targetId === item.targetId && x.devIssueId === item.devIssueId);
      if (idx >= 0) merged[idx] = item;
      else merged.push(item);
    }
    onLinksChange(merged);
  }

  async function handleOpenSingle() {
    if (!targetId || busy || disabled) return;
    setBusy(true);
    setMessage(null);
    try {
      const link = await openJiraIssue(projectId, requirementId, issueId, userId, targetId);
      upsertLinks([link]);
      window.open(link.url, "_blank", "noopener,noreferrer");
      setMessage({
        error: false,
        text: link.created
          ? `사내 Jira 초안(${link.jiraIssueKey})을 생성해 새 창으로 열었습니다. Jira에서 수정 후 ‘Jira 수정본 동기화’를 눌러주세요.`
          : `연결된 사내 Jira(${link.jiraIssueKey})를 새 창으로 열었습니다.`,
      });
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : "Jira 이슈를 열지 못했습니다." });
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenAll() {
    if (!targetId || busy || disabled) return;
    setBusy(true);
    setMessage(null);
    try {
      const created = await openAllJiraIssues(projectId, requirementId, userId, targetId);
      upsertLinks(created);
      const newly = created.filter((x) => x.created).length;
      setMessage({
        error: false,
        text: `개발 이슈 ${created.length}건이 사내 Jira에 연결되었습니다 (신규 초안 ${newly}건 생성). 각 이슈를 클릭해 Jira 창에서 바로 수정할 수 있습니다.`,
      });
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : "Jira 일괄 초안 생성에 실패했습니다." });
    } finally {
      setBusy(false);
    }
  }

  async function handleSync() {
    if (!targetId || !currentLink || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await syncJiraIssue(projectId, requirementId, issueId, userId, targetId);
      setSyncResult(result);
      setMessage({
        error: false,
        text: result.modifiedInJira
          ? `사내 Jira(${result.jiraIssueKey})에서 직접 수정된 변경 내역을 감지했습니다. 아래 Diff를 확인해주세요.`
          : `사내 Jira(${result.jiraIssueKey}) 최신 본문이 ReqOps 산출물과 동일합니다.`,
      });
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : "Jira 최신본 동기화에 실패했습니다." });
    } finally {
      setBusy(false);
    }
  }

  async function handlePush() {
    if (!targetId || !currentLink || busy || disabled) return;
    setBusy(true);
    setMessage(null);
    try {
      const updated = await pushJiraIssue(projectId, requirementId, issueId, userId, targetId);
      setSyncResult(null);
      setMessage({
        error: false,
        text: `ReqOps의 최신 AI 산출물을 사내 Jira(${updated.jiraIssueKey}) 본문에 반영했습니다.`,
      });
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : "Jira 본문 반영에 실패했습니다." });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmInJira() {
    if (!targetId || !currentLink || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await confirmJiraIssue(projectId, requirementId, issueId, userId, targetId, false);
      setMessage({
        error: false,
        text: res.transitioned
          ? `사내 Jira(${res.jiraIssueKey})에 reqops-confirmed 라벨을 적용하고 상태를 ‘${res.remoteStatus || "확정"}’으로 전환했습니다.`
          : `사내 Jira(${res.jiraIssueKey})에 reqops-confirmed 라벨을 적용했습니다. (현재 Jira 상태: ${res.remoteStatus || "유지"})`,
      });
      if (syncResult) {
        setSyncResult({ ...syncResult, remoteStatus: res.remoteStatus || syncResult.remoteStatus });
      }
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : "Jira 확정 반영에 실패했습니다." });
    } finally {
      setBusy(false);
    }
  }

  const changedLines = syncResult?.diffLines.filter((line) => line.kind !== "SAME") ?? [];

  return (
    <section className={styles.panel} aria-label="사내 Jira-First 연동">
      <div className={styles.topRow}>
        <div className={styles.brandGroup}>
          <span className={styles.jiraMark} aria-hidden="true">◆</span>
          <div className={styles.brandText}>
            <strong>사내 Jira-First 산출물 연동</strong>
            <span>
              {targets.length
                ? `초안 생성 즉시 사내 Jira 창에서 직접 수정하고 변경분을 동기화·확정합니다 (${linkedCount}/${issueCount}건 연결됨)`
                : "프로젝트 설정에서 사내 Jira 프로젝트를 등록하면 초안 생성·수정·확정을 바로 연동할 수 있습니다."}
            </span>
          </div>
        </div>

        {!targets.length ? (
          <div className={styles.emptyPrompt}>
            <Link href={`/projects/${projectId}/settings`}>프로젝트 설정에서 Jira 연결하기 →</Link>
          </div>
        ) : (
          <div className={styles.controls}>
            <select
              className={styles.select}
              aria-label="대상 Jira 프로젝트"
              value={targetId}
              disabled={busy}
              onChange={(e) => setTargetId(Number(e.target.value))}
            >
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.displayName} ({t.jiraProjectKey})
                </option>
              ))}
            </select>

            {currentLink ? (
              <>
                <a className={styles.keyLink} href={currentLink.url} target="_blank" rel="noopener noreferrer">
                  {currentLink.jiraIssueKey} Jira 창에서 수정 ↗
                </a>
                <button type="button" className={styles.btn} disabled={busy} onClick={handleSync}>
                  ↻ Jira 수정본 동기화
                </button>
                <button type="button" className={styles.btn} disabled={busy || disabled} onClick={handlePush}>
                  AI 수정본 Jira 반영
                </button>
                <button type="button" className={`${styles.btn} ${styles.btnGreen}`} disabled={busy} onClick={handleConfirmInJira}>
                  ✓ Jira 확정 전환
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnJira}`}
                  disabled={busy || disabled}
                  onClick={handleOpenSingle}
                >
                  {busy ? "Jira 생성 중…" : confirmed ? "◆ Jira에 확정 이슈 등록 ↗" : "◆ Jira 초안 생성 후 열기 ↗"}
                </button>
                {issueCount > 1 && (
                  <button type="button" className={styles.btn} disabled={busy || disabled} onClick={handleOpenAll}>
                    전체 {issueCount}건 Jira 초안 일괄 생성
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {message && (
        <div className={`${styles.feedback} ${message.error ? styles.feedbackErr : styles.feedbackOk}`} role={message.error ? "alert" : "status"}>
          {message.text}
        </div>
      )}

      {syncResult && (
        <div className={styles.syncCard}>
          <div className={styles.syncHead}>
            <div className={styles.syncMeta}>
              <strong>{syncResult.jiraIssueKey} 동기화 결과</strong>
              <span className={styles.statusPill}>Jira 상태: {syncResult.remoteStatus || "미확인"}</span>
              <span className={`${styles.statusPill} ${syncResult.modifiedInJira ? styles.modifiedPill : styles.samePill}`}>
                {syncResult.modifiedInJira ? `Jira 직접 수정 ${changedLines.length}줄 감지` : "변경 없음"}
              </span>
              {syncResult.remoteAssignee && <span>담당자: {syncResult.remoteAssignee}</span>}
            </div>
            <a className={styles.keyLink} href={syncResult.url} target="_blank" rel="noopener noreferrer">
              사내 Jira 다시 열기 ↗
            </a>
          </div>
          {syncResult.modifiedInJira && (
            <div className={styles.diffList}>
              {syncResult.diffLines.slice(0, 120).map((line, index) => (
                <div
                  key={index}
                  className={
                    line.kind === "REMOVED"
                      ? styles.diffRemoved
                      : line.kind === "ADDED"
                        ? styles.diffAdded
                        : styles.diffSame
                  }
                >
                  {line.kind === "REMOVED" ? "- " : line.kind === "ADDED" ? "+ " : "  "}
                  {line.text || " "}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
