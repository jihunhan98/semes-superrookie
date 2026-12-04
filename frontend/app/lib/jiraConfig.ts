import { pickDefaultIssueType as rawPickDefaultIssueType } from "./jiraIssueTypeMatch.mjs";
import {
  DELIVERABLE_SLOTS as RAW_DELIVERABLE_SLOTS,
  resolveFieldMapping as rawResolveFieldMapping,
  buildMappedJiraPayload as rawBuildMappedJiraPayload,
} from "./jiraFieldMapping.mjs";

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

export type JiraFieldMeta = {
  id: string;
  name: string;
  required: boolean;
  custom: boolean;
  schemaType: string;
  allowedValues?: Array<{ id?: string; name?: string; value?: string }>;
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

export type DeliverableSlotDef = {
  slot: string;
  label: string;
  kind: "text" | "diagram" | "diagram_combined";
  filename?: string;
  defaultTarget?: string;
};

const cfgKey = (projectId: number) => `reqops:jira-project-cfg:${projectId}`;
const pubKey = (projectId: number) => `reqops:jira-published-docs:${projectId}`;
const mapKey = (projectId: number, issueTypeId: string) =>
  `reqops:jira-field-map:${projectId}:${issueTypeId}`;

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

function notifyJiraUpdated() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("reqops:jira-updated"));
  }
}

export function saveProjectJiraConfig(projectId: number, config: ProjectJiraConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(cfgKey(projectId), JSON.stringify(config));
    notifyJiraUpdated();
  } catch {
    // ignore storage errors
  }
}

export function clearProjectJiraConfig(projectId: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(cfgKey(projectId));
    notifyJiraUpdated();
  } catch {
    // ignore
  }
}

export function loadDocDraft<T>(projectId: number, docKey: string): T | null {
  if (typeof window === "undefined" || !docKey) return null;
  try {
    const raw = window.localStorage.getItem(`reqops:jira-doc-draft:${projectId}:${docKey}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveDocDraft(projectId: number, docKey: string, value: unknown): void {
  if (typeof window === "undefined" || !docKey) return;
  try {
    window.localStorage.setItem(`reqops:jira-doc-draft:${projectId}:${docKey}`, JSON.stringify(value));
  } catch {
    // ignore
  }
}

export function clearDocDraft(projectId: number, docKey: string): void {
  if (typeof window === "undefined" || !docKey) return;
  try {
    window.localStorage.removeItem(`reqops:jira-doc-draft:${projectId}:${docKey}`);
  } catch {
    // ignore
  }
}

export function loadFieldMappingOverrides(
  projectId: number,
  issueTypeId: string
): Record<string, string> {
  if (typeof window === "undefined" || !issueTypeId) return {};
  try {
    const raw = window.localStorage.getItem(mapKey(projectId, issueTypeId));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveFieldMappingOverrides(
  projectId: number,
  issueTypeId: string,
  overrides: Record<string, string>
): void {
  if (typeof window === "undefined" || !issueTypeId) return;
  try {
    window.localStorage.setItem(mapKey(projectId, issueTypeId), JSON.stringify(overrides));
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

export const DELIVERABLE_SLOTS = RAW_DELIVERABLE_SLOTS as Record<
  "issue" | "voc" | "functional" | "nonfunctional" | "detail-design",
  DeliverableSlotDef[]
>;

export function resolveFieldMapping(
  docType: "issue" | "voc" | "functional" | "nonfunctional" | "detail-design",
  jiraFields: JiraFieldMeta[],
  overrides?: Record<string, string>
): Record<string, string> {
  return rawResolveFieldMapping(docType, jiraFields, overrides) as Record<string, string>;
}

export function buildMappedJiraPayload(args: {
  model: unknown;
  mapping: Record<string, string>;
  metadata?: {
    priorityId?: string;
    labelsText?: string;
    requiredValues?: Record<string, unknown>;
  };
  attachedDiagrams?: Record<string, string>;
}): {
  description: string;
  extraFields: Record<string, unknown>;
  postAttachmentFields: Record<string, unknown>;
} {
  return rawBuildMappedJiraPayload(args) as unknown as {
    description: string;
    extraFields: Record<string, unknown>;
    postAttachmentFields: Record<string, unknown>;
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
      notifyJiraUpdated();
    } catch {
      // ignore
    }
  }
  return current;
}
