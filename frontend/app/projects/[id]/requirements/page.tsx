"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../components/Header";
import ProjectSidebar from "../../../components/ProjectSidebar";
import ImpactComparisonDialog from "../../../components/ImpactComparisonDialog";
import {
  getProject,
  listAssignees,
  listRequirements,
  type AssigneeCandidate,
  type ProjectDetail,
  type RequirementSummary,
} from "../../../lib/api";
import { useImpactEvents } from "../../../lib/hooks/useImpactEvents";
import type { ImpactEvent } from "../../../lib/api/monitoring";
import { getCurrentUser } from "../../../lib/session";
import { displayStep, STEP_LABELS } from "../../../lib/workflowDisplay";

type StateFilter = "ALL" | "OPEN" | "COMPLETED" | "CONFLICT";

function isCompleted(row: RequirementSummary) {
  return displayStep(row.state) === 3;
}

function stageProgress(row: RequirementSummary): { step: number; label: string; complete: boolean } {
  if (row.workflow?.step) {
    const complete = row.workflow.bundleState === "CONFIRMED" || (row.workflow.step === 4 && row.workflow.label.includes("확정"));
    return { step: row.workflow.step, label: `${row.workflow.step} · ${row.workflow.label}`, complete };
  }
  const s = displayStep(row.state);
  if (s === 3) return { step: 3, label: "3 · 도출 준비", complete: false };
  return { step: s, label: `${s} · ${STEP_LABELS[s - 1]}`, complete: false };
}

function friendlyStateLabel(row: RequirementSummary) {
  if (row.state === "PENDING_CONSENSUS") return "합의 기록됨 · 확정 대기";
  return row.stateLabel;
}

export default function RequirementListPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [rows, setRows] = useState<RequirementSummary[] | null>(null);
  const [assignees, setAssignees] = useState<AssigneeCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedImpact, setSelectedImpact] = useState<ImpactEvent | null>(null);
  const { events, markRead } = useImpactEvents(projectId);

  const [picked, setPicked] = useState<number[]>([]);
  const [stateFilter, setStateFilter] = useState<StateFilter>("ALL");
  const [query, setQuery] = useState("");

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
      listAssignees(projectId, user.id),
    ])
      .then(([p, reqs, people]) => {
        setProject(p);
        setRows(reqs);
        setAssignees(people);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "요구사항을 불러오지 못했습니다."));
  }, [projectId, router]);

  function toggleAssignee(userId: number) {
    setPicked((prev) => (prev.includes(userId) ? prev.filter((v) => v !== userId) : [...prev, userId]));
  }

  const impactReqIds = useMemo(() => new Set(events.map((e) => e.requirementId)), [events]);

  const visible = useMemo(() => {
    if (!rows) return [];
    return rows.filter((r) => {
      if (picked.length > 0 && (r.assigneeId === null || !picked.includes(r.assigneeId))) return false;
      if (stateFilter === "COMPLETED" && !isCompleted(r)) return false;
      if (stateFilter === "OPEN" && isCompleted(r)) return false;
      if (stateFilter === "CONFLICT" && !impactReqIds.has(r.id)) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        const hay = `${r.reqKey} ${r.title ?? ""} ${r.content} ${r.assigneeName ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, picked, stateFilter, query, impactReqIds]);

  const counts = useMemo(() => {
    const all = rows?.length ?? 0;
    const confirmed = rows?.filter(isCompleted).length ?? 0;
    const deliverablesDone = rows?.filter((r) => stageProgress(r).complete).length ?? 0;
    return { all, confirmed, open: all - confirmed, deliverablesDone };
  }, [rows]);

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

  if (!project || !rows) {
    return (
      <div className="appshell">
        <Header />
        <main className="main">
          <div className="placeholder">불러오는 중…</div>
        </main>
      </div>
    );
  }

  const topImpact = events[0] ?? null;

  return (
    <div className="appshell">
      <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && (
          <ProjectSidebar projectId={project.id} projectName={project.name} active="requirements" />
        )}
        <main className="main requirements-main">
          <section className="requirements-hero">
            <div>
              <span className="section-kicker">REQUIREMENTS WORKSPACE</span>
              <h1>요구사항 워크스페이스</h1>
              <p>AI 품질 검토, 요구사항 간 충돌 감지, 고객 합의 및 산출물 확정 진행률을 한눈에 관리합니다.</p>
            </div>
            <Link className="btn prim" href={`/projects/${project.id}/requirements/new`}>
              ＋ 요구사항 등록
            </Link>
          </section>

          <section className="requirement-metrics" aria-label="요구사항 현황">
            <div>
              <span>전체 요구사항</span>
              <b>{counts.all}</b>
            </div>
            <div>
              <span>검토 · 합의 진행</span>
              <b>{counts.open}</b>
            </div>
            <div className={events.length > 0 ? "danger" : ""}>
              <span>미확인 충돌 알림</span>
              <b>{events.length}</b>
            </div>
            <div className="success">
              <span>산출물 최종 확정</span>
              <b>{counts.deliverablesDone}</b>
            </div>
          </section>

          {topImpact && (
            <section className="live-conflict-banner" role="status" aria-label="충돌 알림 배너">
              <div className="live-conflict-left">
                <span className="live-conflict-icon" aria-hidden="true">!</span>
                <div className="live-conflict-text">
                  <strong>충돌 감지됨 ({events.length}건):</strong>{" "}
                  <code>{topImpact.data.reqKey}</code>와 기존 요구사항 간 확인이 필요한 항목이 있습니다.
                </div>
              </div>
              <button type="button" className="btn sm" onClick={() => setSelectedImpact(topImpact)}>
                바로 비교하기 →
              </button>
            </section>
          )}

          <div className="rqbar">
            <div className="seg">
              <button className={stateFilter === "ALL" ? "on" : ""} onClick={() => setStateFilter("ALL")}>
                전체 {counts.all}
              </button>
              <button className={stateFilter === "OPEN" ? "on" : ""} onClick={() => setStateFilter("OPEN")}>
                진행중 {counts.open}
              </button>
              <button className={stateFilter === "COMPLETED" ? "on" : ""} onClick={() => setStateFilter("COMPLETED")}>
                요구사항 확정 {counts.confirmed}
              </button>
              {events.length > 0 && (
                <button className={stateFilter === "CONFLICT" ? "on" : ""} onClick={() => setStateFilter("CONFLICT")}>
                  충돌 확인 {impactReqIds.size}
                </button>
              )}
            </div>
            <input
              className="srch"
              placeholder="🔍 제목·ID·내용·담당자로 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {assignees.length > 0 && (
            <div className="memfilter">
              <span className="mf-l">담당자</span>
              {assignees.map((a) => (
                <button
                  key={a.userId}
                  className={`mf-chip${picked.includes(a.userId) ? " on" : ""}`}
                  onClick={() => toggleAssignee(a.userId)}
                >
                  <span className="ck">✓</span>
                  {a.name}
                </button>
              ))}
              <span className="mf-note">
                {picked.length === 0 ? (
                  <>전체 담당자 표시 중</>
                ) : (
                  <>
                    {picked.length}명 선택 · <b>OR</b> 필터
                  </>
                )}
              </span>
            </div>
          )}

          {visible.length === 0 ? (
            <div className="placeholder">
              {rows.length === 0
                ? "아직 등록된 요구사항이 없습니다. “＋ 요구사항 등록”으로 첫 요구사항을 등록해보세요."
                : "조건에 맞는 요구사항이 없습니다."}
            </div>
          ) : (
            <div className="rqlist">
              {visible.map((r) => {
                const progress = stageProgress(r);
                const hasConflict = impactReqIds.has(r.id);
                const displayTitle = r.title && r.title !== r.reqKey ? r.title : r.content;
                return (
                  <Link key={r.id} className="rqrow" href={`/projects/${project.id}/requirements/${r.id}`}>
                    <span className="rmid">{r.reqKey}</span>
                    <span className="rtit">{displayTitle}</span>
                    <span className="rq-dots-wrap" title={`${progress.label} (${friendlyStateLabel(r)})`}>
                      <span className="rq-dots" aria-hidden="true">
                        {[1, 2, 3, 4].map((dot) => (
                          <span key={dot} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <i className={progress.complete ? "complete" : dot <= progress.step ? "done" : ""} />
                            {dot < 4 && (
                              <b className={progress.complete ? "complete" : dot < progress.step ? "done" : ""} />
                            )}
                          </span>
                        ))}
                      </span>
                      <span
                        className={`rq-stage-pill ${progress.complete ? "complete" : progress.step >= 2 ? "active" : ""}`}
                      >
                        {progress.label}
                      </span>
                    </span>
                    <span className="rt">
                      {hasConflict && <span className="rq-conflict-pill">충돌 확인</span>}
                      {r.version ? (
                        <span className="tagv">v{r.version}</span>
                      ) : r.findingCount > 0 ? (
                        <span className="rq-stage-pill warn">검출 {r.findingCount}</span>
                      ) : (
                        <span className="rq-stage-pill">{friendlyStateLabel(r)}</span>
                      )}
                      <span className="rasg">{r.assigneeName ?? "—"}</span>
                      <span className="rup">{r.updatedAt ?? ""}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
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
