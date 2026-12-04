"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../../components/Header";
import ProjectSidebar from "../../../../components/ProjectSidebar";
import RequirementImpactPanel from "../../../../components/RequirementImpactPanel";
import { getProject, getRequirement, type ProjectDetail, type RequirementDetail } from "../../../../lib/api";
import { useImpactEvents } from "../../../../lib/hooks/useImpactEvents";
import { getCurrentUser } from "../../../../lib/session";
import styles from "../../../../components/RequirementDetailV2.module.css";

function parseNumberedLines(content: string): Array<{ num: string; text: string }> | null {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const parsed: Array<{ num: string; text: string }> = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)[.)]\s+(.+)$/);
    if (!m) return null;
    parsed.push({ num: m[1], text: m[2] });
  }
  return parsed;
}

function deriveHeadline(req: RequirementDetail): string {
  const explicitTitle = req.title?.trim();
  if (explicitTitle && explicitTitle !== req.reqKey) {
    return explicitTitle;
  }
  const latestTitle = req.versions?.[0]?.title?.trim();
  if (latestTitle && latestTitle !== "최초 등록" && latestTitle !== "변경 없이 확정" && latestTitle !== "등록 본문 그대로 확정") {
    return latestTitle;
  }
  const firstLine = req.content
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^\d+[.)]\s*/, ""))
    .find(Boolean);
  if (!firstLine) return "요구사항 명세";
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
}

async function copyTextSafe(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback below for HTTP origins
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  try {
    ta.select();
    document.execCommand("copy");
  } finally {
    document.body.removeChild(ta);
  }
}

export default function RequirementDetailPage() {
  const router = useRouter();
  const params = useParams<{ id: string; reqId: string }>();
  const projectId = Number(params.id);
  const requirementId = Number(params.reqId);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [req, setReq] = useState<RequirementDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [copied, setCopied] = useState(false);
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

  const numberedItems = useMemo(() => (req ? parseNumberedLines(req.content) : null), [req]);

  if (error) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${styles.page}`}>
          <div className={styles.canvas}>
            <p className="lmsg err">{error}</p>
          </div>
        </main>
      </div>
    );
  }

  if (!project || !req) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${styles.page}`}>
          <div className={styles.canvas}>
            <div className="placeholder">불러오는 중…</div>
          </div>
        </main>
      </div>
    );
  }

  const isConfirmed = req.state === "CONFIRMED";
  const hasIssues = (req.workflow?.issueCount ?? 0) > 0;
  const completed =
    req.workflow?.bundleState === "CONFIRMED" ||
    (req.workflow?.step === 4 && req.workflow?.label?.includes("확정"));

  // Single state-aware primary CTA
  const primaryCta = !isConfirmed
    ? { label: "검토 · 수정 계속하기 →", href: `/projects/${project.id}/requirements/${req.id}/edit` }
    : !hasIssues
      ? { label: "개발 이슈 도출하기 →", href: `/projects/${project.id}/requirements/${req.id}/issues` }
      : { label: "산출물 · Jira 보기 →", href: `/projects/${project.id}/requirements/${req.id}/review` };

  const sortedVersions = [...(req.versions ?? [])].sort((a, b) => {
    const diff = Number(b.version) - Number(a.version);
    return Number.isFinite(diff) && diff !== 0 ? diff : String(b.version).localeCompare(String(a.version));
  });
  const latestVersion = sortedVersions[0];

  const consensusSummary = req.consensus
    ? `${req.consensus.agreedOn} ${req.consensus.method} · ${req.consensus.customerContact}${
        req.consensus.note ? ` — ${req.consensus.note}` : ""
      }`
    : "아직 등록된 고객 합의 기록이 없습니다";

  const versionSummary = latestVersion
    ? `최근 v${latestVersion.version} · ${latestVersion.title || "확정본"} (${latestVersion.createdAt ?? ""})`
    : "아직 확정 버전 이력이 없습니다";

  async function handleCopy() {
    if (!req) return;
    await copyTextSafe(req.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="appshell">
      <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && (
          <ProjectSidebar projectId={project.id} projectName={project.name} active="requirements" />
        )}
        <main className={`main ${styles.page}`}>
          <div className={styles.canvas}>
            <div className={styles.crumb}>
              <Link href={`/projects/${project.id}/requirements`}>요구사항</Link>
              <span>/</span>
              <span>{req.reqKey}</span>
            </div>

            {/* Clean Header: Title + 1-Line Meta Strip + ONE Single Primary CTA */}
            <header className={styles.docHeader}>
              <div className={styles.titleGroup}>
                <div className={styles.titleRow}>
                  <span className={styles.reqId}>{req.reqKey}</span>
                  <h1 className={styles.docTitle}>{deriveHeadline(req)}</h1>
                  <span className={isConfirmed ? styles.pillGreen : styles.pillAmber}>
                    ● {req.stateLabel}
                  </span>
                  {req.version && <span className={styles.pillVersion}>v{req.version}</span>}
                </div>

                <div className={styles.metaStrip}>
                  <span>
                    요청자{" "}
                    <b>
                      {req.requesterDept ? `${req.requesterDept} · ` : ""}
                      {req.requesterName ?? "—"}
                    </b>
                  </span>
                  <span className={styles.metaDot}>·</span>
                  <span>
                    담당자 <b>{req.assigneeName ?? "—"}</b>
                  </span>
                  <span className={styles.metaDot}>·</span>
                  <span>
                    등록 <b>{req.createdAt ?? "—"}</b>
                  </span>
                  {req.workflow && (
                    <>
                      <span className={styles.metaDot}>·</span>
                      <span>
                        개발 이슈 <b>{req.workflow.issueCount}건</b> · 산출물{" "}
                        <b>
                          {req.workflow.artifactCount}/{req.workflow.expectedArtifactCount}
                        </b>
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className={styles.headerActions}>
                <Link className={styles.btn} href={`/projects/${project.id}/requirements/${req.id}/edit`}>
                  수정하기
                </Link>
                <Link className={`${styles.btn} ${styles.btnPrimary}`} href={primaryCta.href}>
                  {primaryCta.label}
                </Link>
              </div>
            </header>

            {/* HERO: Spacious Single-Column Specification Document Paper Card */}
            <section className={styles.specCard} aria-label="요구사항 본문">
              <div className={styles.specHead}>
                <div className={styles.specHeadLeft}>
                  <span>{req.version ? "확정 요구사항 본문" : "등록 요구사항 원문"}</span>
                  <span className={styles.specReadonly}>
                    {req.version ? `v${req.version} · 읽기 전용` : "읽기 전용"}
                  </span>
                </div>
                <div className={styles.specHeadRight}>
                  {isConfirmed && hasIssues && !completed && (
                    <>
                      <Link
                        className={styles.quietLink}
                        href={`/projects/${project.id}/requirements/${req.id}/issues`}
                      >
                        이슈 분할 다시 보기
                      </Link>
                      <span className={styles.dividerPipe}>|</span>
                    </>
                  )}
                  <button type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={handleCopy}>
                    {copied ? "✓ 복사됨" : "본문 복사"}
                  </button>
                </div>
              </div>

              <div className={styles.specBody}>
                {numberedItems ? (
                  numberedItems.map((item) => (
                    <div key={`${item.num}-${item.text.slice(0, 12)}`} className={styles.specRow}>
                      <span className={styles.specNum}>{item.num}</span>
                      <p className={styles.specText}>{item.text}</p>
                    </div>
                  ))
                ) : (
                  <p className={styles.specPlain}>{req.content}</p>
                )}
              </div>
            </section>

            {/* Secondary Details: Collapsed by Default, Click to Expand */}
            <section className={styles.accordionStack} aria-label="부가 정보">
              {impactEvents.length > 0 && (
                <details className={`${styles.accordion} ${styles.accordionAlert}`}>
                  <summary>
                    <div className={styles.accLeft}>
                      <span className={styles.accArrow}>▶</span>
                      <span className={styles.accTitle}>연관 요구사항 충돌 알림</span>
                      <span className={styles.accPreview}>
                        기존 확정 요구사항과 함께 확인해야 할 영향 항목이 {impactEvents.length}건 있습니다
                      </span>
                    </div>
                    <div className={styles.accRight}>
                      <span className={styles.pillRed}>{impactEvents.length}건 확인 필요</span>
                    </div>
                  </summary>
                  <div className={styles.accBody}>
                    <RequirementImpactPanel projectId={projectId} requirementId={requirementId} />
                  </div>
                </details>
              )}

              <details className={styles.accordion}>
                <summary>
                  <div className={styles.accLeft}>
                    <span className={styles.accArrow}>▶</span>
                    <span className={styles.accTitle}>고객 합의 기록</span>
                    <span className={styles.accPreview}>{consensusSummary}</span>
                  </div>
                  <div className={styles.accRight}>
                    {req.consensus ? (
                      <span className={styles.pillGreen}>
                        {req.consensus.usedForVersion ? `✓ v${req.consensus.usedForVersion} 반영` : "✓ 합의 완료"}
                      </span>
                    ) : (
                      <span className={styles.specReadonly}>미기록</span>
                    )}
                  </div>
                </summary>
                <div className={styles.accBody}>
                  {req.consensus ? (
                    <>
                      <div className={styles.accMetaGrid}>
                        <span>
                          <b>합의 방법</b>
                          {req.consensus.method}
                        </span>
                        <span>
                          <b>고객 담당자</b>
                          {req.consensus.customerContact}
                        </span>
                        <span>
                          <b>합의일</b>
                          {req.consensus.agreedOn}
                        </span>
                        {req.consensus.recordedByName && (
                          <span>
                            <b>기록자</b>
                            {req.consensus.recordedByName}
                          </span>
                        )}
                      </div>
                      {req.consensus.note && <div className={styles.accNote}>{req.consensus.note}</div>}
                    </>
                  ) : (
                    <p style={{ margin: 0, fontSize: 13.2, color: "#64748b" }}>
                      아직 합의 기록이 없습니다. 우상단 <strong>수정하기</strong>에서 검토·확정 시 고객 합의를 기록할 수 있습니다.
                    </p>
                  )}
                </div>
              </details>

              <details className={styles.accordion}>
                <summary>
                  <div className={styles.accLeft}>
                    <span className={styles.accArrow}>▶</span>
                    <span className={styles.accTitle}>버전 이력</span>
                    <span className={styles.accPreview}>{versionSummary}</span>
                  </div>
                  <div className={styles.accRight}>
                    <span className={styles.pillVersion}>총 {sortedVersions.length}건</span>
                  </div>
                </summary>
                <div className={styles.accBody}>
                  {sortedVersions.length > 0 ? (
                    <>
                      <div className={styles.verList}>
                        {sortedVersions.map((v, i) => (
                          <div key={v.version} className={styles.verRow}>
                            <div className={styles.verRowLeft}>
                              <span className={i === 0 ? styles.pillVersion : styles.specReadonly}>
                                v{v.version}
                              </span>
                              <span>{v.title || "확정본"}</span>
                            </div>
                            <span className={styles.verDate}>{v.createdAt ?? ""}</span>
                          </div>
                        ))}
                      </div>
                      <div>
                        <Link
                          className={styles.verLink}
                          href={`/projects/${project.id}/requirements/${req.id}/versions`}
                        >
                          버전별 변경 내용(Diff) 상세 비교 →
                        </Link>
                      </div>
                    </>
                  ) : (
                    <p style={{ margin: 0, fontSize: 13.2, color: "#64748b" }}>
                      아직 확정된 버전 이력이 없습니다.
                    </p>
                  )}
                </div>
              </details>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
