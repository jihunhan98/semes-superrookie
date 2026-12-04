"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../components/Header";
import ProjectSidebar from "../../components/ProjectSidebar";
import MembersCard from "../../components/MembersCard";
import ImpactComparisonDialog from "../../components/ImpactComparisonDialog";
import {
  getProject,
  listJiraTargets,
  listRequirements,
  type JiraTarget,
  type ProjectDetail,
  type RequirementSummary,
} from "../../lib/api";
import {
  loadProjectJiraConfig,
  loadPublishedJiraDocs,
  type ProjectJiraConfig,
  type PublishedJiraDoc,
} from "../../lib/jiraConfig";
import { useImpactEvents } from "../../lib/hooks/useImpactEvents";
import type { ImpactEvent } from "../../lib/api/monitoring";
import { getCurrentUser } from "../../lib/session";
import ui from "../../components/UnifiedWorkspace.module.css";

export default function ProjectHomePage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);

  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[] | null>(null);
  const [jiraTargets, setJiraTargets] = useState<JiraTarget[]>([]);
  const [localJira, setLocalJira] = useState<ProjectJiraConfig | null>(null);
  const [publishedDocs, setPublishedDocs] = useState<Record<string, PublishedJiraDoc>>({});
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedImpact, setSelectedImpact] = useState<ImpactEvent | null>(null);
  const { events, markRead } = useImpactEvents(projectId);

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      router.replace("/login");
      return;
    }
    if (!Number.isFinite(projectId)) return;

    const refreshLocalJira = () => {
      setLocalJira(loadProjectJiraConfig(projectId));
      setPublishedDocs(loadPublishedJiraDocs(projectId));
    };
    refreshLocalJira();
    window.addEventListener("reqops:jira-updated", refreshLocalJira);
    window.addEventListener("storage", refreshLocalJira);

    Promise.all([
      getProject(projectId, user.id),
      listRequirements(projectId, user.id),
      listJiraTargets(projectId, user.id).catch(() => []),
    ])
      .then(([project, rows, targets]) => {
        setDetail(project);
        setRequirements(rows);
        setJiraTargets(targets);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "프로젝트를 불러오지 못했습니다."));

    return () => {
      window.removeEventListener("reqops:jira-updated", refreshLocalJira);
      window.removeEventListener("storage", refreshLocalJira);
    };
  }, [projectId, router]);

  if (error) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${ui.page}`}>
          <p className="lmsg err">{error}</p>
        </main>
      </div>
    );
  }

  if (!detail || !requirements) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${ui.page}`}>
          <div className="placeholder">불러오는 중…</div>
        </main>
      </div>
    );
  }

  const isOwner = detail.role === "OWNER";
  const reqConfirmed = requirements.filter((item) => item.state === "CONFIRMED").length;
  const publishedCount = Object.keys(publishedDocs).length;
  const inProgress = requirements.length - reqConfirmed;
  const needsAttention = requirements.filter((item) => item.findingCount > 0).length;
  const topImpact = events[0] ?? null;

  return (
    <div className="appshell">
      <Header projectName={detail.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && <ProjectSidebar projectId={detail.id} projectName={detail.name} active="home" />}
        <main className={`main ${ui.page}`}>
          {/* Unified 1-Line Page Header */}
          <header className={ui.pageHead}>
            <div>
              <div className={ui.headLeft}>
                <h1 className={ui.pageTitle}>{detail.name}</h1>
                <span className={`${ui.statusPill} ${isOwner ? ui.statusPillBlue : ""}`}>
                  {isOwner ? "Owner" : "Member"}
                </span>
                {detail.customer && <span className={ui.statusPill}>고객사 · {detail.customer}</span>}
              </div>
              <p className={ui.pageSubtitle}>
                {detail.description || "요구사항 검토, 충돌 감지, 개발 산출물 도출 및 사내 Jira 연동을 한 곳에서 관리합니다."}
              </p>
            </div>
            <div className={ui.headRight}>
              <Link className={ui.btn} href={`/projects/${detail.id}/artifacts`}>
                개발 산출물 · Jira →
              </Link>
              <Link className={`${ui.btn} ${ui.btnPrimary}`} href={`/projects/${detail.id}/requirements/new`}>
                + 요구사항 등록
              </Link>
            </div>
          </header>

          {/* Unified 4 KPI Cards */}
          <section className={ui.kpiGrid4} aria-label="프로젝트 현황">
            <Link href={`/projects/${detail.id}/requirements`} className={ui.kpiCard}>
              <span className={ui.kpiLabel}>전체 요구사항</span>
              <b className={ui.kpiValue}>{requirements.length}</b>
              <span className={ui.kpiSub}>확정 {reqConfirmed}건 · 전체 목록 보기 →</span>
            </Link>
            <div className={`${ui.kpiCard} ${ui.kpiBlue}`}>
              <span className={ui.kpiLabel}>검토 · 합의 진행</span>
              <b className={ui.kpiValue}>{inProgress}</b>
              <span className={ui.kpiSub}>AI 검토 항목 {needsAttention}건 포함</span>
            </div>
            <div className={`${ui.kpiCard} ${events.length > 0 ? ui.kpiRed : ""}`}>
              <span className={ui.kpiLabel}>미확인 충돌 알림</span>
              <b className={ui.kpiValue}>{events.length}</b>
              <span className={ui.kpiSub}>{events.length > 0 ? "즉시 확인 필요" : "감지된 충돌 없음"}</span>
            </div>
            <Link href={`/projects/${detail.id}/artifacts`} className={`${ui.kpiCard} ${ui.kpiGreen}`}>
              <span className={ui.kpiLabel}>사내 Jira 발행 산출물</span>
              <b className={ui.kpiValue}>{publishedCount}</b>
              <span className={ui.kpiSub}>
                {localJira ? `[${localJira.projectKey}] 연결됨 · 허브 보기 →` : "개발 산출물 · Jira 허브 →"}
              </span>
            </Link>
          </section>

          {topImpact && (
            <section className="live-conflict-banner" role="status" aria-label="실시간 요구사항 충돌 알림" style={{ marginBottom: 18 }}>
              <div className="live-conflict-left">
                <span className="live-conflict-icon" aria-hidden="true">!</span>
                <div className="live-conflict-text">
                  <strong>영향 · 충돌 감지 ({events.length}건):</strong>{" "}
                  <code>{topImpact.data.reqKey}</code> 변경으로 기존 요구사항과 함께 확인할 항목이 발견되었습니다.
                </div>
              </div>
              <button type="button" className={`${ui.btn} ${ui.btnSm}`} onClick={() => setSelectedImpact(topImpact)}>
                바로 비교하기 →
              </button>
            </section>
          )}

          {/* 65/35 Split: Left Active Requirements & Jira Connection / Right Project Info & Members */}
          <div className={ui.split65}>
            <div className={ui.stack}>
              {/* Active Requirements Quick Access */}
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>진행 중인 요구사항 바로가기</span>
                  <Link href={`/projects/${detail.id}/requirements`} className={`${ui.btn} ${ui.btnSm}`}>
                    전체 {requirements.length}건 →
                  </Link>
                </div>
                {requirements.length > 0 ? (
                  <div>
                    {requirements.slice(0, 5).map((r) => {
                      const confirmed = r.state === "CONFIRMED";
                      const actionHref = confirmed
                        ? `/projects/${detail.id}/requirements/${r.id}/review`
                        : `/projects/${detail.id}/requirements/${r.id}/edit`;
                      const actionLabel = confirmed ? "산출물 · Jira →" : "검토 계속 →";
                      return (
                        <div key={r.id} className={ui.quickReqRow}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span className={ui.keyPill}>{r.reqKey}</span>
                              <span className={`${ui.statusPill} ${confirmed ? ui.statusPillGreen : ui.statusPillAmber}`}>
                                {r.stateLabel}
                              </span>
                              {r.findingCount > 0 && (
                                <span className={`${ui.statusPill} ${ui.statusPillBlue}`}>
                                  검토 항목 {r.findingCount}건
                                </span>
                              )}
                            </div>
                            <div className={ui.quickReqTitle}>
                              {r.title && r.title !== r.reqKey ? r.title : r.content}
                            </div>
                          </div>
                          <Link href={actionHref} className={`${ui.btn} ${ui.btnSm} ${confirmed ? ui.btnSoftBlue : ui.btnPrimary}`}>
                            {actionLabel}
                          </Link>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className={ui.cardBody}>
                    <p style={{ margin: 0, fontSize: 13.5, color: "#64748b" }}>
                      아직 등록된 요구사항이 없습니다. 우상단 <strong>+ 요구사항 등록</strong>으로 첫 요구사항을 시작해보세요.
                    </p>
                  </div>
                )}
              </section>

              {/* Synced Corporate Jira Connection Card (P0-1) */}
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>사내 Jira 연결 현황</span>
                  <span className={`${ui.statusPill} ${localJira || jiraTargets.length > 0 ? ui.statusPillGreen : ui.statusPillAmber}`}>
                    {localJira || jiraTargets.length > 0 ? "● 연결됨" : "미연결"}
                  </span>
                </div>
                <div className={ui.cardBody}>
                  {localJira ? (
                    <div className={ui.jiraConnectedCard}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span className={ui.jiraConnectedKey}>{localJira.projectKey}</span>
                          <strong style={{ fontSize: 14.5, color: "#0f172a" }}>{localJira.projectName}</strong>
                        </div>
                        <span style={{ fontSize: 12.5, color: "#475569" }}>
                          {localJira.baseUrl} · 인증 계정: {localJira.connectedUser} · 이슈 유형 {localJira.issueTypes.length}종 · Jira 발행 {publishedCount}건
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <a
                          className={`${ui.btn} ${ui.btnSm}`}
                          href={`${localJira.baseUrl}/projects/${encodeURIComponent(localJira.projectKey)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Jira 열기 ↗
                        </a>
                        <Link className={`${ui.btn} ${ui.btnSm}`} href={`/projects/${detail.id}/settings`}>
                          설정
                        </Link>
                      </div>
                    </div>
                  ) : jiraTargets.length > 0 ? (
                    <div className={ui.stack}>
                      {jiraTargets.map((target) => (
                        <div key={target.id} className={ui.jiraConnectedCard}>
                          <div>
                            <span className={ui.jiraConnectedKey}>{target.jiraProjectKey}</span>{" "}
                            <strong style={{ fontSize: 14 }}>{target.displayName}</strong>
                            <div style={{ fontSize: 12, color: "#64748b", marginTop: 3 }}>{target.baseUrl}</div>
                          </div>
                          <a
                            className={`${ui.btn} ${ui.btnSm}`}
                            href={`${target.baseUrl}/projects/${encodeURIComponent(target.jiraProjectKey)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Jira 열기 ↗
                          </a>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <p style={{ fontSize: 13, color: "#64748b", margin: 0 }}>
                        사내 Jira 프로젝트를 연결하면 개발 이슈와 산출물 4종을 원클릭으로 올릴 수 있습니다.
                      </p>
                      <Link className={`${ui.btn} ${ui.btnSoftBlue} ${ui.btnSm}`} href={`/projects/${detail.id}/settings`}>
                        Jira 연결 설정 →
                      </Link>
                    </div>
                  )}
                </div>
              </section>
            </div>

            <div className={ui.stack}>
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>프로젝트 정보</span>
                  {isOwner && (
                    <Link className={`${ui.btn} ${ui.btnSm}`} href={`/projects/${detail.id}/settings`}>
                      설정
                    </Link>
                  )}
                </div>
                <div className={ui.cardBody}>
                  <div className={ui.kvList}>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>프로젝트명</span>
                      <span className={ui.kvVal}>{detail.name}</span>
                    </div>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>고객사</span>
                      <span className={ui.kvVal}>{detail.customer || "—"}</span>
                    </div>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>설명</span>
                      <span className={ui.kvVal}>{detail.description || "—"}</span>
                    </div>
                  </div>
                </div>
              </section>

              <MembersCard projectId={detail.id} isOwner={isOwner} members={detail.members} initialToken={detail.token} />
            </div>
          </div>
        </main>
      </div>
      <ImpactComparisonDialog
        projectId={projectId}
        event={selectedImpact}
        onClose={() => setSelectedImpact(null)}
        onRead={markRead}
      />
    </div>
  );
}
