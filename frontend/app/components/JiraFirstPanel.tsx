"use client";

import Link from "next/link";
import type { ProjectJiraConfig, PublishedJiraDoc } from "../lib/jiraConfig";

export default function JiraFirstPanel({
  projectId,
  jiraConfig,
  publishedDocs,
}: {
  projectId: number;
  jiraConfig: ProjectJiraConfig | null;
  publishedDocs: Record<string, PublishedJiraDoc>;
}) {
  const publishedCount = Object.keys(publishedDocs).length;

  return (
    <section
      aria-label="프로젝트 Jira 연결 상태"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 14,
        flexWrap: "wrap",
        padding: "12px 18px",
        borderRadius: 12,
        background: jiraConfig ? "#ffffff" : "#fffbeb",
        border: `1px solid ${jiraConfig ? "#e2e8f0" : "#fde68a"}`,
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.03)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span
          style={{
            width: 9,
            height: 9,
            borderRadius: "50%",
            background: jiraConfig ? "#10b981" : "#f59e0b",
            boxShadow: jiraConfig
              ? "0 0 0 3px rgba(16, 185, 129, 0.18)"
              : "0 0 0 3px rgba(245, 158, 11, 0.18)",
          }}
        />
        {jiraConfig ? (
          <>
            <strong style={{ fontSize: 13.5, color: "#0f172a" }}>
              Jira 연결됨 · [{jiraConfig.projectKey}] {jiraConfig.projectName}
            </strong>
            <span style={{ fontSize: 12.5, color: "#64748b" }}>
              {jiraConfig.baseUrl} · {jiraConfig.connectedUser} · 이 프로젝트에서 Jira 반영 {publishedCount}건
            </span>
          </>
        ) : (
          <>
            <strong style={{ fontSize: 13.5, color: "#92400e" }}>
              아직 연결된 사내 Jira 프로젝트가 없습니다.
            </strong>
            <span style={{ fontSize: 12.5, color: "#92400e" }}>
              프로젝트 설정에서 Jira를 한 번 연결하면 각 산출물에서 이슈 유형만 골라 바로 올릴 수 있습니다.
            </span>
          </>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {jiraConfig && (
          <a
            href={`${jiraConfig.baseUrl}/projects/${encodeURIComponent(jiraConfig.projectKey)}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              padding: "6px 12px",
              borderRadius: 8,
              border: "1px solid #cbd5e1",
              background: "#ffffff",
              color: "#0f172a",
              fontSize: 12.5,
              fontWeight: 600,
              textDecoration: "none",
            }}
          >
            Jira 프로젝트 열기 ↗
          </a>
        )}
        <Link
          href={`/projects/${projectId}/settings`}
          style={{
            padding: "6px 12px",
            borderRadius: 8,
            border: jiraConfig ? "1px solid #e2e8f0" : "1px solid #0052cc",
            background: jiraConfig ? "#f8fafc" : "#0052cc",
            color: jiraConfig ? "#334155" : "#ffffff",
            fontSize: 12.5,
            fontWeight: 700,
            textDecoration: "none",
          }}
        >
          {jiraConfig ? "연결 설정 변경" : "프로젝트 설정에서 Jira 연결하기 →"}
        </Link>
      </div>
    </section>
  );
}
