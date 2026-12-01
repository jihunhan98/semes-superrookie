"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import styles from "./JiraBridgeTest.module.css";

type TableRow = {
  item: string;
  before: string;
  after: string;
};

type SemesTemplate = {
  symptom: string;
  improvementReq: string;
  changeScope: string;
  constraintsNote: string;
  beforeState: string;
  afterState: string;
  changeTable: TableRow[];
};

type JiraProject = { id: string; key: string; name: string };
type JiraIssueType = { id: string; name: string; subtask: boolean };

const DUMMY_PRESETS: Array<{ id: string; label: string; summary: string; template: SemesTemplate }> = [
  {
    id: "amr-assign",
    label: "AMR 태스크 할당 엔진",
    summary: "[VCS] 우선순위(1~99)·선요청·맨해튼 거리 기반 AMR 태스크 할당 엔진",
    template: {
      symptom:
        "신규 반송 태스크가 집중될 때 단순 FIFO 배정으로 긴급 태스크가 지연됨\n원거리 AMR이 할당되어 전체 반송 사이클 타임이 증가함\n최소 SOC·자재 ID·입출고지 제한 조건 변경 시 VCS 재기동이 필요함",
      improvementReq:
        "태스크 우선순위(1~99, 낮은 값 우선) 및 동점 시 선요청 순으로 정렬\nAuto·미작업 가용 AMR 중 출발지까지 맨해튼 거리가 가장 가까운 호기 선택\n호기별 최소 SOC · 자재 ID · 입출고지 와일드카드(*, ?) 제한 정책 상시 변경 지원",
      changeScope:
        "PriorityTaskQueue: 우선순위(1~99) + 요청 시각 복합 정렬기 구현\nEligibilityFilter: 최소 SOC · 자재 ID · 입출고지 와일드카드 필터 추가\nManhattanDistanceCalculator: AMR 현재 좌표 ↔ 출발지 최단 거리 산출",
      constraintsNote:
        "우선순위 1~99 범위 초과 입력 시 VALIDATION_ERROR 반환\n대기 500건 · 활성 AMR 100대 기준 P99 할당 연산 100ms 이내 완료\n동일 AMR 중복 할당 0건 보장 및 IDLE 조건은 고객 최종 확정 전 설정 플래그 분리",
      beforeState:
        "대기 태스크를 요청 순서(FIFO)로만 꺼내어 첫 번째 가용 AMR에 일괄 배정\n할당 제한 조건(SOC·자재·입출고지) 변경 시 설정 파일 수정 후 재기동 필요",
      afterState:
        "우선순위(1~99 오름차순) → 선요청 → 가용 AMR 필터 → 맨해튼 거리 최단 호기 매칭\n운영 화면에서 할당 제한 정책 변경 시 1초 이내 무중단 반영",
      changeTable: [
        {
          item: "태스크 정렬 기준",
          before: "단순 요청 시각(FIFO) 정렬",
          after: "우선순위(1~99 오름차순) → 동점 시 선요청 우선"
        },
        {
          item: "AMR 매칭 기준",
          before: "가용 목록 첫 번째 호기 단순 선택",
          after: "Auto·미작업 가용 AMR 중 맨해튼 거리 최단 호기 선택"
        },
        {
          item: "할당 제한 정책",
          before: "설정 파일 수정 후 VCS 재기동 필요",
          after: "최소 SOC · 자재 ID · 입출고지 와일드카드(*, ?) 상시 무중단 반영"
        }
      ]
    }
  },
  {
    id: "alarm-recovery",
    label: "알람 조치 후 태스크 재할당",
    summary: "[VCS] AMR 태스크 진행 중 알람 발생·조치 후 기존 태스크 자동 재할당",
    template: {
      symptom:
        "AMR이 반송 태스크를 수행하던 중 알람이 발생하면 작업이 중단됨\n알람 조치(Clear) 완료 후에도 기존 진행 태스크가 자동 재할당되지 않아 운영자가 수동 재지시해야 함",
      improvementReq:
        "태스크 진행 중 알람이 발생한 AMR과 진행 태스크를 보류 컨텍스트로 추적\n알람 조치(Clear) 이벤트 수신 시 해당 AMR에 기존 진행 태스크를 최우선 자동 재할당",
      changeScope:
        "AlarmRecoveryHandler: 알람 발생 시 진행 Job 스냅샷 저장\nTaskDispatcher: 알람 해제 시 신규 대기 태스크보다 원복 태스크 최우선 배정\nVCS_STEPCHANGE_RPT 보고 및 원복 이력 로그 적재",
      constraintsNote:
        "알람 조치 후 AMR이 Auto 상태이며 최소 SOC 기준을 충족할 때만 재할당\n조치 이전에 기존 태스크가 취소(ABORTED)된 경우 재할당 금지 및 유휴 전환",
      beforeState:
        "알람 해제 후 AMR이 유휴 상태로 전환되고 기존 태스크는 수동 재할당 대기 상태로 방치됨",
      afterState:
        "알람 해제 감지 즉시 보류된 기존 태스크를 해당 AMR에 자동 원복 할당하고 Step 보고 재개",
      changeTable: [
        {
          item: "알람 조치 후 처리",
          before: "운영자가 수동으로 태스크 재지시",
          after: "진행 중이던 기존 태스크를 해당 AMR에 자동 최우선 재할당"
        },
        {
          item: "취소 태스크 예외",
          before: "수동 확인 누락 시 오할당 위험",
          after: "ABORTED 상태 자동 검증 후 재할당 차단 및 유휴 전환"
        }
      ]
    }
  }
];

const CONFIG_STORAGE_KEY = "reqops:jira-api-test:config";

/** Auto-growing textarea that NEVER shows an inner scrollbar. */
function AutoTextarea({
  value,
  onChange,
  className,
  placeholder,
  minHeight = 52
}: {
  value: string;
  onChange: (next: string) => void;
  className: string;
  placeholder?: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, minHeight)}px`;
  }, [value, minHeight]);

  return (
    <textarea
      ref={ref}
      className={className}
      value={value}
      placeholder={placeholder}
      rows={1}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function splitBullets(text: string): string[] {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim().replace(/^[-*•]\s+/, ""))
    .filter(Boolean);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildJiraWiki(t: SemesTemplate, includeTable: boolean): string {
  const ul = (text: string) => {
    const items = splitBullets(text);
    return items.length ? items.map((i) => `* ${i}`).join("\n") : "* -";
  };

  const tableBlock =
    includeTable && t.changeTable.length
      ? [
          "",
          "||항목||변경 전 (AS-IS)||변경 후 (TO-BE)||",
          ...t.changeTable.map((r) => `|${r.item || "-"}|${r.before || "-"}|${r.after || "-"}|`)
        ].join("\n")
      : "";

  return [
    "*<요구사항 접수>*",
    "*1. 현상기록*",
    ul(t.symptom),
    "",
    "*2. 개선 요청사항*",
    ul(t.improvementReq),
    "",
    "----",
    "*<요구사항 개발>*",
    "*1. 변경 범위 입력*",
    ul(t.changeScope),
    "",
    "*2. 제약 사항 정의*",
    ul(t.constraintsNote),
    "",
    "----",
    "*<변경점 설계>*",
    "*1. 변경 전*",
    ul(t.beforeState),
    "",
    "*2. 변경 후*",
    ul(t.afterState),
    tableBlock
  ]
    .join("\n")
    .trim();
}

function buildRichHtml(t: SemesTemplate, includeTable: boolean): string {
  const ul = (text: string) => {
    const items = splitBullets(text);
    if (!items.length) return "<p>-</p>";
    return `<ul style="margin:6px 0 14px;padding-left:22px;line-height:1.7;">${items
      .map((i) => `<li style="margin:3px 0;">${escapeHtml(i)}</li>`)
      .join("")}</ul>`;
  };

  const tableHtml =
    includeTable && t.changeTable.length
      ? `<table style="border-collapse:collapse;width:100%;margin-top:12px;font-size:13.5px;">
          <thead>
            <tr>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:24%;">항목</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:38%;">변경 전 (AS-IS)</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:38%;">변경 후 (TO-BE)</th>
            </tr>
          </thead>
          <tbody>
            ${t.changeTable
              .map(
                (r) => `<tr>
                  <td style="border:1px solid #cbd5e1;padding:9px 12px;font-weight:700;background:#f8fafc;">${escapeHtml(r.item)}</td>
                  <td style="border:1px solid #cbd5e1;padding:9px 12px;">${escapeHtml(r.before)}</td>
                  <td style="border:1px solid #cbd5e1;padding:9px 12px;">${escapeHtml(r.after)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`
      : "";

  return [
    `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;요구사항 접수&gt;</strong></p>`,
    `<p style="margin:6px 0 2px;"><strong>1. 현상기록</strong></p>`,
    ul(t.symptom),
    `<p style="margin:6px 0 2px;"><strong>2. 개선 요청사항</strong></p>`,
    ul(t.improvementReq),
    `<hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />`,
    `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;요구사항 개발&gt;</strong></p>`,
    `<p style="margin:6px 0 2px;"><strong>1. 변경 범위 입력</strong></p>`,
    ul(t.changeScope),
    `<p style="margin:6px 0 2px;"><strong>2. 제약 사항 정의</strong></p>`,
    ul(t.constraintsNote),
    `<hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />`,
    `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;변경점 설계&gt;</strong></p>`,
    `<p style="margin:6px 0 2px;"><strong>1. 변경 전</strong></p>`,
    ul(t.beforeState),
    `<p style="margin:6px 0 2px;"><strong>2. 변경 후</strong></p>`,
    ul(t.afterState),
    tableHtml
  ].join("");
}

function buildCleanPlain(t: SemesTemplate, includeTable: boolean): string {
  const ul = (text: string) => splitBullets(text).map((i) => `  • ${i}`).join("\n");
  const tableText =
    includeTable && t.changeTable.length
      ? [
          "",
          "[변경 전/후 비교]",
          ...t.changeTable.map((r, idx) => `  ${idx + 1}) ${r.item}\n     - 변경 전: ${r.before}\n     - 변경 후: ${r.after}`)
        ].join("\n")
      : "";
  return [
    "<요구사항 접수>",
    "1. 현상기록",
    ul(t.symptom),
    "",
    "2. 개선 요청사항",
    ul(t.improvementReq),
    "",
    "<요구사항 개발>",
    "1. 변경 범위 입력",
    ul(t.changeScope),
    "",
    "2. 제약 사항 정의",
    ul(t.constraintsNote),
    "",
    "<변경점 설계>",
    "1. 변경 전",
    ul(t.beforeState),
    "",
    "2. 변경 후",
    ul(t.afterState),
    tableText
  ].join("\n");
}

export default function JiraApiTestPage() {
  const [baseUrl, setBaseUrl] = useState("https://jira.semes.com");
  const [authType, setAuthType] = useState<"pat" | "basic">("pat");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const [connOpen, setConnOpen] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [connectedUser, setConnectedUser] = useState<string | null>(null);
  const [projects, setProjects] = useState<JiraProject[]>([]);
  const [projectKey, setProjectKey] = useState("");
  const [issueTypes, setIssueTypes] = useState<JiraIssueType[]>([]);
  const [issueTypeId, setIssueTypeId] = useState("");

  const [activePresetId, setActivePresetId] = useState(DUMMY_PRESETS[0].id);
  const [summary, setSummary] = useState(DUMMY_PRESETS[0].summary);
  const [template, setTemplate] = useState<SemesTemplate>(DUMMY_PRESETS[0].template);
  const [includeTable, setIncludeTable] = useState(true);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");

  const [submitting, setSubmitting] = useState(false);
  const [createdIssue, setCreatedIssue] = useState<{ key: string; browseUrl: string } | null>(null);
  const [createdSubtask, setCreatedSubtask] = useState<{ key: string; browseUrl: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);

  const standardTypes = useMemo(() => issueTypes.filter((t) => !t.subtask), [issueTypes]);
  const subtaskTypes = useMemo(() => issueTypes.filter((t) => t.subtask), [issueTypes]);

  function addLog(text: string) {
    const time = new Date().toLocaleTimeString("ko-KR", { hour12: false });
    setLogs((prev) => [...prev, `[${time}] ${text}`]);
  }

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CONFIG_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<{
          baseUrl: string;
          authType: "pat" | "basic";
          token: string;
          username: string;
          projectKey: string;
        }>;
        if (parsed.baseUrl) setBaseUrl(parsed.baseUrl);
        if (parsed.authType === "pat" || parsed.authType === "basic") setAuthType(parsed.authType);
        if (parsed.token) setToken(parsed.token);
        if (parsed.username) setUsername(parsed.username);
        if (parsed.projectKey) setProjectKey(parsed.projectKey);
      }
    } catch {
      // ignore
    }
  }, []);

  function saveConfig(nextProjectKey?: string) {
    try {
      window.localStorage.setItem(
        CONFIG_STORAGE_KEY,
        JSON.stringify({
          baseUrl: baseUrl.trim(),
          authType,
          token,
          username,
          projectKey: nextProjectKey ?? projectKey
        })
      );
    } catch {
      // ignore
    }
  }

  async function testConnection(overrideProjectKey?: string) {
    setError(null);
    setNotice(null);
    setConnecting(true);
    saveConfig(overrideProjectKey);

    try {
      addLog(`Jira 연결 확인: ${baseUrl.trim()}`);
      const res = await fetch("/api/jira-test/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: baseUrl.trim(),
          authType,
          token,
          username,
          password,
          projectKey: overrideProjectKey ?? projectKey
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `연결 실패 (HTTP ${res.status})`);
      }

      setConnectedUser(data.user?.displayName || "Jira 사용자");
      const loadedProjects: JiraProject[] = data.projects || [];
      setProjects(loadedProjects);

      const selectedKey = data.selectedProjectKey || loadedProjects[0]?.key || "";
      setProjectKey(selectedKey);
      saveConfig(selectedKey);

      const types: JiraIssueType[] = data.issueTypes || [];
      setIssueTypes(types);
      const firstStandard = types.find((t) => !t.subtask) || types[0];
      setIssueTypeId(firstStandard?.id || "");
      setConnOpen(false);

      addLog(`✓ 연결 성공 (${data.user?.displayName}) · 프로젝트 ${loadedProjects.length}개 로드됨`);
      setNotice(`Jira 연결 완료 (${data.user?.displayName}) — 아래 문서를 검토·수정하고 하단 [Jira에 올리고 바로 열기]를 누르세요.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      addLog(`연결 오류: ${msg}`);
    } finally {
      setConnecting(false);
    }
  }

  async function handleProjectChange(newKey: string) {
    setProjectKey(newKey);
    saveConfig(newKey);
    if (connectedUser) {
      await testConnection(newKey);
    }
  }

  async function submitToJira(mode: "create" | "update" | "subtask") {
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      const wikiDescription =
        mode === "subtask"
          ? [
              "*<기능 요구사항 (FR) 산출물>*",
              `* 상위 개발 이슈: ${createdIssue?.key}`,
              "* 기본 동작: 우선순위(1~99) 오름차순 및 맨해튼 거리 최단 가용 AMR 배정",
              "* 예외 동작: 가용 AMR 0대 시 PENDING 큐 유지 후 1초 주기 재평가",
              "",
              "||구분||선행 조건||수행 시나리오||후행 조건||",
              "|기본 동작|대기 태스크 ≥ 2건, 가용 AMR ≥ 2대|우선순위·선요청 정렬 후 맨해튼 거리 최소 AMR 선택|ASSIGNED 전환 및 VCS_STEPCHANGE_RPT 보고|",
              "|예외 동작|가용 AMR 0대 또는 최소 SOC 미달|할당 보류 및 PENDING 큐 유지|오할당 0건 보장|"
            ].join("\n")
          : buildJiraWiki(template, includeTable);

      const subType = subtaskTypes[0];
      if (mode === "subtask" && (!createdIssue || !subType)) {
        throw new Error("이 프로젝트에서 사용 가능한 하위 작업(Sub-task) 유형이 없습니다.");
      }

      const payload = {
        baseUrl: baseUrl.trim(),
        authType,
        token,
        username,
        password,
        projectKey,
        issueTypeId: mode === "subtask" ? subType?.id : issueTypeId,
        summary: mode === "subtask" ? `[FR 산출물] ${summary}` : summary,
        description: wikiDescription,
        issueKey: mode === "update" ? createdIssue?.key : undefined,
        parentKey: mode === "subtask" ? createdIssue?.key : undefined
      };

      addLog(
        mode === "update"
          ? `${createdIssue?.key} 내용 덮어쓰기 업데이트 요청`
          : mode === "subtask"
            ? `${createdIssue?.key} 하위 산출물 생성 요청`
            : `새 Jira 이슈 생성 요청 (${projectKey})`
      );

      const res = await fetch("/api/jira-test/issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Jira 요청 실패 (HTTP ${res.status})`);
      }

      if (mode === "subtask") {
        setCreatedSubtask({ key: data.key, browseUrl: data.browseUrl });
        addLog(`✓ 하위 산출물 생성 완료: ${data.key}`);
        setNotice(`하위 산출물 ${data.key}가 생성되었습니다.`);
      } else if (mode === "update") {
        addLog(`✓ ${data.key} 내용 덮어쓰기 완료`);
        setNotice(`${data.key}의 내용이 최신 상태로 업데이트되었습니다.`);
      } else {
        setCreatedIssue({ key: data.key, browseUrl: data.browseUrl });
        setCreatedSubtask(null);
        addLog(`✓ Jira 이슈 생성 완료: ${data.key}`);
        setNotice(`Jira 이슈 ${data.key}가 생성되어 새 탭으로 열렸습니다.`);
      }

      if (data.browseUrl) {
        window.open(data.browseUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      addLog(`오류: ${msg}`);
    } finally {
      setSubmitting(false);
    }
  }

  async function copyRichFormatAndOpenJira() {
    setError(null);
    const html = buildRichHtml(template, includeTable);
    const plain = buildCleanPlain(template, includeTable);

    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plain], { type: "text/plain" })
          })
        ]);
      } else {
        await navigator.clipboard.writeText(plain);
      }
      addLog("✓ 서식(제목 · 글머리 · 표) 클립보드 복사 완료");
      setNotice("서식과 표가 복사되었습니다. 열린 Jira 설명칸에서 Ctrl+A → Ctrl+V로 붙여넣으세요.");
      const targetUrl = baseUrl.trim();
      if (/^https?:\/\//i.test(targetUrl)) {
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      setError(`클립보드 복사 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function updateField<K extends keyof SemesTemplate>(key: K, value: SemesTemplate[K]) {
    setTemplate((prev) => ({ ...prev, [key]: value }));
  }

  function updateTableRow(index: number, field: keyof TableRow, value: string) {
    setTemplate((prev) => ({
      ...prev,
      changeTable: prev.changeTable.map((row, i) => (i === index ? { ...row, [field]: value } : row))
    }));
  }

  function addTableRow() {
    setTemplate((prev) => ({
      ...prev,
      changeTable: [...prev.changeTable, { item: "", before: "", after: "" }]
    }));
  }

  function removeTableRow(index: number) {
    setTemplate((prev) => ({
      ...prev,
      changeTable: prev.changeTable.filter((_, i) => i !== index)
    }));
  }

  return (
    <div className={styles.page}>
      <header className={styles.topbar}>
        <div className={styles.brandRow}>
          <span className={styles.mark}>RE</span>
          <span className={styles.title}>Jira 개발 이슈 작성 &amp; 연동</span>
        </div>
        <div className={styles.topRight}>
          <Link className={styles.backLink} href="/login">
            시작 화면
          </Link>
          <Link className={styles.backLink} href="/dashboard">
            대시보드
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        {/* ── Compact Collapsible Jira Connection Strip ── */}
        <section className={styles.connBar}>
          <div className={styles.connSummaryRow}>
            <div className={styles.connLeft}>
              <span className={connectedUser ? styles.dotOk : styles.dotIdle} />
              <span className={styles.connTitle}>
                {connectedUser ? `Jira 연결됨 · ${connectedUser}` : "Jira 연결 필요"}
              </span>
              <span className={styles.connMeta}>{baseUrl}</span>
            </div>

            <div className={styles.connInlineSelects}>
              {projects.length > 0 && (
                <>
                  <label className={styles.inlineSelectWrap}>
                    프로젝트
                    <select
                      className={styles.inlineSelect}
                      value={projectKey}
                      onChange={(e) => handleProjectChange(e.target.value)}
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.key}>
                          [{p.key}] {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={styles.inlineSelectWrap}>
                    유형
                    <select
                      className={styles.inlineSelect}
                      value={issueTypeId}
                      onChange={(e) => setIssueTypeId(e.target.value)}
                    >
                      {(standardTypes.length ? standardTypes : issueTypes).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <button
                type="button"
                className={styles.btnGhost}
                onClick={() => setConnOpen((v) => !v)}
              >
                {connOpen ? "설정 접기 ▲" : "연결 설정 ▼"}
              </button>
            </div>
          </div>

          {connOpen && (
            <div className={authType === "pat" ? styles.connForm : styles.connFormBasic}>
              <div>
                <label className={styles.fieldLabel} htmlFor="jira-base">
                  사내 Jira 주소
                </label>
                <input
                  id="jira-base"
                  className={styles.input}
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://jira.semes.com"
                />
              </div>

              <div>
                <label className={styles.fieldLabel}>인증 방식</label>
                <div className={styles.segRow} style={{ width: "100%" }}>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={`${styles.segBtn} ${authType === "pat" ? styles.segBtnActive : ""}`}
                    onClick={() => setAuthType("pat")}
                  >
                    PAT 토큰
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={`${styles.segBtn} ${authType === "basic" ? styles.segBtnActive : ""}`}
                    onClick={() => setAuthType("basic")}
                  >
                    ID / PW
                  </button>
                </div>
              </div>

              {authType === "pat" ? (
                <div>
                  <label className={styles.fieldLabel} htmlFor="jira-pat">
                    Personal Access Token (프로필 → 개인 액세스 토큰)
                  </label>
                  <input
                    id="jira-pat"
                    type="password"
                    className={styles.input}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="발급받은 PAT 토큰 입력"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className={styles.fieldLabel} htmlFor="jira-user">
                      아이디 / 사번
                    </label>
                    <input
                      id="jira-user"
                      className={styles.input}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={styles.fieldLabel} htmlFor="jira-pass">
                      비밀번호
                    </label>
                    <input
                      id="jira-pass"
                      type="password"
                      className={styles.input}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                </>
              )}

              <button
                type="button"
                className={styles.btnPrimary}
                disabled={connecting}
                onClick={() => testConnection()}
              >
                {connecting ? "확인 중..." : "연결 테스트"}
              </button>
            </div>
          )}
        </section>

        {error && <div className={styles.alertErr}>{error}</div>}
        {notice && (
          <div className={styles.alertOk}>
            <span>{notice}</span>
            {createdIssue && (
              <a
                className={styles.alertLink}
                href={createdIssue.browseUrl}
                target="_blank"
                rel="noreferrer"
              >
                {createdIssue.key} 열기 ↗
              </a>
            )}
          </div>
        )}

        {/* ── Full-Width Clean Document Canvas (NO inner box scrollbars!) ── */}
        <article className={styles.docSheet}>
          <div className={styles.docToolbar}>
            <div className={styles.presetGroup}>
              <span className={styles.presetLabel}>예시 불러오기</span>
              {DUMMY_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`${styles.presetChip} ${activePresetId === p.id ? styles.presetChipActive : ""}`}
                  onClick={() => {
                    setActivePresetId(p.id);
                    setSummary(p.summary);
                    setTemplate(p.template);
                    addLog(`'${p.label}' 예시 적용`);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className={styles.segRow}>
              <button
                type="button"
                className={`${styles.segBtn} ${viewMode === "edit" ? styles.segBtnActive : ""}`}
                onClick={() => setViewMode("edit")}
              >
                편집 모드
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${viewMode === "preview" ? styles.segBtnActive : ""}`}
                onClick={() => setViewMode("preview")}
              >
                Jira 미리보기
              </button>
            </div>
          </div>

          {viewMode === "edit" ? (
            <div className={styles.docBody}>
              {/* Document Title (Summary) */}
              <div className={styles.titleBlock}>
                <div className={styles.titleKicker}>이슈 제목 (SUMMARY)</div>
                <input
                  className={styles.summaryInput}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="이슈 제목을 입력하세요"
                />
              </div>

              {/* Section 1: <요구사항 접수> */}
              <section className={styles.docSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;요구사항 접수&gt;</span>
                  <span className={styles.sectionLine} />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 현상기록</span>
                    <span className={styles.itemHint}>줄바꿈마다 불릿 항목으로 자동 정리됩니다</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.symptom}
                    onChange={(v) => updateField("symptom", v)}
                  />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 개선 요청사항</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.improvementReq}
                    onChange={(v) => updateField("improvementReq", v)}
                  />
                </div>
              </section>

              {/* Section 2: <요구사항 개발> */}
              <section className={styles.docSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;요구사항 개발&gt;</span>
                  <span className={styles.sectionLine} />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 변경 범위 입력</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.changeScope}
                    onChange={(v) => updateField("changeScope", v)}
                  />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 제약 사항 정의</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.constraintsNote}
                    onChange={(v) => updateField("constraintsNote", v)}
                  />
                </div>
              </section>

              {/* Section 3: <변경점 설계> */}
              <section className={styles.docSection}>
                <div className={styles.sectionHeader}>
                  <span className={styles.sectionTag}>&lt;변경점 설계&gt;</span>
                  <span className={styles.sectionLine} />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>1. 변경 전 (AS-IS)</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.beforeState}
                    onChange={(v) => updateField("beforeState", v)}
                  />
                </div>

                <div className={styles.itemBlock}>
                  <div className={styles.itemTitle}>
                    <span>2. 변경 후 (TO-BE)</span>
                  </div>
                  <AutoTextarea
                    className={styles.autoTextarea}
                    value={template.afterState}
                    onChange={(v) => updateField("afterState", v)}
                  />
                </div>

                {/* Spacious Full-Width Comparison Table */}
                <div className={styles.tableWrap}>
                  <div className={styles.tableHeaderBar}>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={includeTable}
                        onChange={(e) => setIncludeTable(e.target.checked)}
                      />
                      변경 전/후 비교 표 포함
                    </label>
                    {includeTable && (
                      <button type="button" className={styles.btnSecondary} onClick={addTableRow}>
                        + 행 추가
                      </button>
                    )}
                  </div>

                  {includeTable && (
                    <table className={styles.specTable}>
                      <thead>
                        <tr>
                          <th style={{ width: "22%" }}>항목</th>
                          <th style={{ width: "37%" }}>변경 전 (AS-IS)</th>
                          <th style={{ width: "37%" }}>변경 후 (TO-BE)</th>
                          <th style={{ width: "4%" }} />
                        </tr>
                      </thead>
                      <tbody>
                        {template.changeTable.map((row, idx) => (
                          <tr key={idx}>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.item}
                                minHeight={34}
                                placeholder="항목명"
                                onChange={(v) => updateTableRow(idx, "item", v)}
                              />
                            </td>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.before}
                                minHeight={34}
                                placeholder="변경 전 내용"
                                onChange={(v) => updateTableRow(idx, "before", v)}
                              />
                            </td>
                            <td>
                              <AutoTextarea
                                className={styles.cellTextarea}
                                value={row.after}
                                minHeight={34}
                                placeholder="변경 후 내용"
                                onChange={(v) => updateTableRow(idx, "after", v)}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                className={styles.rowDelBtn}
                                title="행 삭제"
                                onClick={() => removeTableRow(idx)}
                              >
                                ×
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </div>
          ) : (
            <div className={styles.previewBody}>
              <div className={styles.previewTitle}>{summary}</div>
              <div dangerouslySetInnerHTML={{ __html: buildRichHtml(template, includeTable) }} />
            </div>
          )}
        </article>

        {/* ── Collapsible Log Drawer (Hidden by default so zero visual clutter!) ── */}
        {showLogs && (
          <section className={styles.logDrawer}>
            <div className={styles.logDrawerHead}>
              <span>실행 로그 ({logs.length})</span>
              <button type="button" className={styles.btnGhost} style={{ color: "#94a3b8" }} onClick={() => setLogs([])}>
                지우기
              </button>
            </div>
            <ul className={styles.logDrawerList}>
              {logs.length === 0 ? (
                <li style={{ color: "#64748b" }}>아직 실행 기록이 없습니다.</li>
              ) : (
                logs.map((line, i) => <li key={i}>{line}</li>)
              )}
            </ul>
          </section>
        )}
      </main>

      {/* ── Sticky Frosted Bottom Action Dock ── */}
      <footer className={styles.bottomDock}>
        <div className={styles.bottomDockInner}>
          <div className={styles.dockLeft}>
            {createdIssue && (
              <a
                className={styles.issueChip}
                href={createdIssue.browseUrl}
                target="_blank"
                rel="noreferrer"
              >
                ✓ {createdIssue.key} 생성됨 · 열기 ↗
              </a>
            )}
            {createdSubtask && (
              <a
                className={styles.issueChip}
                href={createdSubtask.browseUrl}
                target="_blank"
                rel="noreferrer"
              >
                ✓ 하위 산출물 {createdSubtask.key} ↗
              </a>
            )}
            <button
              type="button"
              className={styles.btnGhost}
              onClick={() => setShowLogs((v) => !v)}
            >
              실행 로그 ({logs.length}) {showLogs ? "▼" : "▲"}
            </button>
          </div>

          <div className={styles.dockRight}>
            <button type="button" className={styles.btnSecondary} onClick={copyRichFormatAndOpenJira}>
              서식(표 포함) 복사 + Jira 열기
            </button>

            {!createdIssue ? (
              <button
                type="button"
                className={styles.btnPrimary}
                disabled={submitting || !connectedUser}
                onClick={() => submitToJira("create")}
              >
                {submitting ? "Jira에 올리는 중..." : "Jira에 올리고 바로 열기 ↗"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.btnGreen}
                  disabled={submitting}
                  onClick={() => submitToJira("update")}
                >
                  {submitting ? "업데이트 중..." : `${createdIssue.key} 덮어쓰기 업데이트`}
                </button>
                {subtaskTypes.length > 0 && (
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={submitting}
                    onClick={() => submitToJira("subtask")}
                  >
                    하위 산출물(Sub-task) 생성
                  </button>
                )}
                <button
                  type="button"
                  className={styles.btnGhost}
                  onClick={() => {
                    setCreatedIssue(null);
                    setCreatedSubtask(null);
                  }}
                >
                  새 이슈로
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
