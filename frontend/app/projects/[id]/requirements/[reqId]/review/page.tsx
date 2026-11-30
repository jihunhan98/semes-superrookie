"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Header from "../../../../../components/Header";
import ProjectSidebar from "../../../../../components/ProjectSidebar";
import ReviewIcon from "../../../../../components/ReviewIcon";
import ArtifactDocument from "../../../../../components/ArtifactDocument";
import ArtifactRichText from "../../../../../components/ArtifactRichText";
import JiraFirstPanel from "../../../../../components/JiraFirstPanel";
import { ARTIFACT_TYPES } from "../../../../../lib/artifacts/document.mjs";
import { devId } from "../../../../../lib/identifiers";
import { confirmBundle, retryJob } from "../../../../../lib/api/v2";
import {
  confirmJiraIssue,
  getArtifact,
  getProject,
  getRequirement,
  listJiraIssueLinks,
  listJiraTargets,
  regenerateArtifact,
  type ArtifactDetail,
  type ArtifactTypeSlug,
  type JiraIssueLink,
  type JiraTarget,
  type ProjectDetail,
  type RequirementDetail,
  type User,
} from "../../../../../lib/api";
import { useBundle } from "../../../../../lib/hooks/useBundle";
import { getCurrentUser } from "../../../../../lib/session";
import "../../../../../components/jira/aui-9.12.0.scoped.css";
import styles from "../../../../../components/ArtifactReviewPage.module.css";
import frame from "../../../../../components/ArtifactWorkspace.module.css";

type Tab = "issue" | ArtifactTypeSlug;

function validTab(value: string | null): Tab {
  return ARTIFACT_TYPES.some((item) => item.type === value) ? (value as ArtifactTypeSlug) : "issue";
}

function date(value: string | null | undefined) {
  return value ? value.replace("T", " ").slice(0, 16) : "—";
}

export default function ReviewPage() {
  const params = useParams<{ id: string; reqId: string }>();
  const router = useRouter();
  const search = useSearchParams();
  const projectId = Number(params.id);
  const requirementId = Number(params.reqId);
  const query = search.toString();

  const [user, setUser] = useState<User | null>(null);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [requirement, setRequirement] = useState<RequirementDetail | null>(null);
  const [jiraTargets, setJiraTargets] = useState<JiraTarget[]>([]);
  const [jiraLinks, setJiraLinks] = useState<JiraIssueLink[]>([]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedIssue, setSelectedIssue] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>(validTab(search.get("artifact")));
  const [filter, setFilter] = useState("");
  const [wide, setWide] = useState(false);
  const sourceRef = useRef<HTMLDetailsElement>(null);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [requestDrafts, setRequestDrafts] = useState<Record<number, string>>({});
  const [targetDrafts, setTargetDrafts] = useState<Record<number, ArtifactTypeSlug[]>>({});
  const [requestNotice, setRequestNotice] = useState<{ issueId: number; error: boolean; text: string } | null>(null);
  const [revising, setRevising] = useState(false);
  const [revisionProgress, setRevisionProgress] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; document: ArtifactDetail | null; error: string | null } | null>(null);
  const cache = useRef(new Map<string, ArtifactDetail>());
  const pending = useRef(false);

  const { data, error, reload, accept } = useBundle(projectId, requirementId, user?.id);
  const requested = data?.issues.find((item) => String(item.id) === search.get("issue") || item.issueKey === search.get("issueKey"));
  const issue = data?.issues.find((item) => item.id === selectedIssue) ?? requested ?? data?.issues[0];
  const summary = issue?.artifacts.find((item) => item.type === activeTab);
  const documentKey =
    issue && summary && activeTab !== "issue"
      ? `${projectId}:${requirementId}:${issue.id}:${summary.id}:${activeTab}:${summary.revision}`
      : "";
  const doc = loaded?.key === documentKey ? loaded : null;
  const requestText = issue ? (requestDrafts[issue.id] ?? "") : "";
  const requestTargets = issue ? (targetDrafts[issue.id] ?? (activeTab === "issue" ? [] : [activeTab])) : [];

  useEffect(() => {
    setSelectedIssue(null);
    setActiveTab(validTab(new URLSearchParams(query).get("artifact")));
  }, [projectId, requirementId, query]);

  useEffect(() => {
    const media = window.matchMedia("(max-width:900px)");
    const sync = () => setSidebarOpen(!media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    let active = true;
    const current = getCurrentUser();
    if (!current) {
      router.replace("/login");
      return;
    }
    setUser(current);
    Promise.all([
      getProject(projectId, current.id),
      getRequirement(projectId, requirementId, current.id),
      listJiraTargets(projectId, current.id).catch(() => []),
      listJiraIssueLinks(projectId, requirementId, current.id).catch(() => []),
    ])
      .then(([p, r, targets, links]) => {
        if (!active) return;
        setProject(p);
        setRequirement(r);
        setJiraTargets(targets);
        setJiraLinks(links);
      })
      .catch((cause) => {
        if (active) setNotice({ error: true, text: cause.message });
      });
    return () => {
      active = false;
    };
  }, [projectId, requirementId, router]);

  useEffect(() => {
    if (!documentKey || !issue || !user || activeTab === "issue") return;
    let active = true;
    const saved = cache.current.get(documentKey);
    if (saved) {
      setLoaded({ key: documentKey, document: saved, error: null });
      return;
    }
    setLoaded({ key: documentKey, document: null, error: null });
    getArtifact(projectId, requirementId, issue.issueKey, activeTab, user.id)
      .then((document) => {
        cache.current.set(documentKey, document);
        if (active) setLoaded({ key: documentKey, document, error: null });
      })
      .catch((cause) => {
        if (active) {
          setLoaded({
            key: documentKey,
            document: null,
            error: cause instanceof Error ? cause.message : "산출물을 불러오지 못했습니다.",
          });
        }
      });
    return () => {
      active = false;
    };
  }, [documentKey, projectId, requirementId, issue?.issueKey, user?.id, activeTab, retry]);

  async function finish() {
    if (!data || !user || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const confirmed = await confirmBundle(projectId, requirementId, user.id, data.revision, crypto.randomUUID());
      if (confirmed.state !== "CONFIRMED") {
        throw new Error("서버에서 확정 완료 상태를 확인하지 못했습니다. 다시 조회해주세요.");
      }
      // Best-effort sync of Jira confirmation labels/transitions for already-linked Jira issues.
      for (const link of jiraLinks) {
        try {
          await confirmJiraIssue(projectId, requirementId, link.devIssueId, user.id, link.targetId, false);
        } catch {
          // Do not block ReqOps confirmation if Jira token is offline or transition is custom.
        }
      }
      accept(confirmed);
      router.push(`/projects/${projectId}/artifacts?confirmedReq=${requirementId}`);
    } catch (cause) {
      setNotice({ error: true, text: cause instanceof Error ? cause.message : "전체 확정하지 못했습니다." });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function retryGeneration() {
    if (!data?.generation || !user || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await retryJob(data.generation.id, user.id);
      await reload();
      setNotice({ error: false, text: "실패한 산출물을 다시 생성합니다." });
    } catch (cause) {
      setNotice({ error: true, text: cause instanceof Error ? cause.message : "재시도하지 못했습니다." });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const count = data?.issues.reduce((n, item) => n + ARTIFACT_TYPES.filter((type) => item.artifacts.some((d) => d.type === type.type)).length, 0) ?? 0;
  const expected = (data?.issues.length ?? 0) * 4;
  const confirmed = data?.state === "CONFIRMED";
  const incomplete = data?.state === "GENERATING" || Boolean(data?.generation && (data.generation.failed > 0 || data.generation.pending > 0)) || count < expected;
  const generating = data?.state === "GENERATING" || Boolean(data?.generation && ["QUEUED", "RUNNING", "RETRY_WAIT"].includes(data.generation.status));

  async function regenerateCurrent() {
    if (!issue || !user || !data || activeTab === "issue" || confirmed || generating || busy || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await regenerateArtifact(projectId, requirementId, issue.issueKey, activeTab, { userId: user.id, reason: "" });
      cache.current.clear();
      setLoaded(null);
      await reload();
      setRetry((value) => value + 1);
      setNotice({ error: false, text: "AI가 산출물을 다시 작성했습니다." });
    } catch (cause) {
      setNotice({ error: true, text: cause instanceof Error ? cause.message : "AI 산출물을 다시 생성하지 못했습니다." });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const unsentRequest = Object.values(requestDrafts).some((text) => Boolean(text.trim()));
  const visible = data?.issues.filter((item) => `${devId(item.id)} ${item.issueKey} ${item.title}`.toLowerCase().includes(filter.toLowerCase())) ?? [];
  const position = data?.issues.findIndex((item) => item.id === issue?.id) ?? 0;
  const activeLabel = ARTIFACT_TYPES.find((type) => type.type === activeTab);
  const issueHref = (id: number, tab?: ArtifactTypeSlug) =>
    `/projects/${projectId}/requirements/${requirementId}/review?issue=${id}${tab ? `&artifact=${tab}` : ""}`;

  function selectDocument(tab: Tab, id = issue?.id) {
    if (id === undefined) return;
    setSelectedIssue(id);
    setActiveTab(tab);
    const next = new URLSearchParams(search.toString());
    next.set("issue", String(id));
    next.delete("issueKey");
    if (tab === "issue") next.delete("artifact");
    else next.set("artifact", tab);
    router.push(`/projects/${projectId}/requirements/${requirementId}/review?${next}`, { scroll: false });
  }

  function chooseIssue(id: number) {
    selectDocument("issue", id);
  }

  function showSource() {
    if (sourceRef.current) {
      sourceRef.current.open = true;
      sourceRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function toggleRevisionTarget(type: ArtifactTypeSlug) {
    if (!issue) return;
    setTargetDrafts((previous) => {
      const selected = previous[issue.id] ?? (activeTab === "issue" ? [] : [activeTab]);
      return {
        ...previous,
        [issue.id]: selected.includes(type) ? selected.filter((item) => item !== type) : [...selected, type],
      };
    });
  }

  async function requestRevision() {
    if (!issue || !user || !data || confirmed || generating || busy || pending.current || !requestText.trim() || !requestTargets.length) return;
    const targetIssue = issue;
    const targets = [...requestTargets];
    const instruction = requestText.trim();
    pending.current = true;
    setBusy(true);
    setRevising(true);
    setRequestNotice(null);
    const succeeded: ArtifactTypeSlug[] = [];
    const failed: { type: ArtifactTypeSlug; message: string }[] = [];
    try {
      for (const [index, type] of targets.entries()) {
        setRevisionProgress(
          `${index + 1}/${targets.length} · ${ARTIFACT_TYPES.find((item) => item.type === type)?.label ?? type} 수정 초안 작성 중`,
        );
        try {
          const revised = await regenerateArtifact(projectId, requirementId, targetIssue.issueKey, type, {
            userId: user.id,
            reason: instruction,
          });
          const itemSummary = targetIssue.artifacts.find((item) => item.type === type);
          if (itemSummary) {
            const key = [projectId, requirementId, targetIssue.id, itemSummary.id, type, itemSummary.revision].join(":");
            cache.current.set(key, revised);
            if (activeTab === type) setLoaded({ key, document: revised, error: null });
          }
          succeeded.push(type);
        } catch (cause) {
          failed.push({ type, message: cause instanceof Error ? cause.message : "수정 요청에 실패했습니다." });
        }
      }
      if (succeeded.length) await reload();
      const label = (type: ArtifactTypeSlug) => ARTIFACT_TYPES.find((item) => item.type === type)?.label ?? type;
      if (failed.length) {
        setTargetDrafts((previous) => ({ ...previous, [targetIssue.id]: failed.map((item) => item.type) }));
        const successText = succeeded.length ? `${succeeded.map(label).join(" · ")} 수정 완료. ` : "";
        const failureText = failed.map((item) => `${label(item.type)}: ${item.message}`).join(" / ");
        setRequestNotice({
          issueId: targetIssue.id,
          error: true,
          text: `${successText}${failureText} 실패한 문서는 기존 내용이 유지됐습니다.`,
        });
      } else {
        setRequestDrafts((previous) => ({ ...previous, [targetIssue.id]: "" }));
        setTargetDrafts((previous) => ({ ...previous, [targetIssue.id]: activeTab === "issue" ? [] : [activeTab] }));
        setRequestNotice({
          issueId: targetIssue.id,
          error: false,
          text: `${succeeded.map(label).join(" · ")} 수정 초안을 만들었습니다. Jira에 연결된 이슈라면 상단 ‘AI 수정본 Jira 반영’으로 동기화하세요.`,
        });
      }
    } finally {
      pending.current = false;
      setBusy(false);
      setRevising(false);
      setRevisionProgress("");
    }
  }

  return (
    <div className={`appshell ${frame.frame}`}>
      <Header projectName={project?.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && project && !wide && <ProjectSidebar projectId={projectId} projectName={project.name} active="artifacts" />}
        <main className={`main jira-dc-ui ${styles.page}`}>
          <nav className={styles.breadcrumb} aria-label="현재 위치">
            <Link href={`/projects/${projectId}/artifacts`}>개발 산출물 · Jira</Link>
            <span>/</span>
            <Link href={`/projects/${projectId}/requirements/${requirementId}`}>{requirement?.reqKey ?? "요구사항"}</Link>
            <span>/</span>
            <span aria-current="page">산출물 검토 · {issue ? devId(issue.id) : "개발 이슈"}</span>
          </nav>

          <header className={styles.heading}>
            <div>
              <h1>산출물 검토 · 사내 Jira 연동</h1>
              <p>
                {requirement?.reqKey ?? "요구사항"} · 연결된 개발 이슈 {data?.issues.length ?? 0}개 · 산출물 {count} / {expected}
              </p>
            </div>
            <span
              className={`aui-lozenge aui-lozenge-subtle ${
                confirmed ? "aui-lozenge-success" : incomplete ? "aui-lozenge-moved" : "aui-lozenge-inprogress"
              }`}
            >
              {!data ? "불러오는 중" : confirmed ? "전체 확정 완료" : incomplete ? (data?.generation?.failed ? "생성 실패" : "생성 중") : "검토 중"}
            </span>
          </header>

          {!data || !project || !requirement ? (
            <div className={styles.loading} role={error || notice?.error ? "alert" : "status"}>
              {error ?? notice?.text ?? "산출물과 개발 이슈를 불러오는 중입니다."}
            </div>
          ) : (
            <>
              {incomplete && (
                <div
                  className={`aui-message ${data.generation?.failed ? "aui-message-warning" : "aui-message-info"} ${styles.generation}`}
                  role="status"
                >
                  <div>
                    <p className="title">
                      <strong>
                        {data.generation?.failed
                          ? "일부 산출물 생성에 실패했습니다."
                          : data.state === "GENERATING"
                            ? "산출물을 생성하고 있습니다."
                            : "아직 생성되지 않은 산출물이 있습니다."}
                      </strong>
                    </p>
                    <p>
                      준비된 문서는 지금 열어볼 수 있습니다.
                      {data.generation ? ` 생성 ${data.generation.succeeded} · 대기 ${data.generation.pending} · 실패 ${data.generation.failed}` : ""}
                    </p>
                  </div>
                  {Boolean(data.generation?.failed) && (
                    <button className="aui-button" disabled={busy} onClick={retryGeneration}>
                      실패한 산출물 재시도
                    </button>
                  )}
                </div>
              )}

              {issue && user && (
                <JiraFirstPanel
                  projectId={projectId}
                  requirementId={requirementId}
                  userId={user.id}
                  issueId={issue.id}
                  issueCount={data.issues.length}
                  targets={jiraTargets}
                  links={jiraLinks}
                  disabled={incomplete || generating}
                  confirmed={confirmed}
                  onLinksChange={setJiraLinks}
                />
              )}

              <div className={`${styles.workspace} ${wide ? styles.workspaceWide : ""} ${!sidebarOpen ? styles.navigationCollapsed : ""}`}>
                <details className={styles.navigator} open aria-label="개발 이슈 목록">
                  <summary className={styles.navigatorToggle}>
                    개발 이슈 선택 · {issue ? `${devId(issue.id)} ${issue.title}` : "이슈 없음"} <span>펼치기 / 접기</span>
                  </summary>
                  <div className={styles.navigatorContent}>
                    <div className={styles.navHeading}>
                      <h2>
                        개발 이슈 <span className="aui-badge">{data.issues.length}</span>
                      </h2>
                      <p>이슈별 4종 산출물 · Jira 키</p>
                    </div>
                    <label className={styles.search}>
                      <ReviewIcon name="search" size={16} />
                      <input
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        aria-label="개발 이슈 검색"
                        placeholder="ID 또는 제목 검색"
                      />
                    </label>
                    <div className={styles.issueList}>
                      {visible.map((item) => {
                        const ready = ARTIFACT_TYPES.filter((type) => item.artifacts.some((d) => d.type === type.type)).length;
                        const itemJira = jiraLinks.find((l) => l.devIssueId === item.id);
                        return (
                          <Link
                            key={item.id}
                            href={issueHref(item.id)}
                            className={`${styles.issueItem} ${issue?.id === item.id ? styles.selected : ""}`}
                            aria-current={issue?.id === item.id ? "page" : undefined}
                            onClick={(event) => {
                              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                              event.preventDefault();
                              chooseIssue(item.id);
                            }}
                          >
                            <div className={styles.issueMeta}>
                              <span>{devId(item.id)}</span>
                              {itemJira ? (
                                <span className={styles.issueJiraKey}>{itemJira.jiraIssueKey}</span>
                              ) : (
                                <small>{ready}/4</small>
                              )}
                            </div>
                            <h3>{item.title}</h3>
                            <div className={styles.docDots}>
                              {ARTIFACT_TYPES.map((type) => (
                                <span key={type.type} className={item.artifacts.some((d) => d.type === type.type) ? styles.dotReady : ""}>
                                  <i />
                                  {type.short}
                                </span>
                              ))}
                            </div>
                          </Link>
                        );
                      })}
                      {!visible.length && (
                        <p className={styles.navEmpty}>{data.issues.length ? "검색 결과가 없습니다." : "아직 개발 이슈가 없습니다."}</p>
                      )}
                    </div>
                  </div>
                </details>

                <section className={styles.reader} aria-label="개발 이슈 및 산출물 상세">
                  {issue ? (
                    <>
                      <header className={styles.readerHead}>
                        <div className={styles.readerMeta}>
                          <span className={styles.typeIcon}>
                            <ReviewIcon name="check" size={13} />
                          </span>
                          <span>{devId(issue.id)}</span>
                          <span>/</span>
                          <span>{requirement.reqKey}</span>
                          <span className={`aui-lozenge aui-lozenge-subtle ${confirmed ? "aui-lozenge-success" : "aui-lozenge-inprogress"}`}>
                            {confirmed ? "확정" : "검토 중"}
                          </span>
                        </div>
                        <h2>{issue.title}</h2>
                        <div className={styles.readerToolbar}>
                          <button type="button" className="aui-button" onClick={showSource}>
                            원문 근거
                          </button>
                          <button type="button" className="aui-button" aria-pressed={wide} onClick={() => setWide((v) => !v)}>
                            {wide ? "기본 보기" : "본문 넓게"}
                          </button>
                          {!confirmed && (
                            <Link className="aui-button aui-button-link" href={`/projects/${projectId}/requirements/${requirementId}/issues`}>
                              이슈 도출 화면
                            </Link>
                          )}
                          <span className={styles.savedDate}>
                            {activeTab === "issue" ? "개발 이슈" : doc?.document ? `저장 ${date(doc.document.updatedAt)}` : "산출물 문서"}
                          </span>
                        </div>
                      </header>

                      {/* Crisp Horizontal Pill Tabs for Issue + 4 Artifacts */}
                      <nav className={styles.pillTabBar} aria-label="산출물 종류 전환">
                        <button
                          type="button"
                          className={`${styles.pillTab} ${activeTab === "issue" ? styles.pillTabActive : ""}`}
                          onClick={() => selectDocument("issue")}
                        >
                          개발 이슈
                        </button>
                        {ARTIFACT_TYPES.map((type) => {
                          const ready = issue.artifacts.some((d) => d.type === type.type);
                          return (
                            <button
                              key={type.type}
                              type="button"
                              className={`${styles.pillTab} ${activeTab === type.type ? styles.pillTabActive : ""}`}
                              onClick={() => selectDocument(type.type as Tab)}
                            >
                              <span className={ready ? styles.tabReady : styles.tabMissing} aria-hidden="true" />
                              {type.label}
                            </button>
                          );
                        })}
                      </nav>

                      <div className={styles.readerBody}>
                        <div className={styles.paper}>
                          <div className={styles.paperTitle}>
                            <h3>{activeTab === "issue" ? "개발 이슈 설명" : activeLabel?.label}</h3>
                            <p>{activeTab === "issue" ? "현상과 개선 요구, 변경 범위를 정리합니다." : activeLabel?.description}</p>
                          </div>

                          {activeTab === "issue" ? (
                            <>
                              <ArtifactDocument
                                key={`issue-${issue.id}`}
                                type="issue"
                                content={{
                                  symptom: issue.symptom,
                                  improvementReq: issue.improvementReq,
                                  changeScope: issue.changeScope,
                                  constraintsNote: issue.constraintsNote,
                                  beforeState: issue.beforeState,
                                  afterState: issue.afterState,
                                }}
                              />
                              <section className={styles.issueDocuments} aria-label="연결된 산출물">
                                <h3>연결된 산출물 4종</h3>
                                <p>문서 제목을 선택하면 상세 내용을 확인하고 AI로 수정할 수 있습니다.</p>
                                <div className={styles.issueDocumentLinks}>
                                  {ARTIFACT_TYPES.map((type) => {
                                    const ready = issue.artifacts.some((d) => d.type === type.type);
                                    return (
                                      <Link
                                        key={type.type}
                                        href={issueHref(issue.id, type.type as ArtifactTypeSlug)}
                                        onClick={(event) => {
                                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                          event.preventDefault();
                                          selectDocument(type.type as Tab);
                                        }}
                                      >
                                        <span className={styles.documentIcon} aria-hidden="true">
                                          <ReviewIcon name="file" size={16} />
                                        </span>
                                        <span className={styles.documentLinkText}>
                                          <strong>{type.label}</strong>
                                          <small>{type.description}</small>
                                        </span>
                                        <span className={styles.documentLinkState}>{ready ? "열기" : "미생성"}</span>
                                        <span aria-hidden="true">›</span>
                                      </Link>
                                    );
                                  })}
                                </div>
                              </section>
                            </>
                          ) : !summary ? (
                            <div className={styles.documentEmpty}>
                              <ReviewIcon name="clock" size={28} />
                              <h4>아직 생성되지 않은 산출물입니다.</h4>
                              <p>생성이 완료되면 이 탭에서 바로 확인할 수 있습니다.</p>
                            </div>
                          ) : doc?.error ? (
                            <div className={styles.documentEmpty} role="alert">
                              <ReviewIcon name="alert" size={28} />
                              <h4>산출물을 불러오지 못했습니다.</h4>
                              <p>{doc.error}</p>
                              <button
                                className="aui-button"
                                onClick={() => {
                                  cache.current.delete(documentKey);
                                  setRetry((v) => v + 1);
                                }}
                              >
                                다시 불러오기
                              </button>
                              {!confirmed && !generating && (
                                <button className="aui-button aui-button-primary" disabled={busy} onClick={() => void regenerateCurrent()}>
                                  AI로 다시 생성
                                </button>
                              )}
                            </div>
                          ) : !doc?.document ? (
                            <div className={styles.documentLoading} role="status">
                              <span />
                              문서를 불러오는 중입니다.
                            </div>
                          ) : (
                            <ArtifactDocument key={documentKey} type={activeTab} content={doc.document.content} />
                          )}

                          {activeTab !== "issue" && !confirmed && doc?.document && (
                            <section className={styles.revisionCard} aria-label="AI 산출물 수정 요청">
                              <div className={styles.revisionHeading}>
                                <span className={styles.revisionBadge}>AI</span>
                                <div>
                                  <h4>AI에게 수정 요청</h4>
                                  <p>현재 문서를 참고해 선택한 산출물만 다시 구성합니다.</p>
                                </div>
                                <button
                                  type="button"
                                  className="aui-button"
                                  disabled={busy || generating || !!requestText.trim()}
                                  onClick={() => void regenerateCurrent()}
                                >
                                  AI로 다시 생성
                                </button>
                              </div>
                              <form
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  void requestRevision();
                                }}
                              >
                                <fieldset className={styles.revisionTargets} disabled={busy || generating}>
                                  <legend>수정할 산출물</legend>
                                  <div>
                                    {ARTIFACT_TYPES.map((type) => (
                                      <label
                                        key={type.type}
                                        className={
                                          requestTargets.includes(type.type as ArtifactTypeSlug)
                                            ? styles.revisionTargetSelected
                                            : styles.revisionTarget
                                        }
                                      >
                                        <input
                                          type="checkbox"
                                          checked={requestTargets.includes(type.type as ArtifactTypeSlug)}
                                          disabled={!issue.artifacts.some((item) => item.type === type.type)}
                                          onChange={() => toggleRevisionTarget(type.type as ArtifactTypeSlug)}
                                        />
                                        <span>{type.label}</span>
                                      </label>
                                    ))}
                                  </div>
                                </fieldset>
                                <label className={styles.revisionLabel} htmlFor={"revision-request-" + issue.id}>
                                  어떻게 바꿀까요?
                                </label>
                                <textarea
                                  id={"revision-request-" + issue.id}
                                  className={styles.revisionInput}
                                  rows={3}
                                  maxLength={2000}
                                  value={requestText}
                                  disabled={busy || generating}
                                  onChange={(event) => setRequestDrafts((previous) => ({ ...previous, [issue.id]: event.target.value }))}
                                  placeholder="예: 예외 시나리오에 AMOS_DOCKING_REQ 응답 타임아웃(10초) 알람 처리를 추가해줘."
                                />
                                <div className={styles.revisionFooter}>
                                  <span role={revising ? "status" : undefined}>
                                    {revising
                                      ? revisionProgress
                                      : generating
                                        ? "산출물 생성이 끝나면 요청할 수 있습니다."
                                        : "원하는 문서를 선택하세요. 요청한 문서만 다시 생성됩니다."}
                                  </span>
                                  <button
                                    type="submit"
                                    className="aui-button aui-button-primary"
                                    disabled={busy || generating || !requestText.trim() || !requestTargets.length}
                                  >
                                    {revising ? "수정안 작성 중…" : "수정안 만들기"}
                                  </button>
                                </div>
                              </form>
                              {requestNotice?.issueId === issue.id && (
                                <p
                                  className={
                                    styles.revisionFeedback +
                                    " " +
                                    (requestNotice.error ? styles.revisionFeedbackError : styles.revisionFeedbackSuccess)
                                  }
                                  role={requestNotice.error ? "alert" : "status"}
                                >
                                  {requestNotice.text}
                                </p>
                              )}
                            </section>
                          )}

                          <details ref={sourceRef} className={styles.source}>
                            <summary>
                              요구사항 근거 <span>{requirement.reqKey}</span>
                            </summary>
                            <div>
                              {issue.quote ? <blockquote>{issue.quote}</blockquote> : <p>연결된 원문 구절이 없습니다.</p>}
                              <details>
                                <summary>확정 요구사항 전체 보기</summary>
                                <ArtifactRichText text={requirement.content} />
                              </details>
                            </div>
                          </details>
                        </div>

                        <aside className={styles.issueInfo} aria-label="이슈 상세 정보">
                          <section>
                            <h3>상세 정보</h3>
                            <dl>
                              <div>
                                <dt>유형</dt>
                                <dd>{activeTab === "issue" ? "개발 이슈" : activeLabel?.label}</dd>
                              </div>
                              <div>
                                <dt>문서 상태</dt>
                                <dd>
                                  {activeTab === "issue"
                                    ? confirmed
                                      ? "확정"
                                      : "검토 중"
                                    : !summary
                                      ? "미생성"
                                      : summary.state === "CONFIRMED"
                                        ? "확정"
                                        : "초안"}
                                </dd>
                              </div>
                              {summary && (
                                <div>
                                  <dt>문서 리비전</dt>
                                  <dd>{summary.revision}</dd>
                                </div>
                              )}
                              <div>
                                <dt>프로젝트</dt>
                                <dd>{project.name}</dd>
                              </div>
                              <div>
                                <dt>근거 요구사항</dt>
                                <dd>
                                  <Link href={`/projects/${projectId}/requirements/${requirementId}`}>{requirement.reqKey}</Link>
                                </dd>
                              </div>
                            </dl>
                          </section>
                          <section>
                            <h3>관계자</h3>
                            <dl>
                              <div>
                                <dt>요구사항 담당자</dt>
                                <dd>{requirement.assigneeName ?? "미지정"}</dd>
                              </div>
                              <div>
                                <dt>요청자</dt>
                                <dd>{[requirement.requesterDept, requirement.requesterName].filter(Boolean).join(" · ") || "미등록"}</dd>
                              </div>
                            </dl>
                          </section>
                          <section>
                            <h3>날짜</h3>
                            <dl>
                              <div>
                                <dt>이슈 생성</dt>
                                <dd>{date(issue.createdAt)}</dd>
                              </div>
                              <div>
                                <dt>목표일</dt>
                                <dd>{date(issue.dueOn)}</dd>
                              </div>
                              {doc?.document && (
                                <div>
                                  <dt>문서 저장</dt>
                                  <dd>{date(doc.document.updatedAt)}</dd>
                                </div>
                              )}
                            </dl>
                          </section>
                        </aside>
                      </div>

                      <footer className={styles.readerFoot}>
                        <span>
                          개발 이슈 {position + 1} / {data.issues.length}
                        </span>
                        <div>
                          <button
                            type="button"
                            className="aui-button"
                            disabled={position <= 0}
                            onClick={() => chooseIssue(data.issues[position - 1].id)}
                          >
                            이전 이슈
                          </button>
                          <button
                            type="button"
                            className="aui-button"
                            disabled={position >= data.issues.length - 1}
                            onClick={() => chooseIssue(data.issues[position + 1].id)}
                          >
                            다음 이슈
                          </button>
                        </div>
                      </footer>
                    </>
                  ) : (
                    <div className={styles.documentEmpty}>
                      <ReviewIcon name="file" size={32} />
                      <h3>검토할 개발 이슈가 없습니다.</h3>
                      <p>개발 이슈와 산출물을 먼저 생성해주세요.</p>
                      <Link className="aui-button" href={`/projects/${projectId}/requirements/${requirementId}/issues`}>
                        개발 이슈 도출로 이동
                      </Link>
                    </div>
                  )}
                </section>
              </div>

              {error && (
                <p className="aui-message aui-message-error" role="alert">
                  {error}
                </p>
              )}
              {notice && (
                <p className={`aui-message ${notice.error ? "aui-message-error" : "aui-message-success"}`} role={notice.error ? "alert" : "status"}>
                  {notice.text}
                </p>
              )}

              <footer className={styles.confirmBar}>
                <div>
                  <strong>{confirmed ? "개발 이슈와 산출물을 확정했습니다." : "검토한 내용으로 전체 확정합니다."}</strong>
                  <p>
                    {confirmed
                      ? "확정 후에도 모든 문서를 계속 열어보고 사내 Jira와 동기화할 수 있습니다."
                      : unsentRequest
                        ? "작성 중인 수정 요청을 보내거나 지운 뒤 확정하세요."
                        : incomplete
                          ? "모든 산출물의 생성이 완료되면 전체 확정할 수 있습니다."
                          : `${data.issues.length}개 개발 이슈와 ${count}개 산출물을 함께 확정합니다.${jiraLinks.length > 0 ? ` (연결된 Jira ${jiraLinks.length}건도 확정 동기화)` : ""}`}
                  </p>
                </div>
                {confirmed ? (
                  <Link className="aui-button aui-button-primary" href={`/projects/${projectId}/artifacts`}>
                    산출물 전체 목록으로
                  </Link>
                ) : (
                  <button
                    className="aui-button aui-button-primary"
                    disabled={busy || !data.issues.length || incomplete || unsentRequest}
                    onClick={finish}
                  >
                    {busy ? "확정 중…" : "전체 확정"}
                  </button>
                )}
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
