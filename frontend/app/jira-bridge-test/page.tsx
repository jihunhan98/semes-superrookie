"use client";

import { useEffect, useMemo, useState } from "react";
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
    label: "프리셋 1 · AMR 태스크 할당 엔진",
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
    label: "프리셋 2 · 알람 조치 후 태스크 재할당",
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
    return `<ul style="margin:4px 0 10px;padding-left:22px;">${items
      .map((i) => `<li style="margin:2px 0;">${escapeHtml(i)}</li>`)
      .join("")}</ul>`;
  };

  const tableHtml =
    includeTable && t.changeTable.length
      ? `<table style="border-collapse:collapse;width:100%;margin-top:8px;">
          <thead>
            <tr>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;">항목</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;">변경 전 (AS-IS)</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;">변경 후 (TO-BE)</th>
            </tr>
          </thead>
          <tbody>
            ${t.changeTable
              .map(
                (r) => `<tr>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;font-weight:700;">${escapeHtml(r.item)}</td>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;">${escapeHtml(r.before)}</td>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;">${escapeHtml(r.after)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`
      : "";

  return [
    `<p><strong>&lt;요구사항 접수&gt;</strong></p>`,
    `<p><strong>1. 현상기록</strong></p>`,
    ul(t.symptom),
    `<p><strong>2. 개선 요청사항</strong></p>`,
    ul(t.improvementReq),
    `<hr />`,
    `<p><strong>&lt;요구사항 개발&gt;</strong></p>`,
    `<p><strong>1. 변경 범위 입력</strong></p>`,
    ul(t.changeScope),
    `<p><strong>2. 제약 사항 정의</strong></p>`,
    ul(t.constraintsNote),
    `<hr />`,
    `<p><strong>&lt;변경점 설계&gt;</strong></p>`,
    `<p><strong>1. 변경 전</strong></p>`,
    ul(t.beforeState),
    `<p><strong>2. 변경 후</strong></p>`,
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
  // Step 1: Connection config (persisted in localStorage for convenience)
  const [baseUrl, setBaseUrl] = useState("https://jira.semes.com");
  const [authType, setAuthType] = useState<"pat" | "basic">("pat");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const [connecting, setConnecting] = useState(false);
  const [connectedUser, setConnectedUser] = useState<string | null>(null);
  const [projects, setProjects] = useState<JiraProject[]>([]);
  const [projectKey, setProjectKey] = useState("");
  const [issueTypes, setIssueTypes] = useState<JiraIssueType[]>([]);
  const [issueTypeId, setIssueTypeId] = useState("");

  // Step 2: SEMES 6-item template + comparison table
  const [summary, setSummary] = useState(DUMMY_PRESETS[0].summary);
  const [template, setTemplate] = useState<SemesTemplate>(DUMMY_PRESETS[0].template);
  const [includeTable, setIncludeTable] = useState(true);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");

  // Step 3: Submission results & logs
  const [submitting, setSubmitting] = useState(false);
  const [createdIssue, setCreatedIssue] = useState<{ key: string; browseUrl: string } | null>(null);
  const [createdSubtask, setCreatedSubtask] = useState<{ key: string; browseUrl: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);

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
      // ignore storage errors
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
      addLog(`사내 Jira 연결 테스트 요청: ${baseUrl.trim()}`);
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

      addLog(
        `✓ 연결 성공 (${data.user?.displayName}) · 프로젝트 ${loadedProjects.length}개 · '${selectedKey}' 이슈 유형 ${types.length}개 로드됨`
      );
      setNotice(`Jira 연결 성공! 이제 아래에서 [Jira에 올리고 바로 열기]를 눌러 서식과 표가 어떻게 올라가는지 바로 확인하세요.`);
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
              "*<기능 요구사항 (FR) 산출물 테스트>*",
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
          ? `기존 이슈(${createdIssue?.key}) 내용 덮어쓰기 업데이트 중...`
          : mode === "subtask"
            ? `${createdIssue?.key} 하위 산출물(Sub-task) 생성 중...`
            : `공식 Jira REST API로 새 이슈 생성 중 (${projectKey})...`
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
        setNotice(`산출물 하위 작업(${data.key})이 생성되었습니다!`);
      } else if (mode === "update") {
        addLog(`✓ ${data.key} 내용 덮어쓰기 업데이트 완료!`);
        setNotice(`${data.key}의 제목과 본문(표 포함)이 최신 내용으로 업데이트되었습니다.`);
      } else {
        setCreatedIssue({ key: data.key, browseUrl: data.browseUrl });
        setCreatedSubtask(null);
        addLog(`✓ 진짜 Jira 이슈 생성 완료: ${data.key} → 새 탭으로 엽니다.`);
        setNotice(`진짜 Jira 이슈 ${data.key}가 생성되었습니다! 새 탭에서 깔끔하게 렌더링된 사내 양식과 표를 확인해 보세요.`);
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
      addLog("✓ 서식(굵은 제목 · 글머리 · 실제 표)을 Rich HTML 클립보드에 복사했습니다.");
      setNotice("서식과 표가 복사되었습니다! 열린 Jira 설명칸에서 Ctrl+A → Ctrl+V를 누르면 표까지 그대로 붙습니다.");
      const targetUrl = baseUrl.trim();
      if (/^https?:\/\//i.test(targetUrl)) {
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`클립보드 복사 실패: ${msg}`);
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

  return (
    <div className={styles.page}>
      <header className={styles.topbar}>
        <div className={styles.brandRow}>
          <span className={styles.mark}>RE</span>
          <span className={styles.title}>Jira 공식 API · 서식 연동 테스트 (확장프로그램 불필요 · 방안 D)</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className={styles.backLink} href="/login">
            ← 시작 화면
          </Link>
          <Link className={styles.backLink} href="/dashboard">
            대시보드
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        {/* STEP 1: Direct Jira Connection Card (Zero extension, Zero admin wall) */}
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <div className={styles.cardTitle}>
              <span className={styles.stepBadge}>STEP 1</span>
              사내 Jira 연결 설정 (1회 입력 · 확장프로그램 불필요)
            </div>
            <span className={connectedUser ? styles.statusPillOk : styles.statusPillIdle}>
              {connectedUser ? `✓ 연결됨 · ${connectedUser}` : "미연결 · 아래에서 바로 테스트"}
            </span>
          </div>

          <div className={styles.fieldRow3}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-base">
                사내 Jira 기본 주소 *
              </label>
              <input
                id="jira-base"
                className={styles.input}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="예: https://jira.semes.com 또는 https://.../jira"
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>인증 방식</label>
              <div className={styles.segRow} style={{ width: "100%" }}>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={`${styles.segBtn} ${authType === "pat" ? styles.segBtnActive : ""}`}
                  onClick={() => setAuthType("pat")}
                >
                  PAT 토큰 (권장)
                </button>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={`${styles.segBtn} ${authType === "basic" ? styles.segBtnActive : ""}`}
                  onClick={() => setAuthType("basic")}
                >
                  ID / 비밀번호
                </button>
              </div>
            </div>

            <div className={styles.field} style={{ display: "flex", alignItems: "flex-end" }}>
              <button
                type="button"
                className={styles.btnPrimary}
                style={{ width: "100%" }}
                disabled={connecting}
                onClick={() => testConnection()}
              >
                {connecting ? "연결 확인 중..." : "연결 테스트 & 프로젝트 불러오기"}
              </button>
            </div>
          </div>

          {authType === "pat" ? (
            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-pat">
                Personal Access Token (PAT) *
              </label>
              <input
                id="jira-pat"
                type="password"
                className={styles.input}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="사내 Jira 우상단 프로필 → 개인 액세스 토큰(Personal Access Tokens)에서 발급한 토큰 붙여넣기"
              />
            </div>
          ) : (
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="jira-user">
                  Jira 아이디 / 사번 *
                </label>
                <input
                  id="jira-user"
                  className={styles.input}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="사내 Jira 로그인 아이디"
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="jira-pass">
                  비밀번호 *
                </label>
                <input
                  id="jira-pass"
                  type="password"
                  className={styles.input}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>
          )}

          {projects.length > 0 && (
            <div className={styles.fieldRow} style={{ marginTop: 8 }}>
              <div className={styles.field} style={{ marginBottom: 0 }}>
                <label className={styles.label} htmlFor="jira-proj-sel">
                  대상 Jira 프로젝트 (자동 조회됨)
                </label>
                <select
                  id="jira-proj-sel"
                  className={styles.select}
                  value={projectKey}
                  onChange={(e) => handleProjectChange(e.target.value)}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.key}>
                      [{p.key}] {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.field} style={{ marginBottom: 0 }}>
                <label className={styles.label} htmlFor="jira-type-sel">
                  이슈 유형 (자동 조회됨 · 숫자 ID 입력 불필요)
                </label>
                <select
                  id="jira-type-sel"
                  className={styles.select}
                  value={issueTypeId}
                  onChange={(e) => setIssueTypeId(e.target.value)}
                >
                  {(standardTypes.length ? standardTypes : issueTypes).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (ID: {t.id})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </section>

        <div className={styles.grid}>
          {/* STEP 2: SEMES 6-item Spec Editor + Live Preview */}
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <div className={styles.cardTitle}>
                <span className={styles.stepBadge}>STEP 2</span>
                사내 6항목 템플릿 + 변경 전/후 표 편집
              </div>
              <div className={styles.segRow}>
                <button
                  type="button"
                  className={`${styles.segBtn} ${viewMode === "edit" ? styles.segBtnActive : ""}`}
                  onClick={() => setViewMode("edit")}
                >
                  항목별 입력
                </button>
                <button
                  type="button"
                  className={`${styles.segBtn} ${viewMode === "preview" ? styles.segBtnActive : ""}`}
                  onClick={() => setViewMode("preview")}
                >
                  Jira 렌더링 미리보기
                </button>
              </div>
            </div>

            <div className={styles.presetRow}>
              {DUMMY_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={styles.presetBtn}
                  onClick={() => {
                    setSummary(p.summary);
                    setTemplate(p.template);
                    addLog(`'${p.label}' 더미 데이터 적용`);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="issue-summary">
                이슈 제목 (Summary) *
              </label>
              <input
                id="issue-summary"
                className={styles.input}
                style={{ fontWeight: 700 }}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>

            {viewMode === "edit" ? (
              <>
                <div className={styles.sectionDivider}>&lt;요구사항 접수&gt;</div>
                <div className={styles.fieldRow}>
                  <div className={styles.field}>
                    <label className={styles.label}>1. 현상기록</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.symptom}
                      onChange={(e) => updateField("symptom", e.target.value)}
                    />
                  </div>
                  <div className={styles.field}>
                    <label className={styles.label}>2. 개선 요청사항</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.improvementReq}
                      onChange={(e) => updateField("improvementReq", e.target.value)}
                    />
                  </div>
                </div>

                <div className={styles.sectionDivider}>&lt;요구사항 개발&gt;</div>
                <div className={styles.fieldRow}>
                  <div className={styles.field}>
                    <label className={styles.label}>1. 변경 범위 입력</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.changeScope}
                      onChange={(e) => updateField("changeScope", e.target.value)}
                    />
                  </div>
                  <div className={styles.field}>
                    <label className={styles.label}>2. 제약 사항 정의</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.constraintsNote}
                      onChange={(e) => updateField("constraintsNote", e.target.value)}
                    />
                  </div>
                </div>

                <div className={styles.sectionDivider}>&lt;변경점 설계&gt;</div>
                <div className={styles.fieldRow}>
                  <div className={styles.field}>
                    <label className={styles.label}>1. 변경 전</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.beforeState}
                      onChange={(e) => updateField("beforeState", e.target.value)}
                    />
                  </div>
                  <div className={styles.field}>
                    <label className={styles.label}>2. 변경 후</label>
                    <textarea
                      className={styles.textarea}
                      rows={3}
                      value={template.afterState}
                      onChange={(e) => updateField("afterState", e.target.value)}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginTop: 8
                  }}
                >
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700 }}>
                    <input
                      type="checkbox"
                      checked={includeTable}
                      onChange={(e) => setIncludeTable(e.target.checked)}
                    />
                    변경 전/후 비교 표 포함 (Jira에서 실제 표로 렌더링됨)
                  </label>
                  {includeTable && (
                    <button type="button" className={styles.btnSecondary} onClick={addTableRow}>
                      + 표 행 추가
                    </button>
                  )}
                </div>

                {includeTable && (
                  <table className={styles.editTable}>
                    <thead>
                      <tr>
                        <th style={{ width: "24%" }}>항목</th>
                        <th style={{ width: "38%" }}>변경 전 (AS-IS)</th>
                        <th style={{ width: "38%" }}>변경 후 (TO-BE)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {template.changeTable.map((row, idx) => (
                        <tr key={idx}>
                          <td>
                            <input
                              value={row.item}
                              onChange={(e) => updateTableRow(idx, "item", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              value={row.before}
                              onChange={(e) => updateTableRow(idx, "before", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              value={row.after}
                              onChange={(e) => updateTableRow(idx, "after", e.target.value)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            ) : (
              <div
                className={styles.previewBox}
                dangerouslySetInnerHTML={{ __html: buildRichHtml(template, includeTable) }}
              />
            )}

            {/* Action Bar: Option A (Official REST API) + Option C (Rich HTML Clipboard Fallback) */}
            <div className={styles.actions}>
              <button type="button" className={styles.btnSecondary} onClick={copyRichFormatAndOpenJira}>
                서식(표 포함) 복사 + Jira 열기 (방안 C)
              </button>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {!createdIssue ? (
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={submitting || !connectedUser}
                    onClick={() => submitToJira("create")}
                  >
                    {submitting ? "Jira에 올리는 중..." : "Jira에 올리고 바로 열기 (방안 A) ↗"}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.btnGreen}
                      disabled={submitting}
                      onClick={() => submitToJira("update")}
                    >
                      {submitting ? "업데이트 중..." : `${createdIssue.key} 내용 덮어쓰기 업데이트`}
                    </button>
                    {subtaskTypes.length > 0 && (
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        disabled={submitting}
                        onClick={() => submitToJira("subtask")}
                      >
                        하위 산출물(Sub-task) 1건 생성
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => {
                        setCreatedIssue(null);
                        setCreatedSubtask(null);
                      }}
                    >
                      새 이슈로 다시
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Right: Live Results & Logs */}
          <aside>
            <section className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>실행 결과 &amp; 로그</h2>
                <button type="button" className={styles.btnSecondary} onClick={() => setLogs([])}>
                  지우기
                </button>
              </div>

              {error && <div className={styles.errorBox}>{error}</div>}
              {notice && <div className={styles.toastOk}>{notice}</div>}

              {createdIssue && (
                <div className={styles.createdBox}>
                  <div className={styles.createdTitle}>✓ 진짜 Jira 이슈 생성됨: {createdIssue.key}</div>
                  <div style={{ fontSize: 12.2, color: "#047857", marginTop: 3 }}>
                    왼쪽 내용을 수정하고 초록색 [덮어쓰기 업데이트]를 누르면 같은 이슈에 바로 반영됩니다.
                  </div>
                  <a
                    className={styles.createdLink}
                    href={createdIssue.browseUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {createdIssue.key} 진짜 Jira에서 열기 ↗
                  </a>
                </div>
              )}

              {createdSubtask && (
                <div className={styles.createdBox}>
                  <div className={styles.createdTitle}>✓ 하위 산출물 생성됨: {createdSubtask.key}</div>
                  <a
                    className={styles.createdLink}
                    href={createdSubtask.browseUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {createdSubtask.key} 진짜 Jira에서 열기 ↗
                  </a>
                </div>
              )}

              <ul className={styles.logList}>
                {logs.length === 0 ? (
                  <li className={styles.logEmpty}>
                    1) 위에서 사내 Jira 주소와 PAT를 넣고 [연결 테스트]를 누르세요.{"\n"}
                    2) 프로젝트·이슈유형이 자동 로드되면 [Jira에 올리고 바로 열기] 클릭!{"\n"}
                    3) PAT 없이 테스트하려면 [서식(표 포함) 복사 + Jira 열기]를 눌러 Ctrl+A → Ctrl+V 해보세요.
                  </li>
                ) : (
                  logs.map((line, i) => <li key={i}>{line}</li>)
                )}
              </ul>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
