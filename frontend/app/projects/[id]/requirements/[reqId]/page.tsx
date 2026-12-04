"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../../components/Header";
import ProjectSidebar from "../../../../components/ProjectSidebar";
import RequirementImpactPanel from "../../../../components/RequirementImpactPanel";
import { getProject, getRequirement, type ProjectDetail, type RequirementDetail } from "../../../../lib/api";
import { useImpactEvents } from "../../../../lib/hooks/useImpactEvents";
import { getCurrentUser } from "../../../../lib/session";
import ui from "../../../../components/UnifiedWorkspace.module.css";

export default function RequirementDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string; reqId: string }>();
  const projectId = Number(params.id);
  const requirementId = Number(params.reqId);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [req, setReq] = useState<RequirementDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const { events: impactEvents } = useImpactEvents(projectId, requirementId);

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      router.replace("/login");
      return;
    }
    if (!Number.isFinite(projectId) || !Number.isFinite(requirementId)) return;
    Promise.all([getProject(projectId, user.id), getRequirement(projectId, requirementId, user.id)])
      .then(([p, r]) => {
        setProject(p);
        setReq(r);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "요구사항을 불러오지 못했습니다."));
  }, [projectId, requirementId, router]);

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

  if (!project || !req) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${ui.page}`}>
          <div className="placeholder">불러오는 중…</div>
        </main>
      </div>
    );
  }

  const completed =
    req.workflow?.bundleState === "CONFIRMED" ||
    (req.workflow?.step === 4 && req.workflow?.label?.includes("확정"));
  const isConfirmed = req.state === "CONFIRMED";

  return (
    <div className="appshell">
      <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && (
          <ProjectSidebar projectId={project.id} projectName={project.name} active="requirements" />
        )}
        <main className={`main ${ui.page}`}>
          <div className={ui.crumb}>
            <Link href={`/projects/${project.id}/requirements`}>요구사항</Link>
            <span>/</span>
            <span>{req.reqKey}</span>
          </div>

          {/* Unified Slim 1-Line Page Header (Zero Emojis) */}
          <header className={ui.pageHead}>
            <div className={ui.headLeft}>
              <span className={ui.keyPill}>{req.reqKey}</span>
              <h1 className={ui.pageTitle}>요구사항 명세 상세</h1>
              <span className={`${ui.statusPill} ${isConfirmed ? ui.statusPillGreen : ui.statusPillAmber}`}>
                {req.stateLabel}
              </span>
              {req.version && <span className={ui.versionPill}>v{req.version}</span>}
            </div>

            <div className={ui.headRight}>
              <div className={ui.segTabs} role="tablist">
                <span className={`${ui.segTab} ${ui.segTabActive}`}>본문</span>
                <Link className={ui.segTab} href={`/projects/${project.id}/requirements/${req.id}/versions`}>
                  버전 이력 ({req.versions.length})
                </Link>
              </div>
              <Link className={ui.btn} href={`/projects/${project.id}/requirements/${req.id}/edit`}>
                수정하기
              </Link>
            </div>
          </header>

          {impactEvents.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <RequirementImpactPanel projectId={projectId} requirementId={requirementId} />
            </div>
          )}

          {/* 65/35 Unified Specification Sheet + Structured Right Sidebar */}
          <div className={ui.split65}>
            {/* Left: Clean Specification Document Card */}
            <section className={ui.card}>
              <div className={ui.cardHead}>
                <div className={ui.cardHeadTitle}>
                  <span>{req.version ? `확정 본문 v${req.version}` : "등록 원문"}</span>
                </div>
                <span className={ui.statusPill}>읽기 전용</span>
              </div>
              <div className={ui.cardBody}>
                <div className={ui.docText}>{req.content}</div>
              </div>
            </section>

            {/* Right: Next Action + Metadata + Customer Consensus */}
            <aside className={ui.stack}>
              {/* Current Workflow Next Step Card */}
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>진행 단계 · 다음 작업</span>
                  <span className={`${ui.statusPill} ${completed ? ui.statusPillGreen : ui.statusPillBlue}`}>
                    {completed ? "완료" : req.workflow?.label || req.stateLabel}
                  </span>
                </div>
                <div className={ui.cardBody} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div style={{ fontSize: 13.5, color: "#334155", lineHeight: 1.6 }}>
                    <strong style={{ color: "#0f172a", display: "block", marginBottom: 4 }}>
                      {completed
                        ? "개발 이슈와 산출물이 최종 확정되었습니다."
                        : req.workflow?.step === 4
                          ? "도출된 개발 이슈와 산출물을 검토하고 Jira에 등록하세요."
                          : isConfirmed
                            ? "요구사항이 확정되었습니다. 개발 이슈로 분할하거나 산출물을 검토하세요."
                            : "AI 검토 항목을 결정하고 고객 합의 후 확정하세요."}
                    </strong>
                    {req.workflow && (
                      <span>
                        개발 이슈 {req.workflow.issueCount}개 · 산출물 {req.workflow.artifactCount} /{" "}
                        {req.workflow.expectedArtifactCount}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {isConfirmed ? (
                      <>
                        {!completed && (
                          <Link
                            className={`${ui.btn} ${ui.btnPrimary}`}
                            href={`/projects/${project.id}/requirements/${req.id}/issues`}
                          >
                            개발 이슈 도출 →
                          </Link>
                        )}
                        <Link
                          className={`${ui.btn} ${completed ? ui.btnPrimary : ui.btnSoftBlue}`}
                          href={`/projects/${project.id}/requirements/${req.id}/review`}
                        >
                          {completed ? "확정 산출물 · Jira 보기 →" : "산출물 검토 · Jira →"}
                        </Link>
                      </>
                    ) : (
                      <Link
                        className={`${ui.btn} ${ui.btnPrimary}`}
                        href={`/projects/${project.id}/requirements/${req.id}/edit`}
                      >
                        검토 · 수정 계속하기 →
                      </Link>
                    )}
                  </div>
                </div>
              </section>

              {/* Metadata Card */}
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>기본 정보</span>
                </div>
                <div className={ui.cardBody}>
                  <div className={ui.kvList}>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>요청자</span>
                      <span className={ui.kvVal}>
                        {req.requesterDept ? `${req.requesterDept} · ` : ""}
                        {req.requesterName ?? "—"}
                      </span>
                    </div>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>담당자</span>
                      <span className={ui.kvVal}>{req.assigneeName ?? "—"}</span>
                    </div>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>등록일</span>
                      <span className={ui.kvVal}>{req.createdAt ?? "—"}</span>
                    </div>
                    <div className={ui.kvRow}>
                      <span className={ui.kvKey}>버전 이력</span>
                      <span className={ui.kvVal}>
                        <Link
                          href={`/projects/${project.id}/requirements/${req.id}/versions`}
                          style={{ color: "#0052cc", textDecoration: "none", fontWeight: 700 }}
                        >
                          총 {req.versions.length}건 비교 →
                        </Link>
                      </span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Customer Consensus Card */}
              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>고객 합의 기록</span>
                  {req.consensus && (
                    <span className={`${ui.statusPill} ${ui.statusPillGreen}`}>
                      {req.consensus.usedForVersion ? `✓ v${req.consensus.usedForVersion} 반영` : "✓ 합의 완료"}
                    </span>
                  )}
                </div>
                <div className={ui.cardBody}>
                  {req.consensus ? (
                    <div className={ui.kvList}>
                      <div className={ui.kvRow}>
                        <span className={ui.kvKey}>합의 방법</span>
                        <span className={ui.kvVal}>{req.consensus.method}</span>
                      </div>
                      <div className={ui.kvRow}>
                        <span className={ui.kvKey}>고객 담당자</span>
                        <span className={ui.kvVal}>{req.consensus.customerContact}</span>
                      </div>
                      <div className={ui.kvRow}>
                        <span className={ui.kvKey}>합의일</span>
                        <span className={ui.kvVal}>{req.consensus.agreedOn}</span>
                      </div>
                      {req.consensus.note && (
                        <div
                          style={{
                            marginTop: 4,
                            padding: "11px 13px",
                            borderRadius: 10,
                            background: "#f8fafc",
                            border: "1px solid #e2e8f0",
                            fontSize: 13,
                            lineHeight: 1.65,
                            color: "#1e293b",
                          }}
                        >
                          {req.consensus.note}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p style={{ margin: 0, fontSize: 13, color: "#64748b", lineHeight: 1.65 }}>
                      아직 고객 합의 기록이 없습니다. 상단 <strong>수정하기</strong> 화면에서 합의 내용을 기록하고 확정할 수 있습니다.
                    </p>
                  )}
                </div>
              </section>
            </aside>
          </div>
        </main>
      </div>
    </div>
  );
}
