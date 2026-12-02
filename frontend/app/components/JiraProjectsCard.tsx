"use client";

import { useEffect, useState } from "react";
import { listJiraTargets, saveJiraTarget, type JiraTarget } from "../lib/api";
import {
  clearProjectJiraConfig,
  loadProjectJiraConfig,
  pickDefaultIssueType,
  saveProjectJiraConfig,
  type JiraIssueTypeOption,
  type JiraProjectOption,
  type ProjectJiraConfig,
} from "../lib/jiraConfig";
import styles from "./JiraProjectsCard.module.css";

export default function JiraProjectsCard({
  projectId,
  userId,
  isOwner,
}: {
  projectId: number;
  userId: number;
  isOwner: boolean;
}) {
  const [savedConfig, setSavedConfig] = useState<ProjectJiraConfig | null>(null);
  const [backendTargets, setBackendTargets] = useState<JiraTarget[]>([]);

  const [editing, setEditing] = useState(false);
  const [baseUrl, setBaseUrl] = useState("https://jira.semes.com");
  const [authType, setAuthType] = useState<"pat" | "basic">("pat");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connectedUser, setConnectedUser] = useState<string | null>(null);
  const [projects, setProjects] = useState<JiraProjectOption[]>([]);
  const [selectedProjectKey, setSelectedProjectKey] = useState("");
  const [issueTypes, setIssueTypes] = useState<JiraIssueTypeOption[]>([]);
  const [defaultIssueTypeId, setDefaultIssueTypeId] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const local = loadProjectJiraConfig(projectId);
    if (local) {
      setSavedConfig(local);
      setBaseUrl(local.baseUrl);
      setAuthType(local.authType);
      setToken(local.token);
      setUsername(local.username);
      setPassword(local.password);
      setSelectedProjectKey(local.projectKey);
      setIssueTypes(local.issueTypes);
      setDefaultIssueTypeId(local.defaultIssueTypeId);
      setConnectedUser(local.connectedUser);
    } else {
      setEditing(true);
    }

    listJiraTargets(projectId, userId)
      .then((items) => {
        setBackendTargets(items);
        if (!local && items[0]?.baseUrl) {
          setBaseUrl(items[0].baseUrl);
          setSelectedProjectKey(items[0].jiraProjectKey);
        }
      })
      .catch(() => {});
  }, [projectId, userId]);

  async function runConnectionTest(overrideProjectKey?: string) {
    setError(null);
    setNotice(null);
    setTesting(true);
    try {
      const res = await fetch("/api/jira-test/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: baseUrl.trim(),
          authType,
          token,
          username,
          password,
          projectKey: overrideProjectKey ?? selectedProjectKey,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Jira 연결 실패 (HTTP ${res.status})`);
      }

      const loadedProjects: JiraProjectOption[] = data.projects || [];
      const pickedKey = data.selectedProjectKey || loadedProjects[0]?.key || "";
      const loadedTypes: JiraIssueTypeOption[] = data.issueTypes || [];
      const firstStandard = loadedTypes.find((t) => !t.subtask) || loadedTypes[0];

      setConnectedUser(data.user?.displayName || "Jira 사용자");
      setProjects(loadedProjects);
      setSelectedProjectKey(pickedKey);
      setIssueTypes(loadedTypes);
      setDefaultIssueTypeId(firstStandard?.id || "");
      setNotice(
        `연결 성공 (${data.user?.displayName}) — 아래에서 이 프로젝트와 연결할 사내 Jira 프로젝트를 선택한 뒤 [연결 저장]을 누르세요.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveConnection() {
    if (!selectedProjectKey) {
      setError("먼저 [연결 테스트]를 눌러 사내 Jira 프로젝트를 선택해 주세요.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);

    const pickedProject = projects.find((p) => p.key === selectedProjectKey);
    const config: ProjectJiraConfig = {
      baseUrl: baseUrl.trim().replace(/\/+$/, ""),
      authType,
      token,
      username,
      password,
      projectKey: selectedProjectKey,
      projectName: pickedProject?.name || selectedProjectKey,
      defaultIssueTypeId: defaultIssueTypeId || issueTypes[0]?.id || "",
      issueTypes,
      connectedUser: connectedUser || "Jira 사용자",
      updatedAt: new Date().toISOString(),
    };

    saveProjectJiraConfig(projectId, config);
    setSavedConfig(config);
    setEditing(false);

    // Best-effort sync with backend PROJECT_JIRA_TARGETS table if owner
    if (isOwner) {
      try {
        const existing = backendTargets.find((t) => t.jiraProjectKey === config.projectKey);
        const synced = await saveJiraTarget(projectId, existing?.id ?? null, {
          userId,
          baseUrl: config.baseUrl,
          jiraProjectKey: config.projectKey,
          displayName: config.projectName,
          issueTypeId: config.defaultIssueTypeId || null,
          expectedRevision: existing?.revision,
        });
        setBackendTargets((prev) =>
          existing ? prev.map((t) => (t.id === synced.id ? synced : t)) : [...prev, synced]
        );
      } catch {
        // Keep local connection working smoothly even if backend target update fails
      }
    }

    setNotice(
      `[${config.projectKey}] ${config.projectName} 연결이 저장되었습니다. 이제 모든 산출물 화면에서 이슈 유형만 고르고 바로 Jira에 올릴 수 있습니다.`
    );
    setSaving(false);
  }

  function handleDisconnect() {
    clearProjectJiraConfig(projectId);
    setSavedConfig(null);
    setConnectedUser(null);
    setProjects([]);
    setIssueTypes([]);
    setEditing(true);
    setNotice("Jira 연결 설정을 초기화했습니다.");
  }

  const standardTypes = issueTypes.filter((t) => !t.subtask);

  return (
    <section className={styles.card} aria-labelledby="jira-project-heading">
      <div className={styles.header}>
        <div>
          <div className={styles.titleRow}>
            <h2 id="jira-project-heading" className={styles.title}>
              사내 Jira 프로젝트 연결
            </h2>
            <span className={savedConfig ? styles.pillOk : styles.pillIdle}>
              {savedConfig ? `● 연결됨 · ${savedConfig.projectKey}` : "미연결"}
            </span>
          </div>
          <p className={styles.subtitle}>
            여기서 사내 Jira 프로젝트를 한 번 연결해 두면, 개발 이슈·산출물 4종 화면에서는 이슈 유형만 선택해 바로 Jira로 올릴 수 있습니다.
          </p>
        </div>
      </div>

      {savedConfig && !editing && (
        <>
          <div className={styles.connectedBox}>
            <div className={styles.connectedMain}>
              <div className={styles.connectedTitle}>
                <span className={styles.keyTag}>{savedConfig.projectKey}</span>
                <span>{savedConfig.projectName}</span>
              </div>
              <div className={styles.connectedMeta}>
                {savedConfig.baseUrl} · 인증 계정: {savedConfig.connectedUser} · 사용 가능 이슈 유형{" "}
                {savedConfig.issueTypes.length}종
              </div>
            </div>
            <div className={styles.actions}>
              <a
                className={styles.btnSecondary}
                href={`${savedConfig.baseUrl}/projects/${encodeURIComponent(savedConfig.projectKey)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Jira 프로젝트 열기 ↗
              </a>
              <button type="button" className={styles.btnSecondary} onClick={() => setEditing(true)}>
                연결 변경
              </button>
              <button type="button" className={styles.btnSecondary} onClick={handleDisconnect}>
                연결 해제
              </button>
            </div>
          </div>

          <div className={styles.mappingBar}>
            <span className={styles.mappingTitle}>산출물 탭별 자동 기본 이슈 유형</span>
            <div className={styles.mappingChips}>
              {(
                [
                  { docType: "issue", label: "개발 이슈" },
                  { docType: "voc", label: "SWVOC" },
                  { docType: "functional", label: "기능 요구사항" },
                  { docType: "nonfunctional", label: "비기능 요구사항" },
                  { docType: "detail-design", label: "상세 설계" },
                ] as const
              ).map(({ docType, label }) => {
                const matched = pickDefaultIssueType(
                  docType,
                  savedConfig.issueTypes,
                  savedConfig.defaultIssueTypeId,
                  null
                );
                return (
                  <span
                    key={docType}
                    className={`${styles.mappingChip} ${matched.matchedByName ? styles.mappingChipOk : styles.mappingChipFallback}`}
                  >
                    <strong>{label}</strong> → {matched.option?.name ?? "없음"}
                    {!matched.matchedByName && docType !== "issue" ? " (전용 유형 없음·기본값)" : ""}
                  </span>
                );
              })}
            </div>
          </div>
        </>
      )}

      {editing && (
        <>
          <div className={authType === "pat" ? styles.formGrid : styles.formGridBasic}>
            <div>
              <label className={styles.label} htmlFor="set-jira-url">
                사내 Jira 주소 (Base URL)
              </label>
              <input
                id="set-jira-url"
                className={styles.input}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://jira.semes.com"
              />
            </div>

            <div>
              <label className={styles.label}>인증 방식</label>
              <div className={styles.seg}>
                <button
                  type="button"
                  className={`${styles.segBtn} ${authType === "pat" ? styles.segBtnActive : ""}`}
                  onClick={() => setAuthType("pat")}
                >
                  PAT 토큰
                </button>
                <button
                  type="button"
                  className={`${styles.segBtn} ${authType === "basic" ? styles.segBtnActive : ""}`}
                  onClick={() => setAuthType("basic")}
                >
                  ID / PW
                </button>
              </div>
            </div>

            {authType === "pat" ? (
              <div>
                <label className={styles.label} htmlFor="set-jira-pat">
                  Personal Access Token (프로필 → 개인 액세스 토큰)
                </label>
                <input
                  id="set-jira-pat"
                  type="password"
                  className={styles.input}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="사내 Jira에서 발급한 PAT 토큰"
                />
              </div>
            ) : (
              <>
                <div>
                  <label className={styles.label} htmlFor="set-jira-user">
                    아이디 / 사번
                  </label>
                  <input
                    id="set-jira-user"
                    className={styles.input}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </div>
                <div>
                  <label className={styles.label} htmlFor="set-jira-pass">
                    비밀번호
                  </label>
                  <input
                    id="set-jira-pass"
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
              disabled={testing}
              onClick={() => runConnectionTest()}
            >
              {testing ? "연결 확인 중..." : "연결 테스트 & 프로젝트 조회"}
            </button>
          </div>

          {projects.length > 0 && (
            <div className={styles.projectRow}>
              <div>
                <label className={styles.label} htmlFor="set-jira-proj">
                  연결할 사내 Jira 프로젝트 선택
                </label>
                <select
                  id="set-jira-proj"
                  className={styles.select}
                  value={selectedProjectKey}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setSelectedProjectKey(nextKey);
                    runConnectionTest(nextKey);
                  }}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.key}>
                      [{p.key}] {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={styles.label} htmlFor="set-jira-type">
                  기본 이슈 유형 (산출물 화면에서 변경 가능)
                </label>
                <select
                  id="set-jira-type"
                  className={styles.select}
                  value={defaultIssueTypeId}
                  onChange={(e) => setDefaultIssueTypeId(e.target.value)}
                >
                  {(standardTypes.length ? standardTypes : issueTypes).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className={styles.actions}>
                {savedConfig && (
                  <button type="button" className={styles.btnSecondary} onClick={() => setEditing(false)}>
                    취소
                  </button>
                )}
                <button
                  type="button"
                  className={styles.btnGreen}
                  disabled={saving}
                  onClick={handleSaveConnection}
                >
                  {saving ? "저장 중..." : "이 프로젝트에 연결 저장"}
                </button>
              </div>
            </div>
          )}

          <p className={styles.hint}>
            PAT 발급 위치: 사내 Jira 우상단 프로필 → <strong>개인 액세스 토큰(Personal Access Tokens)</strong> → 토큰 만들기
          </p>
        </>
      )}

      {error && <div className={styles.alertErr}>{error}</div>}
      {notice && <div className={styles.alertOk}>{notice}</div>}
    </section>
  );
}
