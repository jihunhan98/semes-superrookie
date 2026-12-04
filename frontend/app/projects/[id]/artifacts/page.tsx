"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../components/Header";
import ProjectSidebar from "../../../components/ProjectSidebar";
import ReviewIcon from "../../../components/ReviewIcon";
import { getProject, listProjectJiraLinks, type JiraIssueLink, type ProjectDetail } from "../../../lib/api";
import { listDeliverables, type DeliverableGroup } from "../../../lib/api/v2";
import { devId } from "../../../lib/identifiers";
import {
  docSlotKey,
  loadProjectJiraConfig,
  loadPublishedJiraDocs,
  type ProjectJiraConfig,
  type PublishedJiraDoc,
} from "../../../lib/jiraConfig";
import { getCurrentUser } from "../../../lib/session";
import ui from "../../../components/UnifiedWorkspace.module.css";

type IssueRow = {
  requirementId: number;
  reqKey: string;
  reqTitle?: string | null;
  id: number;
  issueKey: string;
  title: string;
  summary: string;
  state: string;
  artifactTypes: string[];
};

const DELIVERABLE_SLOTS: Array<{ tab: string; label: string }> = [
  { tab: "issue", label: "개발이슈" },
  { tab: "voc", label: "SWVOC" },
  { tab: "functional", label: "기능" },
  { tab: "nonfunctional", label: "비기능" },
  { tab: "detail-design", label: "상세설계" },
];

const PAGE_SIZE = 25;

export default function ArtifactsPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [rows, setRows] = useState<DeliverableGroup[] | null>(null);
  const [jiraLinks, setJiraLinks] = useState<JiraIssueLink[]>([]);
  const [localJira, setLocalJira] = useState<ProjectJiraConfig | null>(null);
  const [publishedDocs, setPublishedDocs] = useState<Record<string, PublishedJiraDoc>>({});
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(0);
  const [recentlyConfirmed, setRecentlyConfirmed] = useState<number | null>(null);

  useEffect(() => {
    const small = window.matchMedia("(max-width:900px)");
    if (small.matches) setSidebarOpen(false);
  }, []);

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      router.replace("/login");
      return;
    }
    let active = true;
    const controller = new AbortController();
    setError(null);

    const refreshLocal = () => {
      setLocalJira(loadProjectJiraConfig(projectId));
      setPublishedDocs(loadPublishedJiraDocs(projectId));
    };
    refreshLocal();
    window.addEventListener("reqops:jira-updated", refreshLocal);
    window.addEventListener("storage", refreshLocal);

    Promise.all([
      getProject(projectId, user.id),
      listDeliverables(projectId, user.id, controller.signal),
      listProjectJiraLinks(projectId, user.id).catch(() => []),
    ])
      .then(([p, result, links]) => {
        if (!active) return;
        const safeRows = Array.isArray(result) ? result : [];
        const safeLinks = Array.isArray(links) ? links : [];
        setProject(p);
        setRows(safeRows);
        setJiraLinks(safeLinks);
        const confirmedId = Number(new URLSearchParams(window.location.search).get("confirmedReq"));
        const index = safeRows.flatMap((group) => group.issues.map(() => group.requirementId)).findIndex((id) => id === confirmedId);
        if (Number.isSafeInteger(confirmedId) && confirmedId > 0 && index >= 0) {
          setRecentlyConfirmed(confirmedId);
          setPage(Math.floor(index / PAGE_SIZE));
        }
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : "개발 이슈 목록을 불러오지 못했습니다.");
      });
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("reqops:jira-updated", refreshLocal);
      window.removeEventListener("storage", refreshLocal);
    };
  }, [projectId, router, retry]);

  const jiraByIssue = useMemo(() => {
    const map = new Map<number, JiraIssueLink>();
    for (const link of jiraLinks) {
      if (!map.has(link.devIssueId)) map.set(link.devIssueId, link);
    }
    for (const group of rows ?? []) {
      for (const issue of group.issues) {
        if (map.has(issue.id)) continue;
        const pub =
          publishedDocs[docSlotKey(group.requirementId, issue.id, "issue")] ??
          DELIVERABLE_SLOTS.map((s) => publishedDocs[docSlotKey(group.requirementId, issue.id, s.tab)]).find(Boolean);
        if (pub) {
          map.set(issue.id, {
            targetId: 0,
            devIssueId: issue.id,
            jiraIssueKey: pub.key,
            url: pub.browseUrl,
            created: false,
          });
        }
      }
    }
    return map;
  }, [jiraLinks, rows, publishedDocs]);

  const issues = useMemo<IssueRow[]>(
    () =>
      rows?.flatMap((group) =>
        group.issues.map((issue) => ({
          requirementId: group.requirementId,
          reqKey: group.reqKey,
          reqTitle: group.title,
          id: issue.id,
          issueKey: issue.issueKey,
          title: issue.title,
          summary: issue.summary,
          state: issue.state,
          artifactTypes: Array.isArray(issue.artifacts) ? issue.artifacts.map((a) => a.type) : [],
        })),
      ) ?? [],
    [rows],
  );

  const visible = useMemo(
    () =>
      issues.filter((issue) => {
        if (status === "confirmed" && issue.state !== "CONFIRMED") return false;
        if (status === "draft" && issue.state === "CONFIRMED") return false;
        if (status === "jira" && !jiraByIssue.has(issue.id)) return false;
        const term = query.trim().toLowerCase();
        const jiraKey = jiraByIssue.get(issue.id)?.jiraIssueKey ?? "";
        return (
          !term ||
          [devId(issue.id), issue.issueKey, jiraKey, issue.title, issue.summary, issue.reqKey, issue.reqTitle ?? ""]
            .join(" ")
            .toLowerCase()
            .includes(term)
        );
      }),
    [issues, query, status, jiraByIssue],
  );

  const confirmedCount = issues.filter((i) => i.state === "CONFIRMED").length;
  const totalPublishedDocs = Object.keys(publishedDocs).length;
  const linkedIssueCount = issues.filter((i) => jiraByIssue.has(i.id)).length;
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const selected = visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const issueLink = (issue: IssueRow, tab?: string) =>
    `/projects/${projectId}/requirements/${issue.requirementId}/review?issue=${issue.id}${tab ? `&artifact=${tab}` : ""}`;
  const confirmedGroup = rows?.find((group) => group.requirementId === recentlyConfirmed);

  return (
    <div className="appshell">
      <Header projectName={project?.name} onToggleSidebar={() => setSidebarOpen((value) => !value)} />
      <div className="body">
        {sidebarOpen && project && <ProjectSidebar projectId={projectId} projectName={project.name} active="artifacts" />}
        <main className={`main ${ui.page}`}>
          <div className={ui.crumb}>
            <Link href={`/projects/${projectId}`}>{project?.name ?? "프로젝트"}</Link>
            <span>/</span>
            <span>개발 산출물 · Jira</span>
          </div>

          <header className={ui.pageHead}>
            <div>
              <div className={ui.headLeft}>
                <h1 className={ui.pageTitle}>개발 산출물 · 사내 Jira 허브</h1>
                {localJira ? (
                  <span className={`${ui.statusPill} ${ui.statusPillGreen}`}>
                    ● [{localJira.projectKey}] {localJira.projectName}
                  </span>
                ) : (
                  <span className={`${ui.statusPill} ${ui.statusPillAmber}`}>Jira 미연결</span>
                )}
              </div>
              <p className={ui.pageSubtitle}>
                이슈별 개발이슈·SWVOC·기능·비기능·상세설계 5종 산출물과 사내 Jira 발행 현황을 한눈에 관리합니다.
              </p>
            </div>
            <div className={ui.headRight}>
              <Link className={ui.btn} href={`/projects/${projectId}/settings`}>
                Jira 프로젝트 설정
              </Link>
            </div>
          </header>

          {rows && (
            <section className={ui.kpiGrid3} aria-label="산출물 현황">
              <div className={ui.kpiCard}>
                <span className={ui.kpiLabel}>전체 개발 이슈</span>
                <b className={ui.kpiValue}>{issues.length}</b>
                <span className={ui.kpiSub}>확정 요구사항에서 도출된 이슈</span>
              </div>
              <div className={`${ui.kpiCard} ${ui.kpiGreen}`}>
                <span className={ui.kpiLabel}>확정 완료 이슈</span>
                <b className={ui.kpiValue}>{confirmedCount}</b>
                <span className={ui.kpiSub}>전체 {issues.length}건 중 {confirmedCount}건 확정</span>
              </div>
              <div className={`${ui.kpiCard} ${ui.kpiBlue}`}>
                <span className={ui.kpiLabel}>사내 Jira 발행 현황</span>
                <b className={ui.kpiValue}>{totalPublishedDocs || linkedIssueCount}</b>
                <span className={ui.kpiSub}>
                  {linkedIssueCount}개 이슈 연동 · 총 {totalPublishedDocs}종 산출물 발행
                </span>
              </div>
            </section>
          )}

          {confirmedGroup && (
            <div className="lmsg" role="status" style={{ marginBottom: 14 }}>
              <strong>{confirmedGroup.reqKey}</strong>
              {confirmedGroup.title && confirmedGroup.title !== confirmedGroup.reqKey ? ` (${confirmedGroup.title})` : ""}의
              개발 이슈와 산출물을 확정했습니다.{" "}
              {confirmedGroup.issues[0] && (
                <Link
                  href={issueLink({
                    ...confirmedGroup.issues[0],
                    requirementId: confirmedGroup.requirementId,
                    reqKey: confirmedGroup.reqKey,
                    reqTitle: confirmedGroup.title,
                    artifactTypes: confirmedGroup.issues[0].artifacts?.map((a) => a.type) ?? [],
                  })}
                >
                  확정한 이슈 상세 보기 →
                </Link>
              )}
            </div>
          )}

          {error ? (
            <div className={ui.card}>
              <div className={ui.cardBody}>
                <p className="lmsg err">{error}</p>
                <button className={ui.btn} onClick={() => setRetry((value) => value + 1)}>
                  다시 불러오기
                </button>
              </div>
            </div>
          ) : !rows || !project ? (
            <div className="placeholder">개발 이슈를 불러오는 중입니다…</div>
          ) : (
            <>
              {/* Clean Search & Filter Bar */}
              <div className={ui.filterBar}>
                <div className={ui.searchWrap}>
                  <span className={ui.searchIcon}>
                    <ReviewIcon name="search" size={16} />
                  </span>
                  <input
                    className={ui.searchInput}
                    aria-label="개발 이슈 검색"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPage(0);
                    }}
                    placeholder="이슈 제목, 요구사항 제목·ID 또는 Jira 키 검색"
                  />
                </div>
                <select
                  className={ui.select}
                  style={{ width: 170 }}
                  value={status}
                  aria-label="개발 이슈 상태 필터"
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setPage(0);
                  }}
                >
                  <option value="all">상태: 전체</option>
                  <option value="draft">검토 중</option>
                  <option value="confirmed">확정 완료</option>
                  <option value="jira">Jira 발행됨</option>
                </select>
                {(query || status !== "all") && (
                  <button
                    type="button"
                    className={ui.btn}
                    onClick={() => {
                      setQuery("");
                      setStatus("all");
                      setPage(0);
                    }}
                  >
                    필터 초기화
                  </button>
                )}
              </div>

              <section className={ui.card}>
                <div className={ui.cardHead}>
                  <span className={ui.cardHeadTitle}>개발 이슈 목록 ({visible.length}건)</span>
                  <span className={ui.cardHeadHint}>
                    선택·생성된 산출물 칩을 클릭하면 해당 문서의 Jira 작성 화면으로 바로 이동합니다
                  </span>
                </div>

                {selected.length === 0 ? (
                  <div className={ui.cardBody}>
                    <p style={{ margin: 0, fontSize: 13.5, color: "#64748b" }}>
                      {issues.length === 0
                        ? "아직 도출된 개발 이슈가 없습니다. 확정된 요구사항에서 개발 이슈를 먼저 분할해 주세요."
                        : "검색 조건에 맞는 개발 이슈가 없습니다."}
                    </p>
                  </div>
                ) : (
                  <div>
                    {selected.map((issue) => {
                      const jira = jiraByIssue.get(issue.id);
                      const isConfirmed = issue.state === "CONFIRMED";
                      const activeSlots = DELIVERABLE_SLOTS.filter(
                        (s) => s.tab === "issue" || issue.artifactTypes.includes(s.tab),
                      );
                      const publishedCountForIssue = activeSlots.filter((s) =>
                        Boolean(publishedDocs[docSlotKey(issue.requirementId, issue.id, s.tab)]),
                      ).length;

                      return (
                        <div key={issue.id} className={ui.hubRow}>
                          <div className={ui.hubRowMain}>
                            <div className={ui.hubRowMeta}>
                              <span className={ui.keyPill}>{issue.reqKey}</span>
                              {issue.reqTitle && issue.reqTitle !== issue.reqKey && (
                                <span style={{ fontFamily: "inherit", fontWeight: 600, color: "#475569" }}>
                                  {issue.reqTitle}
                                </span>
                              )}
                              <span>{devId(issue.id)}</span>
                              <span className={`${ui.statusPill} ${isConfirmed ? ui.statusPillGreen : ui.statusPillBlue}`}>
                                {isConfirmed ? "확정" : "검토 중"}
                              </span>
                              {publishedCountForIssue > 0 && (
                                <span className={`${ui.statusPill} ${ui.statusPillGreen}`}>
                                  Jira {publishedCountForIssue} / {activeSlots.length} 반영
                                </span>
                              )}
                            </div>

                            <Link href={issueLink(issue)} className={ui.hubRowTitle}>
                              {issue.title}
                            </Link>

                            {issue.summary && <p className={ui.hubRowSummary}>{issue.summary}</p>}

                            {/* Selected Deliverable Jira Status Chips */}
                            <div className={ui.deliverableDots}>
                              {activeSlots.map((slot) => {
                                const pub = publishedDocs[docSlotKey(issue.requirementId, issue.id, slot.tab)];
                                return (
                                  <Link
                                    key={slot.tab}
                                    href={issueLink(issue, slot.tab === "issue" ? undefined : slot.tab)}
                                    className={`${ui.docChip} ${pub ? ui.docChipPublished : ""}`}
                                    title={pub ? `${pub.key} 반영됨 (${pub.issueTypeName})` : `${slot.label} 작성하기`}
                                  >
                                    {pub ? `✓ ${slot.label} · ${pub.key}` : `○ ${slot.label}`}
                                  </Link>
                                );
                              })}
                            </div>
                          </div>

                          <div className={ui.hubRowActions}>
                            {jira?.url ? (
                              <a
                                href={jira.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`${ui.btn} ${ui.btnSoftBlue} ${ui.btnSm}`}
                              >
                                {jira.jiraIssueKey} ↗
                              </a>
                            ) : null}
                            <Link href={issueLink(issue)} className={`${ui.btn} ${ui.btnPrimary} ${ui.btnSm}`}>
                              산출물 · Jira 열기 →
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {pages > 1 && (
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10, marginTop: 16 }}>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm}`}
                    disabled={currentPage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    이전
                  </button>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "#475569" }}>
                    {currentPage + 1} / {pages}
                  </span>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnSm}`}
                    disabled={currentPage >= pages - 1}
                    onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                  >
                    다음
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
