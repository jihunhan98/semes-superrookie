"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "./JiraBridgeTest.module.css";

const EXPECTED_BRIDGE_VERSION = "0.4.0";

type Preset = {
  id: string;
  label: string;
  summary: string;
  description: string;
};

const DUMMY_PRESETS: Preset[] = [
  {
    id: "dev-issue",
    label: "프리셋 1 · 개발 이슈 (표준 규격)",
    summary: "[VCS] 우선순위(1~99)·선요청·맨해튼 거리 기반 AMR 태스크 할당 엔진",
    description: `{panel:title=핵심 변경 요약|borderStyle=solid|borderColor=#bfd9ff|titleBGColor=#e9f2ff|bgColor=#f4f8ff}
대기 중인 반송 태스크를 *우선순위(1~99, 낮을수록 우선)* 및 *선요청 순*으로 정렬하고, Auto·미작업 상태의 가용 AMR 중 출발지까지 *맨해튼 거리*가 가장 가까운 호기에 자동 할당합니다.
{panel}

||항목||내용||
|연관 요구사항|REQ-01 (세부 항목 #1 ~ #5, #7 ~ #11)|
|대상 모듈|VCS Core · TaskDispatcher · EligibilityFilter|
|변경 유형|기능 고도화 (반송 할당 정책)|

h3. 1. 현상 및 문제점 (AS-IS)
* 신규 반송 태스크가 집중될 때 단순 FIFO 배정으로 긴급 태스크가 지연됨
* 원거리 AMR이 불필요하게 할당되어 전체 반송 사이클 타임이 증가함
* 최소 SOC·자재 ID·입출고지 제한 조건 변경 시 VCS 재기동이 필요함

----

h3. 2. 개선 요구사항 (TO-BE)
# 태스크 우선순위 값 {{1 ~ 99}} 기준 *오름차순* 정렬 (값이 낮을수록 우선 할당)
# 우선순위가 동일할 경우 *먼저 요청된 태스크(createdAt 오름차순)* 우선 할당
# 가용 AMR(Auto 상태 · 현재 수행 중인 작업 없음) 중 출발지까지 *맨해튼 거리(|Δx|+|Δy|)* 최단 호기 선택
# 호기별 최소 SOC · 제한 자재 ID · 입출고지 와일드카드({{*}}, {{?}}) 정책을 무중단으로 상시 반영

----

h3. 3. 변경 대상 및 범위
||대상 컴포넌트||주요 변경 내용||비고||
|{{PriorityTaskQueue}}|우선순위(1~99) + 요청 시각 복합 정렬 적용|범위 외 값 검증 포함|
|{{EligibilityFilter}}|최소 SOC · 자재 ID · 입출고지 와일드카드 필터링|무중단 캐시 리로드|
|{{ManhattanDistanceCalc}}|AMR 현재 좌표 ↔ 출발지 맨해튼 거리 산출|동점 시 호기 번호 오름차순|

----

h3. 4. 완료 기준 (Acceptance Criteria)
||검증 항목||통과 기준||예외 처리||
|우선순위 정렬|1~99 낮은 값 우선, 동점 시 선요청 우선 배정|범위 초과 시 {{VALIDATION_ERROR}} 반환|
|가용 AMR 필터|최소 SOC 미만·제한 자재·금지 입출고지 호기 제외|가용 AMR 0대 시 {{PENDING}} 큐 유지 후 재평가|
|응답 성능|대기 500건 · AMR 100대 기준 P99 할당 지연 ≤ 100ms|중복 할당 0건 (원자적 락 보장)|`
  },
  {
    id: "artifact-fr",
    label: "프리셋 2 · 기능 요구사항(FR) 산출물",
    summary: "[FR] AMR 태스크 진행 중 알람 발생·조치 후 기존 태스크 자동 재할당 명세",
    description: `{panel:title=기능 요구사항 개요|borderStyle=solid|borderColor=#bfd9ff|titleBGColor=#e9f2ff|bgColor=#f4f8ff}
AMR이 반송 태스크를 수행하는 도중 알람이 발생하고 조치(Clear)가 완료되면, 보류된 *기존 진행 태스크*를 해당 AMR에 최우선으로 자동 재할당합니다.
{panel}

h3. 1. 제약 조건
* 알람 조치 후 해당 AMR이 *Auto 상태*이며 *호기별 최소 SOC* 기준을 충족할 때만 재할당 수행
* 알람 조치 이전에 기존 태스크가 이미 취소({{ABORTED}})된 경우 재할당 금지 및 유휴 전환
* 원복 재할당 시점과 결과 코드를 VCS 이벤트 로그에 영구 기록

----

h3. 2. 동작 시나리오
||구분||선행 조건||수행 시나리오||후행 조건||
|기본 동작|AMR 작업 중 알람 발생 후 운영자가 조치 완료|보류 스냅샷에서 기존 태스크를 조회해 해당 AMR에 최우선 재할당하고 {{VCS_STEPCHANGE_RPT}} 전송|AMR이 기존 반송 Step을 정상 재개함|
|변형 동작|알람 조치 시점에 대기 큐에 다른 긴급 태스크 존재|신규 태스크보다 진행 중이던 *기존 태스크*를 해당 AMR에 우선 배정함|기존 자재 적재·반송 정합성 유지|
|예외 동작|알람 해제 후 최소 SOC 미달 또는 기존 태스크 {{ABORTED}}|재할당을 수행하지 않고 예외 사유 코드 기록 후 충전/유휴 전환|중복·오할당 0건 보장|`
  },
  {
    id: "artifact-dd",
    label: "프리셋 3 · 상세 설계(DD) 산출물",
    summary: "[DD] newAMOS ↔ VCS 반송 지시 및 Step 보고 시퀀스 상세 설계",
    description: `{panel:title=상세 설계 요약|borderStyle=solid|borderColor=#bfd9ff|titleBGColor=#e9f2ff|bgColor=#f4f8ff}
{{newAMOS}}와 {{VCS}} 간 Job 지시({{AMOS_ORDER_REQ}} → {{VCS_ORDER_REQ}}) 및 5단계 AMR Step({{ASSIGNED}}, {{MOVE_TO_LOAD}}, {{LOAD}}, {{MOVE_TO_UNLOAD}}, {{UNLOAD}}) 보고 흐름을 정의합니다.
{panel}

h3. 1. 주요 컴포넌트 역할
||컴포넌트||책임||연동 인터페이스||
|{{OrderReceiver}}|Job 수신 및 유효성 검증 후 즉시 수신 응답|{{AMOS_ORDER_REQ}} / {{VCS_ORDER_REQ}}|
|{{StepReportDispatcher}}|AMR Step 전이 시 실제 Step명 포함 보고|{{VCS_STEPCHANGE_RPT}} / {{AMOS_STEPCHANGE_REP}}|
|{{DockingCoordinator}}|Stocker 도킹 요청 vs Prober 도킹 완료 분기|{{AMOS_DOCKING_REQ}} / {{VCS_INFORM_RPT}}|

----

h3. 2. TO-BE 메시지 시퀀스
{code:title=newAMOS ↔ VCS 표준 반송 흐름}
newAMOS -> VCS     : AMOS_ORDER_REQ (priority: 1~99, source, dest)
VCS     -> newAMOS : VCS_ORDER_REQ (ACK)
[AMR 동작]          : 주행 개시 · 도킹 · 작업 수행 (메시지 미표시)
VCS     -> newAMOS : VCS_STEPCHANGE_RPT (Step: ASSIGNED -> MOVE_TO_LOAD -> LOAD)
newAMOS -> VCS     : AMOS_STEPCHANGE_REP
VCS     -> newAMOS : VCS_LOADCOMPLETE_RPT
newAMOS -> VCS     : VCS_LOADCOMPLETE_REP
{code}`
  }
];

const URL_STORAGE_KEY = "reqops:jira-bridge-test:url";

export default function JiraBridgeTestPage() {
  const [bridgeVersion, setBridgeVersion] = useState<string | null>(null);
  const [jiraBaseUrl, setJiraBaseUrl] = useState("https://jira.semes.com");
  const [projectKey, setProjectKey] = useState("");
  const [issueType, setIssueType] = useState("");
  const [summary, setSummary] = useState(DUMMY_PRESETS[0].summary);
  const [labels, setLabels] = useState("");
  const [description, setDescription] = useState(DUMMY_PRESETS[0].description);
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
        appendLog(`완료! 진짜 Jira 만들기 창에 서식 입력 완료${modeInfo}. 확인 후 [만들기]를 누르세요.`);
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
    setDescription(preset.description);
    appendLog(`'${preset.label}' 더미 데이터로 채웠습니다.`);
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

    appendLog(
      popupMode
        ? "전용 미니 팝업 창으로 진짜 Jira 만들기 창을 열고 서식에 맞게 채웁니다..."
        : "일반 Jira 탭에서 만들기 창을 열고 서식에 맞게 채웁니다..."
    );
    window.postMessage(
      {
        source: "REQOPS_APP",
        type: "OPEN_AND_PREFILL",
        payload: {
          jiraBaseUrl: trimmedUrl,
          projectKey: projectKey.trim(),
          issueType: issueType.trim(),
          summary,
          description,
          labels: labels.trim(),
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
          <span className={styles.title}>진짜 Jira 만들기 창 연동 테스트 (v{EXPECTED_BRIDGE_VERSION})</span>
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
        {/* Bridge Extension Connection Banner */}
        <section
          className={`${styles.statusCard} ${
            bridgeVersion && !isOutdated ? styles.statusOk : styles.statusWarn
          }`}
        >
          <div>
            <div className={styles.statusTitle}>
              {!bridgeVersion && "⚠ 확장프로그램이 아직 로드되지 않았습니다 (10초 설치 필요)"}
              {isOutdated &&
                `⚠ 확장프로그램 구버전(v${bridgeVersion}) 감지 — v${EXPECTED_BRIDGE_VERSION}로 새로고침해 주세요!`}
              {bridgeVersion &&
                !isOutdated &&
                `✓ ReqOps Jira Bridge 확장프로그램 최신 연결됨 (v${bridgeVersion})`}
            </div>
            <div className={styles.statusSub}>
              {!bridgeVersion &&
                "브라우저 개발자 모드에서 저장소의 jira-bridge-extension 폴더를 로드한 뒤 이 페이지를 새로고침하세요."}
              {isOutdated &&
                "chrome://extensions (또는 edge://extensions)에서 ReqOps Jira Bridge 카드의 새로고침(↻) 아이콘을 클릭한 뒤 이 페이지를 새로고침하면 전용 팝업 + 서식 렌더링이 적용됩니다."}
              {bridgeVersion &&
                !isOutdated &&
                "전용 미니 팝업 창(배경 숨김 · 만들기 후 자동 닫힘) + 제목/표/글머리 서식 자동 렌더링이 준비되었습니다."}
            </div>
          </div>
          <button type="button" className={styles.btnSecondary} onClick={pingBridge}>
            연결 다시 확인
          </button>
        </section>

        <div className={styles.grid}>
          {/* Left: Dummy Prefill Form */}
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <h1 className={styles.cardTitle}>진짜 Jira 만들기 창에 채워 넣을 더미 데이터</h1>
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
                placeholder="예: https://jira.semes.com 또는 http://사내지라주소/jira"
              />
            </div>

            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="jira-project">
                  프로젝트 키 또는 이름 (선택)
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
                  placeholder="예: Story, Task, 작업 (비워두면 기본값)"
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

            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-desc">
                이슈 본문 (Description · 아래 서식 옵션 ON 시 제목·표·글머리로 자동 변환)
              </label>
              <textarea
                id="jira-desc"
                className={styles.textarea}
                rows={9}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-labels">
                라벨 / 태그 (선택 · 비워두어도 됨)
              </label>
              <input
                id="jira-labels"
                className={styles.input}
                value={labels}
                onChange={(e) => setLabels(e.target.value)}
                placeholder="예: reqops, amr-assign (필요 없으면 빈칸 유지)"
              />
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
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
                  checked={popupMode}
                  onChange={(e) => setPopupMode(e.target.checked)}
                />
                이슈 만들기 전용 미니 팝업 창으로 열기 (배경 Jira 숨김 · 만들기 완료 시 자동 닫힘)
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={visualFormat}
                  onChange={(e) => setVisualFormat(e.target.checked)}
                />
                본문 서식 자동 렌더링 (h2./표 문자를 실제 굵은 제목·표·글머리로 변환)
              </label>
            </div>

            <div className={styles.actions}>
              <span className={styles.hint} style={{ marginTop: 0 }}>
                자동 저장 X — 팝업에서 확인·수정 후 진짜 [만들기] 클릭
              </span>
              <button type="button" className={styles.btnPrimary} onClick={handleOpenRealJira}>
                Jira 이슈 만들기 팝업 창 열기 ↗
              </button>
            </div>
          </section>

          {/* Right: Live Result & Install Guide */}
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
                    왼쪽에서 [Jira 이슈 만들기 팝업 창 열기]를 누르면 진행 상황과 감지된 사내 커스텀 필드 목록이 여기에 표시됩니다.
                  </li>
                ) : (
                  logs.map((line, i) => <li key={i}>{line}</li>)
                )}
              </ul>
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>v{EXPECTED_BRIDGE_VERSION} 갱신 방법 (이미 설치하신 경우)</h2>
              <ol className={styles.steps}>
                <li>
                  브라우저에서 <code>chrome://extensions</code> (Edge는 <code>edge://extensions</code>) 열기
                </li>
                <li>
                  <strong>ReqOps Jira Bridge</strong> 카드 우측 하단의 <strong>새로고침(↻)</strong> 버튼 클릭 → 버전이{" "}
                  <code>{EXPECTED_BRIDGE_VERSION}</code>으로 바뀐 것 확인
                </li>
                <li>이 테스트 페이지를 새로고침한 뒤 파란 버튼 클릭!</li>
              </ol>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
