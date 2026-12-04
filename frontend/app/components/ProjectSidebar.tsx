"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { getGlossarySummary, listJiraTargets, type JiraTarget } from "../lib/api";
import { loadProjectJiraConfig, loadPublishedJiraDocs, type ProjectJiraConfig } from "../lib/jiraConfig";
import { useImpactEvents } from "../lib/hooks/useImpactEvents";
import { getCurrentUser } from "../lib/session";
import Link from "next/link";
import { colorFor } from "../lib/colors";

const HOME_ICON = (
  <path d="M6.906.664a1.749 1.749 0 0 1 2.187 0l5.25 4.2c.415.332.657.835.657 1.367v7.019A1.75 1.75 0 0 1 13.25 15h-3.5a.75.75 0 0 1-.75-.75V9H7v5.25a.75.75 0 0 1-.75.75h-3.5A1.75 1.75 0 0 1 1 13.25V6.23c0-.531.242-1.034.657-1.366z" />
);

const SETTINGS_ICON = (
  <>
    <circle cx="8" cy="8" r="2" />
    <path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0Zm0 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2Z" />
  </>
);

const REQUIREMENTS_ICON = (
  <path d="M2.5 3.5A.75.75 0 0 1 3.25 4h9.5a.75.75 0 0 1 0 1.5h-9.5A.75.75 0 0 1 2.5 4.75Zm0 4A.75.75 0 0 1 3.25 8h9.5a.75.75 0 0 1 0 1.5h-9.5A.75.75 0 0 1 2.5 8.75Zm.75 3.5h6a.75.75 0 0 1 0 1.5h-6a.75.75 0 0 1 0-1.5Z" />
);

const ARTIFACTS_ICON = (
  <path d="m8.878.392 5.25 3.045c.54.314.872.89.872 1.514v6.098a1.75 1.75 0 0 1-.872 1.514l-5.25 3.045a1.75 1.75 0 0 1-1.756 0l-5.25-3.045A1.75 1.75 0 0 1 1 11.049V4.951c0-.624.332-1.201.872-1.514L7.122.392a1.75 1.75 0 0 1 1.756 0Z" />
);

type NavKey = "home" | "requirements" | "artifacts" | "settings" | "glossary";

export default function ProjectSidebar({
  projectId,
  projectName,
  active,
}: {
  projectId: number;
  projectName: string;
  active: NavKey;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const [jiraTargets, setJiraTargets] = useState<JiraTarget[]>([]);
  const [localJira, setLocalJira] = useState<ProjectJiraConfig | null>(null);
  const [publishedCount, setPublishedCount] = useState(0);
  const { events } = useImpactEvents(projectId);
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      setLocalJira(loadProjectJiraConfig(projectId));
      setPublishedCount(Object.keys(loadPublishedJiraDocs(projectId)).length);
      const user = getCurrentUser();
      if (!user) return;
      getGlossarySummary(projectId, user.id)
        .then((v) => { if (!cancelled) setPending(v.pendingCount); })
        .catch(() => {});
      listJiraTargets(projectId, user.id)
        .then((items) => { if (!cancelled) setJiraTargets(items); })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("reqops:glossary-updated", refresh);
    window.addEventListener("reqops:jira-updated", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("reqops:glossary-updated", refresh);
      window.removeEventListener("reqops:jira-updated", refresh);
    };
  }, [projectId, pathname]);

  const isConnected = Boolean(localJira || jiraTargets.length > 0);
  const connectedLabel = localJira
    ? `[${localJira.projectKey}] ${localJira.projectName}${publishedCount > 0 ? ` · 발행 ${publishedCount}건` : ""}`
    : jiraTargets.length > 0
      ? `${jiraTargets.map((t) => t.jiraProjectKey).slice(0, 2).join(", ")}${jiraTargets.length > 2 ? ` 외 ${jiraTargets.length - 2}` : ""}`
      : "프로젝트 설정에서 Jira를 연결하세요";

  return (
    <aside className="side">
      <Link href={`/projects/${projectId}`} className="pj">
        <span className="pi" style={{ background: colorFor(projectName) + "22", color: colorFor(projectName) }}>
          {projectName.slice(0, 2)}
        </span>
        <span className="pn">
          {projectName}
          <small>SEMES · 프로젝트</small>
        </span>
      </Link>

      <Link href={`/projects/${projectId}`} className={`nav${active === "home" ? " on" : ""}`}>
        <svg viewBox="0 0 16 16" fill="currentColor">
          {HOME_ICON}
        </svg>
        홈
      </Link>

      <Link
        href={`/projects/${projectId}/requirements`}
        className={`nav${active === "requirements" ? " on" : ""}`}
      >
        <svg viewBox="0 0 16 16" fill="currentColor">
          {REQUIREMENTS_ICON}
        </svg>
        요구사항
        {events.length > 0 && (
          <span className="side-conflict-badge" aria-label={`미확인 충돌 알림 ${events.length}건`}>
            {events.length}
          </span>
        )}
      </Link>

      <Link href={`/projects/${projectId}/artifacts`} className={`nav${active === "artifacts" ? " on" : ""}`}>
        <svg viewBox="0 0 16 16" fill="currentColor">
          {ARTIFACTS_ICON}
        </svg>
        개발 산출물 · Jira
      </Link>

      <Link href={`/projects/${projectId}/glossary`} className={`nav${active === "glossary" ? " on" : ""}`}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
          <path d="M2 2h5l1 1 1-1h5v12H9l-1 1-1-1H2zM8 3v12" />
        </svg>
        용어사전
        {pending != null && pending > 0 && (
          <span className="glossary-nav-badge" aria-label={`확인할 용어 ${pending}개`}>
            {pending}
          </span>
        )}
      </Link>

      <div className="nl">프로젝트</div>
      <Link href={`/projects/${projectId}/settings`} className={`nav${active === "settings" ? " on" : ""}`}>
        <svg viewBox="0 0 16 16" fill="currentColor">
          {SETTINGS_ICON}
        </svg>
        설정
      </Link>

      <div className="side-jira-footer">
        <Link
          href={`/projects/${projectId}/settings`}
          className="side-jira-box"
          style={
            isConnected
              ? { background: "#ecfdf5", borderColor: "#a7f3d0", color: "#065f46" }
              : undefined
          }
        >
          <strong style={isConnected ? { color: "#059669" } : undefined}>
            {isConnected ? "● 사내 Jira 연결됨" : "◆ 사내 Jira 연결 설정"}
          </strong>
          {connectedLabel}
        </Link>
      </div>
    </aside>
  );
}
