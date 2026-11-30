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
import { useImpactEvents } from "../../lib/hooks/useImpactEvents";
import type { ImpactEvent } from "../../lib/api/monitoring";
import { getCurrentUser } from "../../lib/session";

export default function ProjectHomePage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);

  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[] | null>(null);
  const [jiraTargets, setJiraTargets] = useState<JiraTarget[]>([]);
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
  }, [projectId, router]);

  if (error) {
    return (
      <div className="appshell">
        <Header />
        <main className="main">
          <p className="lmsg err">{error}</p>
        </main>
      </div>
    );
  }

  if (!detail || !requirements) {
    return (
      <div className="appshell">
        <Header />
        <main className="main">
          <div className="placeholder">불러오는 중…</div>
        </main>
      </div>
    );
  }

  const isOwner = detail.role === "OWNER";
  const reqConfirmed = requirements.filter((item) => item.state === "CONFIRMED").length;
  const deliverablesComplete = requirements.filter(
    (item) => item.workflow?.bundleState === "CONFIRMED" || (item.workflow?.step === 4 && item.workflow?.label?.includes("확정")),
  ).length;
  const inProgress = requirements.length - reqConfirmed;
  const needsAttention = requirements.filter((item) => item.findingCount > 0).length;
  const topImpact = events[0] ?? null;

  return (
    <div className="appshell">
      <Header projectName={detail.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && <ProjectSidebar projectId={detail.id} projectName={detail.name} active="home" />}
        <main className="main project-overview">
          <section className="project-hero">
            <div>
              <span className="section-kicker">PROJECT OVERVIEW</span>
              <div className="project-title-line">
                <h1>{detail.name}</h1>
                <span className={`role ${isOwner ? "own" : "mem"}`}>{isOwner ? "Owner" : "Member"}</span>
              </div>
              <p>{detail.description || "요구사항 검토, 충돌 모니터링, 개발 산출물 도출 및 사내 Jira 연동을 한 곳에서 관리합니다."}</p>
              {detail.customer && <span className="customer-pill">고객사 · {detail.customer}</span>}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Link className="btn" href={`/projects/${detail.id}/artifacts`}>개발 산출물 · Jira →</Link>
              <Link className="btn prim" href={`/projects/${detail.id}/requirements/new`}>＋ 요구사항 등록</Link>
            </div>
          </section>

          <section className="metric-grid" aria-label="프로젝트 현황">
            <Link href={`/projects/${detail.id}/requirements`} className="metric-card">
              <span>전체 요구사항</span>
              <b>{requirements.length}</b>
              <small>요구사항 확정 {reqConfirmed}건 · 목록 보기 →</small>
            </Link>
            <div className="metric-card blue">
              <span>검토 · 합의 진행</span>
              <b>{inProgress}</b>
              <small>AI 검토 항목 {needsAttention}건 포함</small>
            </div>
            <div className={`metric-card ${events.length > 0 ? "red" : "amber"}`}>
              <span>미확인 충돌 알림</span>
              <b>{events.length}</b>
              <small>{events.length > 0 ? "즉시 확인 필요" : "감지된 충돌 없음"}</small>
            </div>
            <Link href={`/projects/${detail.id}/artifacts`} className="metric-card green">
              <span>산출물 최종 확정</span>
              <b>{deliverablesComplete}</b>
              <small>개발 이슈·4종 산출물 완료 →</small>
            </Link>
          </section>

          {topImpact && (
            <section className="live-conflict-banner" role="status" aria-label="실시간 요구사항 충돌 알림">
              <div className="live-conflict-left">
                <span className="live-conflict-icon" aria-hidden="true">!</span>
                <div className="live-conflict-text">
                  <strong>영향 · 충돌 감지 ({events.length}건):</strong>{" "}
                  <code>{topImpact.data.reqKey}</code> 변경으로 기존 요구사항과 함께 확인할 항목이 발견되었습니다.
                </div>
              </div>
              <button type="button" className="btn sm" onClick={() => setSelectedImpact(topImpact)}>
                바로 비교하기 →
              </button>
            </section>
          )}

          <div className="project-info-grid">
            <div className="setcard">
              <div className="seth">프로젝트 정보 · 사내 Jira 연결</div>
              <div className="setb">
                <div className="frow"><span className="k">프로젝트명</span><span>{detail.name}</span></div>
                <div className="frow"><span className="k">고객사</span><span>{detail.customer || "—"}</span></div>
                <div className="frow"><span className="k">설명</span><span>{detail.description || "—"}</span></div>

                <div style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink)", marginBottom: 8 }}>
                    연결된 사내 Jira 프로젝트 ({jiraTargets.length})
                  </div>
                  {jiraTargets.length > 0 ? (
                    <div className="jira-quick-list">
                      {jiraTargets.map((target) => (
                        <a
                          key={target.id}
                          className="jira-quick-item"
                          href={`${target.baseUrl}/projects/${encodeURIComponent(target.jiraProjectKey)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <div>
                            <strong style={{ fontSize: 13, color: "#0f172a" }}>{target.displayName}</strong>
                            <div style={{ fontSize: 11.5, color: "#64748b" }}>{target.baseUrl}</div>
                          </div>
                          <span className="jira-quick-key">{target.jiraProjectKey} ↗</span>
                        </a>
                      ))}
                    </div>
                  ) : (
                    <p style={{ fontSize: 12.5, color: "#64748b", margin: "4px 0 0" }}>
                      아직 등록된 사내 Jira 프로젝트가 없습니다.
                    </p>
                  )}
                </div>

                {isOwner && (
                  <div style={{ marginTop: 14 }}>
                    <Link className="btn sm" href={`/projects/${detail.id}/settings`}>프로젝트 · Jira 설정</Link>
                  </div>
                )}
              </div>
            </div>
            <MembersCard projectId={detail.id} isOwner={isOwner} members={detail.members} initialToken={detail.token} />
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
