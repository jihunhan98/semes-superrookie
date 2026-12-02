export type JiraIssueTypeOption = {
  id: string;
  name: string;
  subtask: boolean;
};

export type JiraProjectOption = {
  id: string;
  key: string;
  name: string;
};

export type ProjectJiraConfig = {
  baseUrl: string;
  authType: "pat" | "basic";
  token: string;
  username: string;
  password: string;
  projectKey: string;
  projectName: string;
  defaultIssueTypeId: string;
  issueTypes: JiraIssueTypeOption[];
  connectedUser: string;
  updatedAt: string;
};

export type PublishedJiraDoc = {
  key: string;
  browseUrl: string;
  issueTypeId: string;
  issueTypeName: string;
  projectKey: string;
  updatedAt: string;
};

const cfgKey = (projectId: number) => `reqops:jira-project-cfg:${projectId}`;
const pubKey = (projectId: number) => `reqops:jira-published-docs:${projectId}`;

export function loadProjectJiraConfig(projectId: number): ProjectJiraConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(cfgKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProjectJiraConfig;
    if (!parsed || !parsed.baseUrl || !parsed.projectKey) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveProjectJiraConfig(projectId: number, config: ProjectJiraConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(cfgKey(projectId), JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}

export function clearProjectJiraConfig(projectId: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(cfgKey(projectId));
  } catch {
    // ignore
  }
}

export function docSlotKey(requirementId: number, issueId: number, tab: string): string {
  return `${requirementId}:${issueId}:${tab}`;
}

export function loadPublishedJiraDocs(projectId: number): Record<string, PublishedJiraDoc> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(pubKey(projectId));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, PublishedJiraDoc>;
  } catch {
    return {};
  }
}

import { pickDefaultIssueType as rawPickDefaultIssueType } from "./jiraIssueTypeMatch.mjs";

export function pickDefaultIssueType(
  docType: "issue" | "voc" | "functional" | "nonfunctional" | "detail-design",
  availableTypes: JiraIssueTypeOption[],
  defaultIssueTypeId?: string | null,
  parentIssueKey?: string | null
): { option: JiraIssueTypeOption | null; matchedByName: boolean } {
  return rawPickDefaultIssueType(docType, availableTypes, defaultIssueTypeId, parentIssueKey) as {
    option: JiraIssueTypeOption | null;
    matchedByName: boolean;
  };
}

export function savePublishedJiraDoc(
  projectId: number,
  slot: string,
  doc: PublishedJiraDoc | null
): Record<string, PublishedJiraDoc> {
  const current = loadPublishedJiraDocs(projectId);
  if (doc === null) {
    delete current[slot];
  } else {
    current[slot] = doc;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(pubKey(projectId), JSON.stringify(current));
    } catch {
      // ignore
    }
  }
  return current;
}
