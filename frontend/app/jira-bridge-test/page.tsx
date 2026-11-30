"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "./JiraBridgeTest.module.css";

const EXPECTED_BRIDGE_VERSION = "0.5.0";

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

type Preset = {
  id: string;
  label: string;
  summary: string;
  template: SemesTemplate;
};

const DUMMY_PRESETS: Preset[] = [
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

const URL_STORAGE_KEY = "reqops:jira-bridge-test:url";

export default function JiraBridgeTestPage() {
  const [bridgeVersion, setBridgeVersion] = useState<string | null>(null);
  const [jiraBaseUrl, setJiraBaseUrl] = useState("https://jira.semes.com");
  const [projectKey, setProjectKey] = useState("");
  const [issueType, setIssueType] = useState("");
  const [summary, setSummary] = useState(DUMMY_PRESETS[0].summary);
  const [template, setTemplate] = useState<SemesTemplate>(DUMMY_PRESETS[0].template);
  const [includeTable, setIncludeTable] = useState(true);
  const [popupMode, setPopupMode] = useState(true);
  const [visualFormat, setVisualFormat] = useState(true);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [createdIssue, setCreatedIssue] = useState<{ issueKey: string; issueUrl: string } | null>(null);

  const isOutdated = bridgeVersion !== null && bridgeVersion !== EXPECTED_BRIDGE_VERSION;

  function appendLog(text: string) {
    const time = new Date().toLocaleTimeString("ko-KR", { hour12: false });
    setLogs((prev) => [...prev, `[${time}] ${text}`]);
  }

  function pingBridge() {
    if (document.documentElement.dataset.reqopsJiraBridge) {
      setBridgeVersion(document.documentElement.dataset.reqopsJiraBridge);
    }
    window.postMessage({ source: "REQOPS_APP", type: "PING" }, "*");
  }

  useEffect(() => {
    try {
      const savedUrl = window.localStorage.getItem(URL_STORAGE_KEY);
      if (savedUrl) setJiraBaseUrl(savedUrl);
    } catch {
      // ignore storage errors
    }

    function onMessage(event: MessageEvent) {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || msg.source !== "REQOPS_JIRA_BRIDGE") return;

      if (msg.type === "READY") {
        setBridgeVersion(msg.version || "0.1.0");
      } else if (msg.type === "LOG" && msg.text) {
        appendLog(msg.text);
      } else if (msg.type === "DONE") {
        const modeInfo = msg.descriptionMode ? ` (${msg.descriptionMode})` : "";
        appendLog(`완료! 사내 설명 템플릿 채우기 성공${modeInfo}. 확인 후 [만들기]를 누르세요.`);
      } else if (msg.type === "ISSUE_CREATED" && msg.issueKey) {
        setCreatedIssue({ issueKey: msg.issueKey, issueUrl: msg.issueUrl || "" });
        appendLog(`✓ 진짜 Jira 이슈 생성 완료 & 자동 회수: ${msg.issueKey}`);
      } else if (msg.type === "ERROR" && msg.message) {
        setError(msg.message);
        appendLog(`오류: ${msg.message}`);
      }
    }

    window.addEventListener("message", onMessage);
    pingBridge();
    const retry = window.setTimeout(pingBridge, 500);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(retry);
    };
  }, []);

  function applyPreset(preset: Preset) {
    setSummary(preset.summary);
    setTemplate(preset.template);
    appendLog(`'${preset.label}' 사내 템플릿 데이터로 채웠습니다.`);
  }

  function updateField<K extends keyof SemesTemplate>(key: K, value: SemesTemplate[K]) {
    setTemplate((prev) => ({ ...prev, [key]: value }));
  }

  function handleOpenRealJira() {
    setError(null);
    setCreatedIssue(null);
    const trimmedUrl = jiraBaseUrl.trim();
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      setError("사내 Jira 주소를 http:// 또는 https:// 로 시작하게 입력해 주세요.");
      return;
    }
    try {
      window.localStorage.setItem(URL_STORAGE_KEY, trimmedUrl);
    } catch {
      // ignore
    }

    if (!bridgeVersion) {
      setError(
        "ReqOps Jira Bridge 확장프로그램이 감지되지 않았습니다. chrome://extensions (또는 edge://extensions)에서 jira-bridge-extension 폴더를 로드한 뒤 새로고침해 주세요."
      );
      return;
    }

    appendLog("사내 Jira 설명 템플릿(<요구사항 접수/개발/변경점 설계> + 표) 채우기를 시작합니다...");
    window.postMessage(
      {
        source: "REQOPS_APP",
        type: "OPEN_AND_PREFILL",
        payload: {
          jiraBaseUrl: trimmedUrl,
          projectKey: projectKey.trim(),
          issueType: issueType.trim(),
          summary,
          semesTemplate: {
            ...template,
            changeTable: includeTable ? template.changeTable : []
          },
          popupMode,
          visualFormat
        }
      },
      "*"
    );
  }

  return (
    <div className={styles.page}>
      <header className={styles.topbar}>
        <div className={styles.brandRow}>
          <span className={styles.mark}>RE</span>
          <span className={styles.title}>진짜 Jira 만들기 창 · 사내 설명 템플릿 채우기 테스트 (v{EXPECTED_BRIDGE_VERSION})</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className={styles.backLink} href="/login">
            ← 로그인 시작 화면
          </Link>
          <Link className={styles.backLink} href="/dashboard">
            대시보드
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        <section
          className={`${styles.statusCard} ${
            bridgeVersion && !isOutdated ? styles.statusOk : styles.statusWarn
          }`}
        >
          <div>
            <div className={styles.statusTitle}>
              {!bridgeVersion && "⚠ 확장프로그램이 아직 로드되지 않았습니다"}
              {isOutdated &&
                `⚠ 확장프로그램 구버전(v${bridgeVersion}) 감지 — v${EXPECTED_BRIDGE_VERSION}로 새로고침해 주세요!`}
              {bridgeVersion &&
                !isOutdated &&
                `✓ ReqOps Jira Bridge 최신 연결됨 (v${bridgeVersion})`}
            </div>
            <div className={styles.statusSub}>
              {!bridgeVersion &&
                "chrome://extensions (Edge는 edge://extensions)에서 jira-bridge-extension 폴더를 로드한 뒤 새로고침하세요."}
              {isOutdated &&
                "chrome://extensions에서 ReqOps Jira Bridge 카드의 새로고침(↻) 아이콘을 누른 뒤 이 페이지를 새로고침하세요."}
              {bridgeVersion &&
                !isOutdated &&
                "사내 Jira의 <요구사항 접수> · <요구사항 개발> · <변경점 설계> 템플릿과 변경 전/후 비교 표를 정확히 채워 넣습니다."}
            </div>
          </div>
          <button type="button" className={styles.btnSecondary} onClick={pingBridge}>
            연결 다시 확인
          </button>
        </section>

        <div className={styles.grid}>
          {/* Left: Exact SEMES 3-section, 6-item Template Form */}
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h1 className={styles.cardTitle}>사내 Jira 설명 템플릿 항목 입력 (더미)</h1>
            </div>

            <div className={styles.presetRow}>
              {DUMMY_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={styles.presetBtn}
                  onClick={() => applyPreset(preset)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-url">
                사내 Jira 주소 (URL) *
              </label>
              <input
                id="jira-url"
                className={styles.input}
                value={jiraBaseUrl}
                onChange={(e) => setJiraBaseUrl(e.target.value)}
                placeholder="예: https://jira.semes.com"
              />
            </div>

            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="jira-project">
                  프로젝트 키/이름 (선택)
                </label>
                <input
                  id="jira-project"
                  className={styles.input}
                  value={projectKey}
                  onChange={(e) => setProjectKey(e.target.value)}
                  placeholder="비워두면 Jira 기본 프로젝트 유지"
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="jira-type">
                  이슈 유형 (선택)
                </label>
                <input
                  id="jira-type"
                  className={styles.input}
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value)}
                  placeholder="비워두면 기본 유형 유지"
                />
              </div>
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-summary">
                이슈 제목 (Summary)
              </label>
              <input
                id="jira-summary"
                className={styles.input}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>

            {/* Section 1: <요구사항 접수> */}
            <div style={{ fontWeight: 800, fontSize: 13, color: "#0052cc", margin: "14px 0 6px" }}>
              &lt;요구사항 접수&gt;
            </div>
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-symptom">
                  1. 현상기록
                </label>
                <textarea
                  id="f-symptom"
                  className={styles.textarea}
                  rows={3}
                  value={template.symptom}
                  onChange={(e) => updateField("symptom", e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-improve">
                  2. 개선 요청사항
                </label>
                <textarea
                  id="f-improve"
                  className={styles.textarea}
                  rows={3}
                  value={template.improvementReq}
                  onChange={(e) => updateField("improvementReq", e.target.value)}
                />
              </div>
            </div>

            {/* Section 2: <요구사항 개발> */}
            <div style={{ fontWeight: 800, fontSize: 13, color: "#0052cc", margin: "6px 0 6px" }}>
              &lt;요구사항 개발&gt;
            </div>
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-scope">
                  1. 변경 범위 입력
                </label>
                <textarea
                  id="f-scope"
                  className={styles.textarea}
                  rows={3}
                  value={template.changeScope}
                  onChange={(e) => updateField("changeScope", e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-const">
                  2. 제약 사항 정의
                </label>
                <textarea
                  id="f-const"
                  className={styles.textarea}
                  rows={3}
                  value={template.constraintsNote}
                  onChange={(e) => updateField("constraintsNote", e.target.value)}
                />
              </div>
            </div>

            {/* Section 3: <변경점 설계> */}
            <div style={{ fontWeight: 800, fontSize: 13, color: "#0052cc", margin: "6px 0 6px" }}>
              &lt;변경점 설계&gt;
            </div>
            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-before">
                  1. 변경 전
                </label>
                <textarea
                  id="f-before"
                  className={styles.textarea}
                  rows={3}
                  value={template.beforeState}
                  onChange={(e) => updateField("beforeState", e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="f-after">
                  2. 변경 후
                </label>
                <textarea
                  id="f-after"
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
                flexDirection: "column",
                gap: 7,
                padding: "11px 13px",
                borderRadius: 10,
                background: "#f8fafc",
                border: "1px solid #e2e8f0",
                fontSize: 12.8
              }}
            >
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={includeTable}
                  onChange={(e) => setIncludeTable(e.target.checked)}
                />
                &lt;변경점 설계&gt; 하단에 변경 전/후 비교 표 함께 채우기 ({template.changeTable.length}행)
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={popupMode}
                  onChange={(e) => setPopupMode(e.target.checked)}
                />
                이슈 만들기 전용 풀폭 팝업 창으로 열기 (만들기 후 자동 닫힘)
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={visualFormat}
                  onChange={(e) => setVisualFormat(e.target.checked)}
                />
                비주얼 서식 적용 (굵은 소제목 · 글머리 · 실제 표 렌더링)
              </label>
            </div>

            <div className={styles.actions}>
              <span className={styles.hint} style={{ marginTop: 0 }}>
                자동 저장 X — 사내 템플릿 채운 뒤 사용자가 직접 [만들기] 클릭
              </span>
              <button type="button" className={styles.btnPrimary} onClick={handleOpenRealJira}>
                Jira 만들기 창 열고 사내 템플릿 채우기 ↗
              </button>
            </div>
          </section>

          {/* Right: Live Log & Reload Guide */}
          <aside style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <section className={styles.card}>
              <div className={styles.cardHead}>
                <h2 className={styles.cardTitle}>실행 로그 &amp; 생성 결과</h2>
                <button type="button" className={styles.btnSecondary} onClick={() => setLogs([])}>
                  로그 지우기
                </button>
              </div>

              {error && <div className={styles.errorBox}>{error}</div>}

              {createdIssue && (
                <div className={styles.createdBox}>
                  <div className={styles.createdTitle}>
                    ✓ 진짜 Jira에 이슈가 생성되었습니다: {createdIssue.issueKey}
                  </div>
                  {createdIssue.issueUrl && (
                    <a
                      className={styles.createdLink}
                      href={createdIssue.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {createdIssue.issueKey} 바로 열기 ↗
                    </a>
                  )}
                </div>
              )}

              <ul className={styles.logList}>
                {logs.length === 0 ? (
                  <li className={styles.logEmpty}>
                    왼쪽 파란 버튼을 누르면 에디터 감지 결과(iframe/textarea/비주얼 탭)와 채우기 결과가 여기에 표시됩니다.
                  </li>
                ) : (
                  logs.map((line, i) => <li key={i}>{line}</li>)
                )}
              </ul>
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>v{EXPECTED_BRIDGE_VERSION} 갱신 방법</h2>
              <ol className={styles.steps}>
                <li>
                  <code>chrome://extensions</code> (Edge는 <code>edge://extensions</code>) 열기
                </li>
                <li>
                  <strong>ReqOps Jira Bridge</strong> 카드의 <strong>새로고침(↻)</strong> 클릭 → 버전{" "}
                  <code>{EXPECTED_BRIDGE_VERSION}</code> 확인
                </li>
                <li>이 페이지 새로고침 후 왼쪽 파란 버튼 클릭!</li>
              </ol>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
