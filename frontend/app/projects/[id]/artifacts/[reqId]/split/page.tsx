"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../../../components/Header";
import Modal from "../../../../../components/Modal";
import ProjectSidebar from "../../../../../components/ProjectSidebar";
import { locateSpans } from "../../../../../lib/highlight";
import { ISSUE_PALETTE as PALETTE } from "../../../../../lib/issuePalette";
import {
  confirmIssueSplit,
  getProject,
  getRequirement,
  listDevIssues,
  previewIssueSplit,
  type ArtifactTypeSlug,
  type ProjectDetail,
  type RequirementDetail,
} from "../../../../../lib/api";
import { getCurrentUser } from "../../../../../lib/session";
import ui from "../../../../../components/UnifiedWorkspace.module.css";

type Candidate = { clientId: string; issueId?: number; title: string; quote: string };

const SELECTABLE_ARTIFACTS: Array<{ slug: ArtifactTypeSlug; label: string; desc: string }> = [
  { slug: "voc", label: "SWVOC", desc: "고객 요청 · 특이사항 정리" },
  { slug: "functional", label: "기능 요구사항", desc: "Function Requirement · 시나리오" },
  { slug: "nonfunctional", label: "비기능 요구사항", desc: "Non-Func · 성능·제약 조건" },
  { slug: "detail-design", label: "상세 설계 (Detail Design)", desc: "Class · Sequence Diagram 포함" },
];

const ALL_ARTIFACT_SLUGS: ArtifactTypeSlug[] = SELECTABLE_ARTIFACTS.map((item) => item.slug);

const ISSUE_SPLIT_PROMPT = `당신은 VCS/AMR 요구사항을 독립적으로 구현하고 검증할 수 있는 개발 이슈(Jira 티켓)로 나누는 전문가다.
요구사항의 전체 목적과 결과를 먼저 파악한 뒤, 구현을 마쳤을 때 따로 검증할 수 있는 업무 결과를 찾는다.

분할 원칙:
1. 기본값은 이슈 1개다. 서로 다른 시작점과 업무 결과가 있고, 각 결과를 독립적으로 구현·시험·완료할 수 있을 때만 분리한다.
2. 외부 이벤트 수신을 통한 생성과 사용자 메뉴를 통한 수동 생성처럼 진입 경로, 권한 또는 외부 연동 책임, 결과 확인 방법이 달라 각각 완료할 수 있다면 별도 이슈로 만든다.
3. 한 경로를 완성하기 위한 메시지 형식, 입력 필드, 입력 제약, 권한, 상태 확인 가정, 외부 보고 여부는 그 경로의 이슈에 포함한다.
4. 각 이슈의 quote에는 그 경로를 가장 잘 대표하는 원문의 연속된 구절 하나를 글자 그대로 넣는다.
5. title은 구현할 업무 결과가 보이게 간결하게 작성한다.

JSON만 반환한다:
{"issues":[{"title":"구현할 업무 결과","quote":"원문에 실제 등장하는 연속된 대표 구절"}]}`;

let clientIdSeq = 0;
function newClientId() {
  clientIdSeq += 1;
  return `c${Date.now()}-${clientIdSeq}`;
}

function HighlightedRequirement({
  content,
  candidates,
  active,
  onActive,
  onSelectIssue,
}: {
  content: string;
  candidates: Candidate[];
  active: number | null;
  onActive: (idx: number | null) => void;
  onSelectIssue: (idx: number) => void;
}) {
  const { marks } = useMemo(
    () => locateSpans(content, candidates.map((c) => c.quote)),
    [content, candidates],
  );

  const parts: ReactNode[] = [];
  let cursor = 0;
  marks.forEach((m) => {
    if (m.start > cursor) parts.push(content.slice(cursor, m.start));
    const color = PALETTE[m.idx % PALETTE.length];
    parts.push(
      <mark
        key={`m${m.idx}-${m.start}`}
        className={`hl2${active === m.idx ? " on" : ""}`}
        style={{ "--m": color.m, "--ms": color.ms, cursor: "pointer" } as CSSProperties}
        onMouseEnter={() => onActive(m.idx)}
        onMouseLeave={() => onActive(null)}
        onClick={() => onSelectIssue(m.idx)}
      >
        {content.slice(m.start, m.end)}
        <span className="no" style={{ userSelect: "none" }}>
          {m.idx + 1}
        </span>
      </mark>,
    );
    cursor = m.end;
  });
  if (cursor < content.length) parts.push(content.slice(cursor));

  return <div className={ui.docText}>{parts}</div>;
}

export default function IssueSplitPage() {
  const router = useRouter();
  const params = useParams<{ id: string; reqId: string }>();
  const projectId = Number(params.id);
  const requirementId = Number(params.reqId);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [req, setReq] = useState<RequirementDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [promptOpen, setPromptOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);

  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [active, setActive] = useState<number | null>(0);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [dragSelection, setDragSelection] = useState<string>("");
  const [selectedArtifacts, setSelectedArtifacts] = useState<ArtifactTypeSlug[]>(ALL_ARTIFACT_SLUGS);
  const docWrapRef = useRef<HTMLDivElement>(null);

  const [aiReason, setAiReason] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1080px)");
    const sync = () => setSidebarOpen(!media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      router.replace("/login");
      return;
    }
    if (!Number.isFinite(projectId) || !Number.isFinite(requirementId)) return;

    Promise.all([getProject(projectId, user.id), getRequirement(projectId, requirementId, user.id)])
      .then(async ([p, r]) => {
        setProject(p);
        setReq(r);
        if (r.state !== "CONFIRMED") return;

        const existing = await listDevIssues(projectId, requirementId, user.id);
        if (existing.length > 0) {
          if (r.workflow?.bundleState !== "PLANNING") {
            router.replace(`/projects/${projectId}/requirements/${requirementId}/review`);
            return;
          }
          setCandidates(
            existing.map((i) => ({ clientId: newClientId(), issueId: i.id, title: i.title, quote: i.quote ?? "" })),
          );
          return;
        } else {
          const preview = await previewIssueSplit(projectId, requirementId, { userId: user.id, reason: "" });
          setCandidates(preview.issues.map((i) => ({ clientId: newClientId(), title: i.title, quote: i.quote })));
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "요구사항을 불러오지 못했습니다."));
  }, [projectId, requirementId, router]);

  function toggleArtifact(slug: ArtifactTypeSlug) {
    setSelectedArtifacts((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
    );
  }

  function handleDocMouseUp() {
    if (!req) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const anchor = sel.anchorNode;
    if (anchor && docWrapRef.current && !docWrapRef.current.contains(anchor)) return;
    const raw = sel.toString().trim();
    if (!raw || raw.length < 3) return;
    // Direct exact match against confirmed requirement content
    if (req.content.includes(raw)) {
      setDragSelection(raw);
      return;
    }
    // Strip trailing badge digit if selection accidentally crossed a mark number
    const stripped = raw.replace(/\s*\d+$/, "").trim();
    if (stripped.length >= 3 && req.content.includes(stripped)) {
      setDragSelection(stripped);
    }
  }

  function applySelectionToIssue(idx: number) {
    if (!dragSelection || !candidates?.[idx]) return;
    updateCandidate(candidates[idx].clientId, { quote: dragSelection });
    setSelectedIdx(idx);
    setDragSelection("");
    window.getSelection()?.removeAllRanges();
  }

  function addIssueFromSelection() {
    if (!dragSelection) return;
    const autoTitle = dragSelection.length > 36 ? `${dragSelection.slice(0, 36)}…` : dragSelection;
    setCandidates((prev) => {
      const next = [...(prev ?? []), { clientId: newClientId(), title: autoTitle, quote: dragSelection }];
      setSelectedIdx(next.length - 1);
      return next;
    });
    setDragSelection("");
    window.getSelection()?.removeAllRanges();
  }

  async function onRegenerate() {
    const user = getCurrentUser();
    if (!user) return;
    setRegenerating(true);
    setRegenError(null);
    try {
      const preview = await previewIssueSplit(projectId, requirementId, {
        userId: user.id,
        reason: aiReason.trim(),
      });
      const used = new Set<number>();
      setCandidates(
        preview.issues.map((i, index) => {
          const matches =
            candidates?.filter((old) => old.issueId && !used.has(old.issueId) && (old.quote === i.quote || old.title === i.title)) ??
            [];
          const fallback = preview.issues.length === candidates?.length ? candidates[index] : undefined;
          const issueId =
            matches.length === 1
              ? matches[0].issueId
              : fallback?.issueId && !used.has(fallback.issueId)
                ? fallback.issueId
                : undefined;
          if (issueId) used.add(issueId);
          return { clientId: newClientId(), issueId, title: i.title, quote: i.quote };
        }),
      );
      setAiDrawerOpen(false);
    } catch (err) {
      setRegenError(err instanceof Error ? err.message : "AI 분할에 실패했습니다.");
    } finally {
      setRegenerating(false);
    }
  }

  function updateCandidate(clientId: string, patch: Partial<Candidate>) {
    setCandidates((prev) => (prev ? prev.map((c) => (c.clientId === clientId ? { ...c, ...patch } : c)) : prev));
  }

  function removeCandidate(clientId: string) {
    setCandidates((prev) => (prev ? prev.filter((c) => c.clientId !== clientId) : prev));
  }

  function addCandidate() {
    setCandidates((prev) => {
      const next = [...(prev ?? []), { clientId: newClientId(), title: "", quote: "" }];
      setSelectedIdx(next.length - 1);
      return next;
    });
  }

  const located = useMemo(() => {
    if (!req || !candidates) return [] as boolean[];
    return locateSpans(req.content, candidates.map((c) => c.quote)).located;
  }, [req, candidates]);

  async function onConfirm() {
    const user = getCurrentUser();
    if (!user || !candidates || !req) return;
    const issues = candidates
      .map((c) => ({ issueId: c.issueId, title: c.title.trim(), quote: c.quote.trim() }))
      .filter((c) => c.title.length > 0);
    if (issues.length === 0) {
      setConfirmError("제목이 있는 이슈가 1개 이상 있어야 합니다.");
      return;
    }
    if (issues.some((issue) => !issue.quote || !req.content.includes(issue.quote))) {
      setConfirmError("모든 이슈의 근거 구절은 확정 요구사항 본문에서 선택해야 합니다.");
      return;
    }
    if (new Set(issues.map((issue) => issue.quote)).size !== issues.length) {
      setConfirmError("같은 근거 구절을 여러 이슈에 중복 연결할 수 없습니다.");
      return;
    }
    setConfirming(true);
    setConfirmError(null);
    try {
      const orderedArtifacts = ALL_ARTIFACT_SLUGS.filter((slug) => selectedArtifacts.includes(slug));
      await confirmIssueSplit(projectId, requirementId, {
        userId: user.id,
        issues,
        artifactTypes: orderedArtifacts,
      });
      router.push(`/projects/${projectId}/requirements/${requirementId}/review`);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : "이슈 확정에 실패했습니다.");
      setConfirming(false);
    }
  }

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

  if (req.state !== "CONFIRMED") {
    return (
      <div className="appshell">
        <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
        <div className="body">
          {sidebarOpen && <ProjectSidebar projectId={project.id} projectName={project.name} active="artifacts" />}
          <main className={`main ${ui.page}`}>
            <div className={ui.crumb}>
              <Link href={`/projects/${project.id}/requirements/${req.id}`}>{req.reqKey}</Link>
              <span>/</span>
              <span>개발 이슈 도출</span>
            </div>
            <p className="lmsg err" style={{ maxWidth: 640 }}>
              확정된 요구사항만 이슈로 나눌 수 있습니다. 지금 상태: {req.stateLabel}
            </p>
            <Link className={ui.btn} href={`/projects/${project.id}/requirements/${req.id}`}>
              요구사항으로 돌아가기
            </Link>
          </main>
        </div>
      </div>
    );
  }

  if (!candidates) {
    return (
      <div className="appshell">
        <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
        <div className="body">
          {sidebarOpen && <ProjectSidebar projectId={project.id} projectName={project.name} active="artifacts" />}
          <main className={`main ${ui.page}`}>
            <div className="ai-review-loading" role="status">
              <span className="ai-review-spinner" />
              <div>
                <b>AI가 확정 요구사항을 개발 이슈 단위로 나누고 있습니다…</b>
                <p>독립적으로 구현·검증할 수 있는 업무 단위를 식별해 초안을 구성합니다.</p>
              </div>
            </div>
          </main>
        </div>
      </div>
    );
  }

  const safeSelectedIdx = Math.min(selectedIdx, Math.max(0, candidates.length - 1));
  const matchedCount = candidates.filter((c, i) => c.title.trim() && c.quote.trim() && located[i]).length;

  return (
    <div className="appshell">
      <Header projectName={project.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="body">
        {sidebarOpen && <ProjectSidebar projectId={project.id} projectName={project.name} active="artifacts" />}
        <main className={`main ${ui.page}`}>
          <div className={ui.crumb}>
            <Link href={`/projects/${project.id}/requirements/${req.id}`}>{req.reqKey}</Link>
            <span>/</span>
            <span>개발 이슈 분할</span>
          </div>

          {/* Unified Slim 1-Line Page Header */}
          <header className={ui.pageHead}>
            <div>
              <div className={ui.headLeft}>
                <span className={ui.keyPill}>{req.reqKey}</span>
                <h1 className={ui.pageTitle}>개발 이슈 도출 · 분할</h1>
                {req.version && <span className={ui.versionPill}>v{req.version}</span>}
                <span className={`${ui.statusPill} ${matchedCount === candidates.length && candidates.length > 0 ? ui.statusPillGreen : ui.statusPillBlue}`}>
                  이슈 {candidates.length}건 · 근거 일치 {matchedCount}/{candidates.length}
                </span>
              </div>
              {req.title && req.title !== req.reqKey && (
                <p className={ui.pageSubtitle}>{req.title}</p>
              )}
            </div>
            <div className={ui.headRight}>
              <button type="button" className={ui.btn} onClick={() => setPromptOpen(true)}>
                분할 원칙
              </button>
              <button
                type="button"
                className={`${ui.btn} ${aiDrawerOpen ? ui.btnSoftBlue : ""}`}
                onClick={() => setAiDrawerOpen((v) => !v)}
              >
                {aiDrawerOpen ? "AI 재분할 접기 ▴" : "AI로 다시 나누기 ▾"}
              </button>
            </div>
          </header>

          {/* Collapsible AI Re-split Drawer */}
          {aiDrawerOpen && (
            <section className={ui.card} style={{ marginBottom: 18 }}>
              <div className={ui.cardHead}>
                <span className={ui.cardHeadTitle}>AI 대화로 개발 이슈 다시 나누기</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {[
                    "모듈별(VCS / AMOS / UI)로 나눠줘",
                    "알람·예외 복구 로직은 별도 이슈로 분리해줘",
                    "서로 연관된 정책은 묶어서 단순화해줘",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`${ui.btn} ${ui.btnSm}`}
                      onClick={() => setAiReason(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
              <div className={ui.cardBody} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <textarea
                  className={ui.textarea}
                  rows={2}
                  value={aiReason}
                  onChange={(e) => setAiReason(e.target.value)}
                  placeholder="원하는 분할 기준을 입력하세요. (예: 알람 재할당과 우선순위 검증을 별도 이슈로 나눠줘)"
                  disabled={regenerating}
                />
                {regenError && <p className="lmsg err" style={{ margin: 0 }}>{regenError}</p>}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button type="button" className={ui.btn} onClick={() => setAiDrawerOpen(false)}>
                    닫기
                  </button>
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.btnPrimary}`}
                    onClick={onRegenerate}
                    disabled={regenerating}
                  >
                    {regenerating ? "AI 재분할 중…" : "AI 재분할 실행"}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Unified 48/52 Side-by-Side Split Workspace */}
          <div className={ui.split50}>
            {/* Left: Confirmed Requirement Document with Mouse Drag-to-Quote (P0-3) */}
            <section className={ui.card}>
              <div className={ui.cardHead}>
                <span className={ui.cardHeadTitle}>
                  확정 요구사항 본문 {req.version ? `(v${req.version})` : ""}
                </span>
                <span className={ui.cardHeadHint}>
                  문장을 마우스로 드래그하면 이슈 근거 구절로 바로 지정됩니다
                </span>
              </div>

              {dragSelection && (
                <div className={ui.dragBar} role="status">
                  <span className={ui.dragQuotePreview}>선택한 구절: “{dragSelection}”</span>
                  <div className={ui.dragActions}>
                    {candidates.length > 0 && (
                      <button
                        type="button"
                        className={`${ui.btn} ${ui.btnSm} ${ui.btnPrimary}`}
                        onClick={() => applySelectionToIssue(safeSelectedIdx)}
                      >
                        이슈 #{safeSelectedIdx + 1} 근거로 지정
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnSm} ${ui.btnSoftBlue}`}
                      onClick={addIssueFromSelection}
                    >
                      + 새 이슈로 추가
                    </button>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.btnSm}`}
                      onClick={() => setDragSelection("")}
                    >
                      취소
                    </button>
                  </div>
                </div>
              )}

              <div ref={docWrapRef} className={ui.cardBody} onMouseUp={handleDocMouseUp}>
                <HighlightedRequirement
                  content={req.content}
                  candidates={candidates}
                  active={active}
                  onActive={setActive}
                  onSelectIssue={(idx) => setSelectedIdx(idx)}
                />
              </div>
            </section>

            {/* Right: Clean Numbered Issue Cards */}
            <section className={ui.stack} aria-label="나눠진 개발 이슈">
              {candidates.map((c, idx) => {
                const color = PALETTE[idx % PALETTE.length];
                const isSelected = safeSelectedIdx === idx;
                const isMatched = Boolean(c.quote.trim() && located[idx]);

                return (
                  <article
                    key={c.clientId}
                    className={`${ui.issueCard} ${isSelected ? ui.issueCardActive : ""}`}
                    style={{ borderLeftColor: color.m }}
                    onMouseEnter={() => setActive(idx)}
                    onMouseLeave={() => setActive(null)}
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <div className={ui.issueCardHead}>
                      <span className={ui.issueNum} style={{ background: color.m }}>
                        {idx + 1}
                      </span>
                      <input
                        className={ui.issueTitleInput}
                        value={c.title}
                        onChange={(e) => updateCandidate(c.clientId, { title: e.target.value })}
                        placeholder="개발 이슈 제목을 입력하세요"
                        aria-label={`${idx + 1}번 이슈 제목`}
                      />
                      <button
                        type="button"
                        className={ui.fileChipRemove}
                        style={{ fontSize: 18 }}
                        title="이슈 삭제"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeCandidate(c.clientId);
                        }}
                      >
                        ×
                      </button>
                    </div>

                    <div className={ui.issueQuoteBox}>
                      <div className={ui.issueQuoteMeta}>
                        <span style={{ color: "#475569" }}>원문 근거 구절</span>
                        <span style={{ color: isMatched ? "#059669" : "#d97706" }}>
                          {isMatched ? "✓ 원문과 정확히 일치" : "⚠ 왼쪽 원문에서 문장을 드래그해 지정하세요"}
                        </span>
                      </div>
                      <textarea
                        className={ui.issueQuoteTextarea}
                        rows={2}
                        value={c.quote}
                        onChange={(e) => updateCandidate(c.clientId, { quote: e.target.value })}
                        placeholder="왼쪽 본문에서 문장을 드래그하면 자동으로 채워집니다."
                        aria-label={`${idx + 1}번 이슈 근거 구절`}
                      />
                    </div>
                  </article>
                );
              })}

              <button type="button" className={ui.addIssueBtn} onClick={addCandidate}>
                + 개발 이슈 직접 추가
              </button>
            </section>
          </div>

          {/* Selective Deliverable Picker */}
          <section className={ui.artifactPicker} aria-label="생성할 산출물 선택">
            <div className={ui.artifactPickerHead}>
              <div className={ui.artifactPickerTitle}>
                <span>생성할 산출물 선택</span>
                <span className={ui.statusPillBlue + " " + ui.statusPill}>
                  개발 이슈 + 산출물 {selectedArtifacts.length}종
                </span>
                <span className={ui.artifactPickerSub}>
                  체크한 산출물만 AI로 자동 생성하고 검토·Jira 화면에서 집중 관리합니다. (나중에 추가 생성 가능)
                </span>
              </div>
              <div className={ui.artifactPresetRow}>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm} ${selectedArtifacts.length === 4 ? ui.btnSoftBlue : ""}`}
                  onClick={() => setSelectedArtifacts(ALL_ARTIFACT_SLUGS)}
                >
                  전체 선택
                </button>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm} ${
                    selectedArtifacts.length === 2 &&
                    selectedArtifacts.includes("voc") &&
                    selectedArtifacts.includes("detail-design")
                      ? ui.btnSoftBlue
                      : ""
                  }`}
                  onClick={() => setSelectedArtifacts(["voc", "detail-design"])}
                >
                  SWVOC · 상세설계만
                </button>
                <button
                  type="button"
                  className={`${ui.btn} ${ui.btnSm} ${selectedArtifacts.length === 0 ? ui.btnSoftBlue : ""}`}
                  onClick={() => setSelectedArtifacts([])}
                >
                  개발 이슈만
                </button>
              </div>
            </div>

            <div className={ui.artifactPickerGrid}>
              <label className={`${ui.artifactCheck} ${ui.artifactCheckLocked}`}>
                <input type="checkbox" checked readOnly disabled />
                <span className={ui.artifactCheckBody}>
                  <span className={ui.artifactCheckName}>
                    개발 이슈 <span className={ui.artifactLockedTag}>필수</span>
                  </span>
                  <span className={ui.artifactCheckDesc}>사내 6항목 · 변경 전/후 표</span>
                </span>
              </label>

              {SELECTABLE_ARTIFACTS.map((item) => {
                const checked = selectedArtifacts.includes(item.slug);
                return (
                  <label
                    key={item.slug}
                    className={`${ui.artifactCheck} ${checked ? ui.artifactCheckActive : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleArtifact(item.slug)}
                      disabled={confirming || regenerating}
                    />
                    <span className={ui.artifactCheckBody}>
                      <span className={ui.artifactCheckName}>{item.label}</span>
                      <span className={ui.artifactCheckDesc}>{item.desc}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          {confirmError && (
            <p className="lmsg err" style={{ marginTop: 14 }} role="alert">
              {confirmError}
            </p>
          )}

          {/* Clean Non-Overlapping Bottom Action Bar */}
          <footer className={ui.actionBar}>
            <span className={ui.actionBarNote}>
              {selectedArtifacts.length === 0 ? (
                <>
                  확정하면 <strong>개발 이슈</strong>만 생성되며, 추가 산출물은 검토 화면에서 필요 시 언제든 생성할 수 있습니다.
                </>
              ) : (
                <>
                  확정하면 각 이슈별로{" "}
                  <strong>
                    {SELECTABLE_ARTIFACTS.filter((a) => selectedArtifacts.includes(a.slug))
                      .map((a) => a.label)
                      .join(" · ")}{" "}
                    {selectedArtifacts.length}종 산출물
                  </strong>
                  이 자동 생성됩니다.
                </>
              )}
            </span>
            <div className={ui.headRight}>
              <Link className={ui.btn} href={`/projects/${project.id}/requirements/${req.id}`}>
                취소
              </Link>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                onClick={onConfirm}
                disabled={confirming || regenerating}
              >
                {confirming
                  ? "확정 및 산출물 생성 중…"
                  : selectedArtifacts.length === 4
                    ? "이슈 확정 및 산출물 4종 자동 생성"
                    : selectedArtifacts.length === 0
                      ? "개발 이슈만 확정하기"
                      : `이슈 확정 및 선택 산출물 ${selectedArtifacts.length}종 생성`}
              </button>
            </div>
          </footer>
        </main>
      </div>

      {promptOpen && (
        <Modal title="AI 이슈 분할 원칙" wide onClose={() => setPromptOpen(false)}>
          <pre
            style={{
              margin: 0,
              whiteSpace: "pre-wrap",
              fontSize: 12.8,
              lineHeight: 1.7,
              color: "#334155",
              background: "#f8fafc",
              border: "1px solid #e2e8f0",
              borderRadius: 10,
              padding: 16,
            }}
          >
            {ISSUE_SPLIT_PROMPT}
          </pre>
        </Modal>
      )}
    </div>
  );
}
