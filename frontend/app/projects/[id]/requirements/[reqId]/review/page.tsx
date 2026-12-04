"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Header from "../../../../../components/Header";
import ProjectSidebar from "../../../../../components/ProjectSidebar";
import ArtifactDocument from "../../../../../components/ArtifactDocument";
import JiraFirstPanel from "../../../../../components/JiraFirstPanel";
import JiraDocumentComposer from "../../../../../components/JiraDocumentComposer";
import { ARTIFACT_TYPES } from "../../../../../lib/artifacts/document.mjs";
import { devId } from "../../../../../lib/identifiers";
import { confirmBundle, retryJob } from "../../../../../lib/api/v2";
import {
  getArtifact,
  getProject,
  getRequirement,
  regenerateArtifact,
  type ArtifactDetail,
  type ArtifactTypeSlug,
  type ProjectDetail,
  type RequirementDetail,
  type User,
} from "../../../../../lib/api";
import {
  docSlotKey,
  loadProjectJiraConfig,
  loadPublishedJiraDocs,
  savePublishedJiraDoc,
  type ProjectJiraConfig,
  type PublishedJiraDoc,
} from "../../../../../lib/jiraConfig";
import { useBundle } from "../../../../../lib/hooks/useBundle";
import { getCurrentUser } from "../../../../../lib/session";
import styles from "../../../../../components/ArtifactReviewPage.module.css";

type Tab = "issue" | ArtifactTypeSlug;

function validTab(value: string | null): Tab {
  return ARTIFACT_TYPES.some((item) => item.type === value) ? (value as ArtifactTypeSlug) : "issue";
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
  const [jiraConfig, setJiraConfig] = useState<ProjectJiraConfig | null>(null);
  const [publishedDocs, setPublishedDocs] = useState<Record<string, PublishedJiraDoc>>({});

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedIssue, setSelectedIssue] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>(validTab(search.get("artifact")));

  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; document: ArtifactDetail | null; error: string | null } | null>(null);
  const cache = useRef(new Map<string, ArtifactDetail>());
  const pending = useRef(false);

  const { data, error, reload, accept } = useBundle(projectId, requirementId, user?.id);
  const requested = data?.issues.find(
    (item) => String(item.id) === search.get("issue") || item.issueKey === search.get("issueKey")
  );
  const issue = data?.issues.find((item) => item.id === selectedIssue) ?? requested ?? data?.issues[0];
  const summary = issue?.artifacts.find((item) => item.type === activeTab);
  const documentKey =
    issue && summary && activeTab !== "issue"
      ? `${projectId}:${requirementId}:${issue.id}:${summary.id}:${activeTab}:${summary.revision}`
      : "";
  const doc = loaded?.key === documentKey ? loaded : null;

  useEffect(() => {
    setSelectedIssue(null);
    setActiveTab(validTab(new URLSearchParams(query).get("artifact")));
  }, [projectId, requirementId, query]);

  useEffect(() => {
    const media = window.matchMedia("(max-width:1024px)");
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
    setJiraConfig(loadProjectJiraConfig(projectId));
    setPublishedDocs(loadPublishedJiraDocs(projectId));

    Promise.all([getProject(projectId, current.id), getRequirement(projectId, requirementId, current.id)])
      .then(([p, r]) => {
        if (!active) return;
        setProject(p);
        setRequirement(r);
      })
      .catch((cause) => {
        if (active) setNotice({ error: true, text: cause instanceof Error ? cause.message : "불러오지 못했습니다." });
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

  const count =
    data?.issues.reduce(
      (n, item) => n + ARTIFACT_TYPES.filter((type) => item.artifacts.some((d) => d.type === type.type)).length,
      0
    ) ?? 0;
  const expected =
    data?.issues.reduce((n, item) => n + item.artifacts.length, 0) ?? 0;
  const confirmed = data?.state === "CONFIRMED";
  const incomplete =
    data?.state === "GENERATING" ||
    Boolean(data?.generation && (data.generation.failed > 0 || data.generation.pending > 0)) ||
    count < expected;
  const generating =
    data?.state === "GENERATING" ||
    Boolean(data?.generation && ["QUEUED", "RUNNING", "RETRY_WAIT"].includes(data.generation.status));

  const visibleArtifactTypes = issue
    ? ARTIFACT_TYPES.filter(
        (type) => issue.artifacts.some((d) => d.type === type.type) || activeTab === type.type,
      )
    : [];
  const missingArtifactTypes = issue
    ? ARTIFACT_TYPES.filter((type) => !issue.artifacts.some((d) => d.type === type.type))
    : [];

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

  async function finish() {
    if (!data || !user || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const confirmedBundle = await confirmBundle(projectId, requirementId, user.id, data.revision, crypto.randomUUID());
      if (confirmedBundle.state !== "CONFIRMED") {
        throw new Error("서버에서 확정 완료 상태를 확인하지 못했습니다. 다시 조회해주세요.");
      }
      accept(confirmedBundle);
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

  async function handleAiRevise(instruction: string) {
    if (!issue || !user || activeTab === "issue") return;
    setAiBusy(true);
    try {
      const revised = await regenerateArtifact(projectId, requirementId, issue.issueKey, activeTab, {
        userId: user.id,
        reason: instruction,
      });
      cache.current.clear();
      setLoaded({ key: documentKey, document: revised, error: null });
      await reload();
      setRetry((v) => v + 1);
    } finally {
      setAiBusy(false);
    }
  }

  async function handleAddArtifact(slug: ArtifactTypeSlug, label: string) {
    if (!issue || !user || aiBusy || busy) return;
    setAiBusy(true);
    setNotice(null);
    try {
      await regenerateArtifact(projectId, requirementId, issue.issueKey, slug, {
        userId: user.id,
        reason: "",
      });
      cache.current.clear();
      await reload();
      selectDocument(slug, issue.id);
      setNotice({ error: false, text: `${label} 산출물을 추가로 생성했습니다.` });
    } catch (cause) {
      setNotice({ error: true, text: cause instanceof Error ? cause.message : `${label} 산출물 생성에 실패했습니다.` });
    } finally {
      setAiBusy(false);
    }
  }

  const currentSlot = issue ? docSlotKey(requirementId, issue.id, activeTab) : "";
  const parentDevSlot = issue ? docSlotKey(requirementId, issue.id, "issue") : "";
  const currentPublished = currentSlot ? publishedDocs[currentSlot] ?? null : null;
  const parentDevPublished = parentDevSlot ? publishedDocs[parentDevSlot] ?? null : null;

  const issueContent: Record<string, unknown> = issue
    ? {
        symptom: issue.symptom,
        improvementReq: issue.improvementReq,
        changeScope: issue.changeScope,
        constraintsNote: issue.constraintsNote,
        beforeState: issue.beforeState,
        afterState: issue.afterState,
      }
    : {};

  return (
    <div className="appshell">
      <Header projectName={project?.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && project && <ProjectSidebar projectId={projectId} projectName={project.name} active="artifacts" />}
        <main className={`main ${styles.page}`}>
          <nav className={styles.breadcrumb} aria-label="현재 위치">
            <Link href={`/projects/${projectId}/artifacts`}>개발 산출물 · Jira</Link>
            <span>/</span>
            <Link href={`/projects/${projectId}/requirements/${requirementId}`}>{requirement?.reqKey ?? "요구사항"}</Link>
            <span>/</span>
            <span aria-current="page">산출물 검토</span>
          </nav>

          <header className={styles.heading}>
            <div>
              <h1>산출물 검토 · Jira 산출</h1>
              <p>
                {requirement?.reqKey ?? "요구사항"}
                {requirement?.title && requirement.title !== requirement.reqKey ? ` · ${requirement.title}` : ""}
                {" · "}개발 이슈 {data?.issues.length ?? 0}개 · 선택 산출물 {count} / {expected}
              </p>
            </div>
            <div className={styles.headingRight}>
              {!confirmed && (
                <Link className={styles.linkBtn} href={`/projects/${projectId}/requirements/${requirementId}/issues`}>
                  개발 이슈 다시 나누기
                </Link>
              )}
              <span
                className={`${styles.statusPill} ${
                  confirmed ? styles.statusConfirmed : incomplete ? styles.statusWarn : ""
                }`}
              >
                {!data
                  ? "불러오는 중"
                  : confirmed
                    ? "전체 확정 완료"
                    : incomplete
                      ? data?.generation?.failed
                        ? "일부 생성 실패"
                        : "산출물 생성 중"
                      : "검토 · Jira 산출 가능"}
              </span>
            </div>
          </header>

          {/* ── 1-Line Project Jira Status Bar (Connection configured in Project Settings) ── */}
          <JiraFirstPanel projectId={projectId} jiraConfig={jiraConfig} publishedDocs={publishedDocs} />

          {notice && (
            <div
              role={notice.error ? "alert" : "status"}
              style={{
                padding: "11px 16px",
                borderRadius: 10,
                fontSize: 13,
                fontWeight: 600,
                background: notice.error ? "#fef2f2" : "#ecfdf5",
                border: `1px solid ${notice.error ? "#fecaca" : "#a7f3d0"}`,
                color: notice.error ? "#991b1b" : "#065f46",
              }}
            >
              {notice.text}
            </div>
          )}

          {!data || !project || !requirement ? (
            <div className={styles.loading} role={error ? "alert" : "status"}>
              {error ?? "개발 이슈와 산출물을 불러오는 중입니다…"}
            </div>
          ) : (
            <>
              {incomplete && (
                <div className={styles.genBanner} role="status">
                  <div>
                    <strong>
                      {data.generation?.failed
                        ? "일부 산출물 생성에 실패했습니다."
                        : `선택한 산출물 ${expected}건을 생성하고 있습니다.`}
                    </strong>{" "}
                    준비된 문서는 지금 바로 열어 수정·Jira 반영할 수 있습니다.
                    {data.generation
                      ? ` (완료 ${data.generation.succeeded} · 대기 ${data.generation.pending} · 실패 ${data.generation.failed})`
                      : ""}
                  </div>
                  {Boolean(data.generation?.failed) && (
                    <button type="button" className={styles.linkBtn} disabled={busy} onClick={retryGeneration}>
                      실패한 산출물 재시도
                    </button>
                  )}
                </div>
              )}

              {/* ── Horizontal Dev Issue Selector Strip ── */}
              <section className={styles.issueStrip} aria-label="개발 이슈 선택">
                <span className={styles.issueStripLabel}>개발 이슈 선택 ({data.issues.length}건)</span>
                <div className={styles.issuePills}>
                  {data.issues.map((item) => {
                    const pub = publishedDocs[docSlotKey(requirementId, item.id, "issue")];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`${styles.issuePill} ${issue?.id === item.id ? styles.issuePillActive : ""}`}
                        onClick={() => selectDocument("issue", item.id)}
                      >
                        <span className={styles.issueKeyCode}>{devId(item.id)}</span>
                        <span>{item.title}</span>
                        {pub && <span className={styles.jiraKeyBadge}>{pub.key}</span>}
                      </button>
                    );
                  })}
                </div>
              </section>

              {issue ? (
                <>
                  {/* ── Dynamic Tab Bar: Dev Issue + Only Selected Artifacts ── */}
                  <nav className={styles.tabStrip} aria-label="문서 종류 전환">
                    {(() => {
                      const pub = publishedDocs[docSlotKey(requirementId, issue.id, "issue")];
                      return (
                        <button
                          type="button"
                          className={`${styles.docTab} ${activeTab === "issue" ? styles.docTabActive : ""}`}
                          onClick={() => selectDocument("issue")}
                        >
                          <div className={styles.docTabTop}>
                            <span className={styles.docTabName}>개발 이슈</span>
                            <span className={pub ? styles.tabStateJira : styles.tabStateReady}>
                              {pub ? `✓ ${pub.key}` : "기본"}
                            </span>
                          </div>
                          <div className={styles.docTabSub}>사내 6항목 · 변경 전/후 표</div>
                        </button>
                      );
                    })()}

                    {visibleArtifactTypes.map((type) => {
                      const ready = issue.artifacts.some((d) => d.type === type.type);
                      const pub = publishedDocs[docSlotKey(requirementId, issue.id, type.type)];
                      return (
                        <button
                          key={type.type}
                          type="button"
                          className={`${styles.docTab} ${activeTab === type.type ? styles.docTabActive : ""}`}
                          onClick={() => selectDocument(type.type as Tab)}
                        >
                          <div className={styles.docTabTop}>
                            <span className={styles.docTabName}>{type.label}</span>
                            <span
                              className={
                                pub ? styles.tabStateJira : ready ? styles.tabStateReady : styles.tabStateMissing
                              }
                            >
                              {pub ? `✓ ${pub.key}` : ready ? "준비됨" : "생성 중"}
                            </span>
                          </div>
                          <div className={styles.docTabSub}>{type.description}</div>
                        </button>
                      );
                    })}
                  </nav>

                  {missingArtifactTypes.length > 0 && (
                    <div className={styles.addArtifactBar}>
                      <span>선택한 산출물만 표시 중입니다. 다른 산출물이 필요하면 바로 추가 생성할 수 있습니다.</span>
                      <div className={styles.addArtifactBtns}>
                        {missingArtifactTypes.map((type) => (
                          <button
                            key={type.type}
                            type="button"
                            className={styles.addArtifactBtn}
                            disabled={aiBusy || busy}
                            onClick={() => handleAddArtifact(type.type as ArtifactTypeSlug, type.label)}
                          >
                            {aiBusy ? "생성 중…" : `+ ${type.label} 추가`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* ── Full-Width Zero-Scrollbar Document Editor + Jira Publisher ── */}
                  {activeTab === "issue" ? (
                    <JiraDocumentComposer
                      projectId={projectId}
                      docKey={`issue:${issue.id}:${issue.revision}`}
                      docType="issue"
                      issueTitle={issue.title}
                      content={issueContent}
                      jiraConfig={jiraConfig}
                      publishedDoc={currentPublished}
                      onPublished={(saved) =>
                        setPublishedDocs(savePublishedJiraDoc(projectId, currentSlot, saved))
                      }
                    />
                  ) : !summary ? (
                    <div className={styles.emptyCard}>
                      <h4>아직 생성되지 않은 산출물입니다.</h4>
                      <p>백그라운드 생성이 완료되면 이 화면에서 바로 편집하고 Jira로 올릴 수 있습니다.</p>
                    </div>
                  ) : doc?.error ? (
                    <div className={styles.emptyCard} role="alert">
                      <h4>산출물을 불러오지 못했습니다.</h4>
                      <p>{doc.error}</p>
                      <button
                        type="button"
                        className={styles.linkBtn}
                        onClick={() => {
                          cache.current.delete(documentKey);
                          setRetry((v) => v + 1);
                        }}
                      >
                        다시 불러오기
                      </button>
                    </div>
                  ) : !doc?.document ? (
                    <div className={styles.emptyCard} role="status">
                      산출물 내용을 불러오는 중입니다…
                    </div>
                  ) : (
                    <JiraDocumentComposer
                      projectId={projectId}
                      docKey={`${documentKey}:${doc.document.updatedAt ?? ""}`}
                      docType={activeTab}
                      issueTitle={issue.title}
                      content={doc.document.content}
                      jiraConfig={jiraConfig}
                      publishedDoc={currentPublished}
                      parentIssueKey={parentDevPublished?.key ?? null}
                      onPublished={(saved) =>
                        setPublishedDocs(savePublishedJiraDoc(projectId, currentSlot, saved))
                      }
                      onAiRevise={!confirmed ? handleAiRevise : undefined}
                      aiBusy={aiBusy}
                      disabled={confirmed || generating}
                    />
                  )}

                  {/* ── Collapsible Original Requirement & Read-Only Snapshot ── */}
                  <details className={styles.refDrawer}>
                    <summary>
                      <span>확정 요구사항 원문 근거 ({requirement.reqKey})</span>
                      <span style={{ fontSize: 12, color: "#64748b", fontWeight: 500 }}>펼치기 / 접기</span>
                    </summary>
                    <div className={styles.refDrawerBody}>
                      {issue.quote && (
                        <div
                          style={{
                            marginBottom: 12,
                            padding: "10px 14px",
                            borderRadius: 8,
                            background: "#eef6ff",
                            borderLeft: "3px solid #0052cc",
                            fontSize: 13,
                          }}
                        >
                          <strong>연결된 근거 구절:</strong> {issue.quote}
                        </div>
                      )}
                      {requirement.content}
                    </div>
                  </details>

                  <details className={styles.refDrawer}>
                    <summary>
                      <span>저장된 원본 산출물 보기 (읽기 전용 스냅샷)</span>
                      <span style={{ fontSize: 12, color: "#64748b", fontWeight: 500 }}>펼치기 / 접기</span>
                    </summary>
                    <div className={styles.refDrawerBody}>
                      <ArtifactDocument
                        type={activeTab}
                        content={activeTab === "issue" ? issueContent : (doc?.document?.content ?? {})}
                      />
                    </div>
                  </details>
                </>
              ) : (
                <div className={styles.emptyCard}>
                  <h4>연결된 개발 이슈가 없습니다.</h4>
                  <p>개발 이슈 도출 화면에서 이슈를 먼저 나눠주세요.</p>
                </div>
              )}

              {/* ── Bottom Bundle Confirm Card ── */}
              <section className={styles.confirmCard}>
                <div className={styles.confirmText}>
                  <strong>{confirmed ? "전체 확정 완료됨" : "산출물 검토 완료 후 전체 확정"}</strong>
                  <span>
                    {confirmed
                      ? "이 요구사항의 개발 이슈와 산출물 4종이 확정 상태로 저장되어 있습니다."
                      : "Jira 반영을 마쳤거나 검토가 끝났으면 전체 확정을 눌러 이력을 고정하세요."}
                  </span>
                </div>
                <button
                  type="button"
                  className={styles.confirmBtn}
                  disabled={busy || confirmed || incomplete}
                  onClick={finish}
                >
                  {confirmed ? "전체 확정 완료" : busy ? "확정 중..." : "전체 확정"}
                </button>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
