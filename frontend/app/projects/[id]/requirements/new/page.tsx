"use client";

import { useEffect, useState, type DragEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Header from "../../../../components/Header";
import ProjectSidebar from "../../../../components/ProjectSidebar";
import AutoTextarea from "../../../../components/AutoTextarea";
import { createRequirement, getProject, uploadRequirementAttachment, type ProjectDetail } from "../../../../lib/api";
import { getCurrentUser } from "../../../../lib/session";
import ui from "../../../../components/UnifiedWorkspace.module.css";

const SAMPLE_REQUIREMENT = [
  "1. 태스크 우선순위 값은 1~99이며, 값이 낮은 태스크를 먼저 할당한다.",
  "2. 우선순위가 같으면 먼저 요청된 태스크를 먼저 할당한다.",
  "3. 가용 AMR은 IDLE 상태이고, Auto 모드이며, 현재 수행 중인 작업이 없는 AMR 중 출발지까지 맨해튼 거리가 가장 짧은 장비를 선택한다.",
  "4. AMR이 태스크 진행 중 알람이 발생하고 조치되면, 최소 SOC 기준 이상인 경우 진행 중이던 태스크를 재할당한다.",
].join("\n");

export default function RequirementNewPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [requesterDept, setRequesterDept] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [fileWarning, setFileWarning] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const draftStorageKey = Number.isFinite(projectId) ? `reqops:req-new-draft:${projectId}` : "";

  useEffect(() => {
    const user = getCurrentUser();
    if (!user) {
      router.replace("/login");
      return;
    }
    if (!Number.isFinite(projectId)) return;
    getProject(projectId, user.id)
      .then((p) => {
        setProject(p);
        let restored = false;
        if (draftStorageKey) {
          try {
            const raw = window.localStorage.getItem(draftStorageKey);
            if (raw) {
              const saved = JSON.parse(raw) as { title?: string; content?: string; requesterDept?: string; requesterName?: string };
              if (saved.title || saved.content) {
                setTitle(saved.title ?? "");
                setContent(saved.content ?? "");
                setRequesterDept(saved.requesterDept ?? user.dept ?? "");
                setRequesterName(saved.requesterName ?? user.name);
                setDraftRestored(true);
                restored = true;
              }
            }
          } catch {
            /* ignore broken localStorage */
          }
        }
        if (!restored) {
          setRequesterDept(user.dept ?? "");
          setRequesterName(user.name);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "프로젝트를 불러오지 못했습니다."));
  }, [projectId, router, draftStorageKey]);

  useEffect(() => {
    if (!draftStorageKey || !project) return;
    try {
      if (!title.trim() && !content.trim()) {
        window.localStorage.removeItem(draftStorageKey);
      } else {
        window.localStorage.setItem(
          draftStorageKey,
          JSON.stringify({ title, content, requesterDept, requesterName }),
        );
      }
    } catch {
      /* ignore quota errors */
    }
  }, [draftStorageKey, project, title, content, requesterDept, requesterName]);

  function addFiles(incoming: File[]) {
    if (!incoming.length) return;
    const rejected: string[] = [];
    const valid: File[] = [];
    for (const f of incoming) {
      if (f.size === 0) {
        rejected.push(`${f.name} (빈 파일)`);
      } else if (f.size > 10 * 1024 * 1024) {
        rejected.push(`${f.name} (10MB 초과)`);
      } else {
        valid.push(f);
      }
    }
    setFileWarning(rejected.length ? `업로드 제외: ${rejected.join(", ")}` : null);
    if (!valid.length) return;
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}-${f.size}`));
      const next = [...prev];
      for (const f of valid) {
        const key = `${f.name}-${f.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push(f);
        }
      }
      return next;
    });
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (saving) return;
    addFiles(Array.from(e.dataTransfer.files ?? []));
  }

  async function onSubmit() {
    const user = getCurrentUser();
    if (!user || saving) return;
    if (!title.trim() || !content.trim()) {
      setSaveError("요구사항 제목과 내용은 필수입니다.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const created = await createRequirement(projectId, {
        userId: user.id,
        title: title.trim(),
        content: content.trim(),
        requesterDept: requesterDept.trim(),
        requesterName: requesterName.trim(),
      });
      if (draftStorageKey) {
        try {
          window.localStorage.removeItem(draftStorageKey);
        } catch {
          /* ignore */
        }
      }
      const failed: string[] = [];
      for (const file of files) {
        try {
          await uploadRequirementAttachment(projectId, created.id, user.id, file);
        } catch {
          failed.push(file.name);
        }
      }
      const warning = failed.length
        ? `?attachmentWarning=${encodeURIComponent(`${failed.join(", ")} 업로드 실패 · 요구사항은 정상 저장됨`)}`
        : "";
      router.push(`/projects/${projectId}/requirements/${created.id}/edit${warning}`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "등록에 실패했습니다.");
      setSaving(false);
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

  if (!project) {
    return (
      <div className="appshell">
        <Header />
        <main className={`main ${ui.page}`}>
          <div className="placeholder">불러오는 중…</div>
        </main>
      </div>
    );
  }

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
            <span>새 요구사항 등록</span>
          </div>

          <header className={ui.pageHead}>
            <div>
              <div className={ui.headLeft}>
                <span className={ui.keyPill}>NEW</span>
                <h1 className={ui.pageTitle}>새 요구사항 등록</h1>
                <span className={ui.autoIdBadge}>ID 자동 부여 (REQ-01…)</span>
              </div>
              <p className={ui.pageSubtitle}>
                요구사항 제목과 원문을 입력하면 관리 ID(REQ-01…)는 서버가 자동으로 부여하고 AI가 즉시 분석합니다.
              </p>
            </div>
            <div className={ui.headRight}>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnSoftBlue}`}
                disabled={saving}
                onClick={() => {
                  if (!title.trim()) setTitle("AMR 우선순위 기반 태스크 할당 및 알람 재할당 정책");
                  setContent(SAMPLE_REQUIREMENT);
                }}
              >
                예시 요구사항 채우기
              </button>
            </div>
          </header>

          <div className={ui.split65}>
            {/* Main Document Form Card */}
            <section className={ui.card}>
              <div className={ui.cardHead}>
                <span className={ui.cardHeadTitle}>요구사항 입력</span>
                <span className={ui.cardHeadHint}>필수 항목: 요구사항 제목, 요구사항 내용 · ID는 등록 시 자동 생성</span>
              </div>
              <div className={ui.cardBody}>
                <label className={ui.field} style={{ marginBottom: 14 }}>
                  <span className={ui.fieldLabel}>요구사항 제목 *</span>
                  <input
                    className={ui.input}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="예: AMR 우선순위 기반 태스크 할당 및 알람 복구 정책"
                    maxLength={200}
                    disabled={saving}
                  />
                </label>

                <div className={ui.fieldGrid2}>
                  <label className={ui.field}>
                    <span className={ui.fieldLabel}>요청자 소속</span>
                    <input
                      className={ui.input}
                      value={requesterDept}
                      onChange={(e) => setRequesterDept(e.target.value)}
                      placeholder="예: 삼성전자 EDS · 설비공정그룹"
                      disabled={saving}
                    />
                  </label>
                  <label className={ui.field}>
                    <span className={ui.fieldLabel}>요청자 이름</span>
                    <input
                      className={ui.input}
                      value={requesterName}
                      onChange={(e) => setRequesterName(e.target.value)}
                      placeholder="예: 김민석 책임"
                      disabled={saving}
                    />
                  </label>
                </div>

                <label className={ui.field}>
                  <span className={ui.fieldLabel} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>요구사항 내용 *</span>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: content.length > 15000 ? "#b45309" : "#64748b" }}>
                      {content.length.toLocaleString()}자{draftRestored ? " · 임시저장 복원됨" : ""}
                    </span>
                  </span>
                  <AutoTextarea
                    className={`${ui.textarea} ${ui.docTextarea}`}
                    value={content}
                    onChange={setContent}
                    placeholder="요구사항 원문을 입력하세요. 문장별 번호(1., 2.)로 작성하면 AI 검토와 이슈 분할 정확도가 더욱 높아집니다."
                    disabled={saving}
                  />
                </label>

                {content.length > 15000 && (
                  <p className="lmsg" role="status" style={{ marginTop: 8, marginBottom: 0 }}>
                    요구사항 본문이 매우 깁니다({content.length.toLocaleString()}자). AI 분석 속도와 정확도를 높이려면 주제별로 나누어 등록하는 것을 권장합니다.
                  </p>
                )}

                {fileWarning && (
                  <p className="lmsg err" role="alert" style={{ marginTop: 8, marginBottom: 0 }}>
                    {fileWarning}
                  </p>
                )}

                <div
                  className={`${ui.dropzone} ${dragOver ? ui.dropzoneActive : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                >
                  <div className={ui.dropzoneText}>
                    <strong>참고 자료 첨부 (드래그 앤 드롭 또는 파일 선택)</strong>
                    <span>TXT, PDF, DOCX · 파일당 최대 10MB · 스캔 이미지는 원본만 보존</span>
                  </div>
                  <label className={`${ui.btn} ${ui.btnSm}`} style={{ position: "relative", overflow: "hidden" }}>
                    파일 선택
                    <input
                      type="file"
                      multiple
                      accept=".txt,.pdf,.docx,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      onChange={(e) => addFiles(Array.from(e.target.files ?? []))}
                      disabled={saving}
                      style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }}
                    />
                  </label>
                  {files.length > 0 && (
                    <ul className={ui.fileList}>
                      {files.map((file, idx) => (
                        <li key={`${file.name}-${file.size}`} className={ui.fileChip}>
                          <span>{file.name}</span>
                          <small style={{ color: "#64748b" }}>{Math.ceil(file.size / 1024)} KB</small>
                          <button
                            type="button"
                            className={ui.fileChipRemove}
                            aria-label={`${file.name} 제거`}
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>

            {/* Right AI Review Guide Card */}
            <aside className={ui.card}>
              <div className={ui.cardHead}>
                <span className={ui.cardHeadTitle}>등록 직후 AI가 점검하는 항목</span>
              </div>
              <div className={ui.cardBody}>
                <ul className={ui.guideList}>
                  <li>
                    <strong>1. 어디가 문제인가 (원문 위치 특정)</strong>
                    모호한 표현, 누락된 경계 조건(범위 초과·예외 처리), 주체 불명확 구절을 원문에서 정확히 짚어냅니다.
                  </li>
                  <li>
                    <strong>2. 기존 확정 요구사항 상충 검사</strong>
                    프로젝트에 이미 확정된 다른 요구사항과 충돌하는 조건이 있으면 즉시 상충 경고와 비교 원문을 띄웁니다.
                  </li>
                  <li>
                    <strong>3. 프로젝트 도메인 용어 자동 정리</strong>
                    새로운 약어·장비 용어를 감지해 프로젝트 용어사전에 자동으로 정리합니다.
                  </li>
                </ul>
              </div>
            </aside>
          </div>

          {saveError && (
            <p className="lmsg err" style={{ marginTop: 14 }}>
              {saveError}
            </p>
          )}

          {saving && (
            <div className="ai-review-loading" role="status" style={{ marginTop: 16 }}>
              <span className="ai-review-spinner" />
              <div>
                <b>요구사항을 저장하고 AI 초기 검토를 실행하고 있습니다…</b>
                <p>완료되면 검토·수정 화면으로 자동 이동합니다.</p>
              </div>
            </div>
          )}

          <footer className={ui.actionBar}>
            <span className={ui.actionBarNote}>
              등록하면 상태는 <strong>접수</strong>가 되며, AI 검토 화면으로 바로 이동합니다.
            </span>
            <div className={ui.headRight}>
              <button
                type="button"
                className={ui.btn}
                onClick={() => router.push(`/projects/${projectId}/requirements`)}
                disabled={saving}
              >
                취소
              </button>
              <button
                type="button"
                className={`${ui.btn} ${ui.btnPrimary}`}
                onClick={onSubmit}
                disabled={saving}
              >
                {saving ? "등록 및 AI 분석 중…" : "등록하고 AI 검토 시작 →"}
              </button>
            </div>
          </footer>
        </main>
      </div>
    </div>
  );
}
