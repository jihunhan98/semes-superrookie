"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import styles from "./JiraBridgeTest.module.css";

type Preset = {
  id: string;
  label: string;
  issueType: string;
  summary: string;
  labels: string;
  description: string;
};

const DUMMY_PRESETS: Preset[] = [
  {
    id: "dev-issue",
    label: "프리셋 1 · 개발 이슈 더미",
    issueType: "",
    summary: "[ReqOps 테스트] 우선순위(1~99)·맨해튼 거리 기반 AMR 태스크 할당 엔진",
    labels: "reqops-test, amr-assign",
    description: `h2. 1. 현상 (AS-IS)
신규 반송 요청이 집중될 때 단순 FIFO 배정으로 인해 긴급 태스크가 지연되고 원거리 AMR이 불필요하게 이동함.

h2. 2. 개선 요구 (TO-BE)
- 태스크 우선순위 값(1~99, 낮을수록 우선) 오름차순으로 정렬하고 동점 시 먼저 요청된 태스크를 우선 할당한다.
- Auto 상태이며 수행 중인 작업이 없는 가용 AMR 중 출발지까지 맨해튼 거리가 가장 짧은 AMR을 선택한다.

h2. 3. 완료 기준 (AC)
- 우선순위 1~99 범위 검증 및 예외 로그 기록
- 호기별 최소 SOC · 자재 ID · 입출고지 와일드카드 제한 조건 반영`
  },
  {
    id: "artifact-fr",
    label: "프리셋 2 · 기능 요구사항(FR) 산출물 더미",
    issueType: "",
    summary: "[FR][ReqOps 테스트] AMR 알람 발생·조치 후 기존 태스크 자동 재할당 명세",
    labels: "reqops-test, reqops-fr",
    description: `h2. 요구사항 개요
AMR이 반송 태스크 진행 중 알람이 발생하고 조치(Clear) 완료되면, 진행 중이던 기존 태스크를 해당 AMR에 자동 재할당한다.

h2. 동작 시나리오
||유형||선행 조건||수행 시나리오||후행 조건||
|기본 동작|AMR 작업 중 알람 발생 후 조치 완료|보류 스냅샷에서 기존 태스크를 조회해 해당 AMR에 최우선 재할당|AMR이 기존 Step을 재개하고 VCS_STEPCHANGE_RPT 보고|
|예외 동작|알람 조치 전 기존 태스크가 취소(ABORTED)|재할당을 수행하지 않고 AMR을 유휴 상태로 전환|중복/오할당 0건 보장|`
  },
  {
    id: "artifact-dd",
    label: "프리셋 3 · 상세 설계(DD) 산출물 더미",
    issueType: "",
    summary: "[DD][ReqOps 테스트] newAMOS ↔ VCS 반송 제어 시퀀스 상세 설계",
    labels: "reqops-test, reqops-dd",
    description: `h2. 상세 설계 개요
newAMOS가 AMOS_ORDER_REQ로 Job을 지시하고 VCS가 VCS_ORDER_REQ로 응답한 뒤, AMR Step 변경마다 VCS_STEPCHANGE_RPT → AMOS_STEPCHANGE_REP 흐름을 처리한다.

h2. 메시지 흐름 (TO-BE)
{code}
newAMOS -> VCS: AMOS_ORDER_REQ (priority 1~99)
VCS -> newAMOS: VCS_ORDER_REQ (수신 응답)
VCS -> AMR: ASSIGNED / MOVE_TO_LOAD / LOAD / MOVE_TO_UNLOAD / UNLOAD
VCS -> newAMOS: VCS_STEPCHANGE_RPT (실제 Step명 표시)
newAMOS -> VCS: AMOS_STEPCHANGE_REP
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
  const [labels, setLabels] = useState(DUMMY_PRESETS[0].labels);
  const [description, setDescription] = useState(DUMMY_PRESETS[0].description);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [createdIssue, setCreatedIssue] = useState<{ issueKey: string; issueUrl: string } | null>(null);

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
        appendLog("완료! 진짜 Jira 만들기 창에 값이 채워졌습니다. Jira에서 확인 후 [만들기]를 눌러보세요.");
      } else if (msg.type === "ISSUE_CREATED" && msg.issueKey) {
        setCreatedIssue({ issueKey: msg.issueKey, issueUrl: msg.issueUrl || "" });
        appendLog(`진짜 Jira 이슈 생성 확인됨: ${msg.issueKey}`);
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
    setLabels(preset.labels);
    setDescription(preset.description);
    if (preset.issueType) setIssueType(preset.issueType);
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
        "ReqOps Jira Bridge 확장프로그램이 감지되지 않았습니다. 오른쪽 안내대로 chrome://extensions (또는 edge://extensions)에서 jira-bridge-extension 폴더를 로드한 뒤 새로고침해 주세요."
      );
      return;
    }

    appendLog("확장프로그램에 진짜 Jira 만들기 창 오픈 + 값 채우기 요청을 보냅니다...");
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
          labels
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
          <span className={styles.title}>진짜 Jira 만들기 창 연동 테스트 (더미 PoC)</span>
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
          className={`${styles.statusCard} ${bridgeVersion ? styles.statusOk : styles.statusWarn}`}
        >
          <div>
            <div className={styles.statusTitle}>
              {bridgeVersion
                ? `✓ ReqOps Jira Bridge 확장프로그램 연결됨 (v${bridgeVersion})`
                : "⚠ 확장프로그램이 아직 로드되지 않았습니다 (10초 설치 필요)"}
            </div>
            <div className={styles.statusSub}>
              {bridgeVersion
                ? "Jira PAT 인증 토큰 없이도 로그인된 사내 Jira 탭의 진짜 [만들기] 창에 값을 채워둘 수 있습니다."
                : "브라우저 개발자 모드에서 저장소의 jira-bridge-extension 폴더를 1번만 로드한 뒤 이 페이지를 새로고침하세요."}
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
              <div className={styles.hint}>
                이미 같은 브라우저에 사내 Jira가 로그인되어 열려 있으면 그 탭을 그대로 재사용합니다.
              </div>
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
              <label className={styles.label} htmlFor="jira-labels">
                라벨 (Labels · 쉼표 구분, 선택)
              </label>
              <input
                id="jira-labels"
                className={styles.input}
                value={labels}
                onChange={(e) => setLabels(e.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="jira-desc">
                이슈 본문 (Description)
              </label>
              <textarea
                id="jira-desc"
                className={styles.textarea}
                rows={9}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className={styles.actions}>
              <span className={styles.hint} style={{ marginTop: 0 }}>
                자동 저장하지 않습니다 — Jira 창에 채워만 두고 사용자가 직접 [만들기] 클릭
              </span>
              <button type="button" className={styles.btnPrimary} onClick={handleOpenRealJira}>
                진짜 Jira 만들기 창 열고 값 채우기 ↗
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
                    왼쪽에서 사내 Jira 주소를 입력하고 [진짜 Jira 만들기 창 열고 값 채우기]를 누르면 진행 상황이 여기에 표시됩니다.
                  </li>
                ) : (
                  logs.map((line, i) => <li key={i}>{line}</li>)
                )}
              </ul>
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>확장프로그램 10초 설치 방법</h2>
              <ol className={styles.steps}>
                <li>
                  브라우저 주소창에 <code>chrome://extensions</code> (Edge는 <code>edge://extensions</code>) 열기
                </li>
                <li>
                  우측 상단 <strong>개발자 모드</strong> 토글 켜기
                </li>
                <li>
                  <strong>압축 해제된 확장 프로그램 로드</strong> 클릭 → 이 프로젝트의{" "}
                  <code>jira-bridge-extension</code> 폴더 선택
                </li>
                <li>이 테스트 페이지를 새로고침하면 상단이 초록색 <strong>연결됨</strong>으로 바뀝니다.</li>
                <li>사내 Jira에 로그인된 상태에서 왼쪽 파란 버튼 클릭!</li>
              </ol>
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}
