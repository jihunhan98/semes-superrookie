// 백엔드(Spring Boot) 주소. 세션/토큰 없음 — 로그인 결과 user만 받아 사용.
//
// "localhost"를 그대로 박아두면 안 된다 — 그건 "이 브라우저가 실행되는 컴퓨터
// 자신"을 가리키지, "프론트를 서빙한 컴퓨터"를 가리키지 않는다. 그래서 다른
// 컴퓨터에서 <내 IP>:3000으로 접속하면, 그 브라우저는 로그인 요청을
// localhost(=그 컴퓨터 자신)로 보내려다 실패한다 — 네트워크를 나가보지도
// 못하고 그 자리에서 막힌다.
//
// 대신 브라우저 주소창의 호스트를 그대로 따라간다 — 프론트와 백엔드가 항상
// 같은 컴퓨터에서 뜬다는 이 프로젝트의 배포 방식에서는, 프론트에 접속한
// 주소가 곧 백엔드 주소이기도 하기 때문이다. 이러면 localhost로 열든
// LAN IP로 열든 따로 설정할 필요 없이 항상 맞는 주소를 쓴다.
function defaultBackend(): string {
  if (typeof window !== "undefined") {
    return `http://${window.location.hostname}:8080`;
  }
  return "http://localhost:8080"; // 서버 사이드 렌더링 시점 — 실제 요청엔 안 쓰인다.
}

export const BACKEND = process.env.NEXT_PUBLIC_BACKEND ?? defaultBackend();

export type User = {
  id: number;
  empNo: string;
  name: string;
  dept: string | null;
};

export type SignupInput = {
  empNo: string;
  name: string;
  dept: string;
  password: string;
};

export type Role = "OWNER" | "MEMBER";

export type ProjectSummary = {
  id: number;
  name: string;
  customer: string | null;
  description: string | null;
  role: Role;
  memberCount: number;
};

export type ProjectMember = {
  userId: number;
  name: string;
  empNo: string | null;
  dept: string | null;
  role: Role;
};

export type ProjectDetail = {
  id: number;
  name: string;
  customer: string | null;
  description: string | null;
  role: Role;
  token: string | null;
  members: ProjectMember[];
};

export type ProjectInput = {
  userId: number;
  name: string;
  customer: string;
  description: string;
};

const AI_SLOW_PATH_RE = /\/(diff-analyze|split-preview|regenerate|confirm|clarify|artifacts\/)/;

function timeoutForPath(path: string): number {
  return AI_SLOW_PATH_RE.test(path) ? 190000 : 25000;
}

function combineTimeoutSignal(ms: number, external?: AbortSignal | null): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), ms);
  const onExternalAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    },
  };
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const { signal, cleanup } = combineTimeoutSignal(timeoutForPath(path), options.signal);
  let res: Response;
  try {
    res = await fetch(`${BACKEND}${path}`, {
      ...options,
      signal,
      headers: { "Content-Type": "application/json", ...options.headers },
    });
  } catch (err) {
    cleanup();
    const isTimeout =
      (err instanceof DOMException && err.name === "TimeoutError") ||
      (signal.aborted && !options.signal?.aborted);
    if (isTimeout) {
      throw new Error("요청 응답 시간이 초과되었습니다. AI 서버 또는 백엔드 상태를 확인하고 다시 시도해주세요.");
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new Error("서버에 연결할 수 없습니다. 백엔드 실행 상태와 네트워크 연결을 확인해주세요.");
  }
  cleanup();
  if (!res.ok) {
    let message = `요청이 실패했습니다. (HTTP ${res.status})`;
    try {
      const data = await res.json();
      if (data?.message) message = data.message;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

function getJson<T>(path: string): Promise<T> {
  return request<T>(path, { method: "GET" });
}

function postJson<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, { method: "POST", body: body !== undefined ? JSON.stringify(body) : undefined });
}

function patchJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

export function signup(input: SignupInput): Promise<User> {
  return postJson<User>("/api/signup", input);
}

export function login(empNo: string, password: string): Promise<User> {
  return postJson<User>("/api/login", { empNo, password });
}

export function listProjects(userId: number): Promise<ProjectSummary[]> {
  return getJson<ProjectSummary[]>(`/api/projects?userId=${userId}`);
}

export function createProject(input: ProjectInput): Promise<ProjectDetail> {
  return postJson<ProjectDetail>("/api/projects", input);
}

export function joinProject(userId: number, token: string): Promise<ProjectSummary> {
  return postJson<ProjectSummary>("/api/projects/join", { userId, token });
}

export function getProject(id: number, userId: number): Promise<ProjectDetail> {
  return getJson<ProjectDetail>(`/api/projects/${id}?userId=${userId}`);
}

export function updateProject(id: number, input: ProjectInput): Promise<ProjectDetail> {
  return patchJson<ProjectDetail>(`/api/projects/${id}`, input);
}

export function reissueToken(id: number, userId: number): Promise<{ token: string }> {
  return postJson<{ token: string }>(`/api/projects/${id}/token/reissue?userId=${userId}`);
}

// ── 요구사항 (기능 2) ──────────────────────────────────────────

export type ReqState =
  | "RECEIVED"
  | "IN_REVIEW"
  | "PENDING_CONSENSUS"
  | "CONFIRMED"
  | "REVISING"
  | "ON_HOLD";

export type ReviewProposal = { label: string; operation: "REPLACE" | "INSERT_BEFORE" | "INSERT_AFTER" | "DELETE";
  before: string; after: string; start: number; end: number; needsInput: boolean };
export type ReviewContext = { inputHash: string; existingHash: string; status: "COMPLETE" | "RULE_ONLY" | "PARTIAL" | "FAILED" | "USER_REVIEWED";
  comparedCount: number; totalCount: number; glossaryHash?: string; newTermCount?: number; reviewWarnings?: string[] };
/** 문맥 검토 결과와 사용자가 선택해 적용하는 편집안. */
export type Finding = {
  id: number;
  findingType: string;
  targetSpan: string | null;
  reason: string | null;
  suggestion: string | null;
  /** 상충 유형일 때 상대 요구사항 ID. 그 외에는 null. */
  conflictReqKey: string | null;
  severity: "BLOCKING" | "ADVISORY";
  resolutionState: "OPEN" | "RESOLVED" | "ACCEPTED_WITH_REASON" | "KEPT";
  proposals?: ReviewProposal[];
  interpretations?: string | null;
  conflictQuote?: string | null;
  spanStart?: number | null;
  spanEnd?: number | null;
};

export type WorkflowProgress = {step:1|2|3|4;label:string;bundleState:string|null;issueCount:number;artifactCount:number;expectedArtifactCount:number};

export type RequirementSummary = {
  workflow?: WorkflowProgress;
  id: number;
  reqKey: string;
  title?: string | null;
  content: string;
  state: ReqState;
  stateLabel: string;
  version: string | null;
  assigneeId: number | null;
  assigneeName: string | null;
  findingCount: number;
  updatedAt: string | null;
};

/** 고객 합의 기록. 이 기록이 있어야만 확정할 수 있다. */
export type Consensus = {
  id: number;
  method: string;
  customerContact: string;
  agreedOn: string;
  note: string | null;
  /** 합의 시점의 본문. 지금 본문과 다르면 재합의가 필요하다는 신호. */
  agreedContent: string;
  recordedByName: string | null;
  createdAt: string | null;
  /** 이 합의로 확정된 버전. 아직 확정에 안 쓰였으면 null — 다음 확정의 근거가 된다. */
  usedForVersion: string | null;
};

/** 확정 이력 한 줄. */
export type RequirementVersion = {
  id: number;
  version: string;
  title: string;
  content: string;
  /** 이전 버전 대비 어느 자리가 올랐는지. 첫 확정은 MINOR. */
  kind: "MAJOR" | "MINOR" | "PATCH";
  confirmedByName: string | null;
  createdAt: string | null;
};

/** 버전 비교 diff 한 행 — split 뷰가 좌우를 나란히 그릴 수 있게 짝지어져 있다. */
export type DiffRow = {
  type: "ctx" | "add" | "del" | "change";
  baseNo: number | null;
  baseText: string | null;
  headNo: number | null;
  headText: string | null;
};

export type CompareResult = {
  baseVersion: string | null;
  headVersion: string;
  headTitle: string;
  headConfirmedByName: string | null;
  headCreatedAt: string | null;
  added: number;
  removed: number;
  rows: DiffRow[];
};

export type RequirementDetail = {
  workflow?: WorkflowProgress;
  id: number;
  projectId: number;
  reqKey: string;
  title?: string | null;
  content: string;
  requesterDept: string | null;
  requesterName: string | null;
  state: ReqState;
  stateLabel: string;
  version: string | null;
  assigneeId: number | null;
  assigneeName: string | null;
  /** 이번 검토 당시의 본문 스냅샷. 제안은 개별 선택으로 적용한다. */
  aiDraftContent: string;
  aiEngine: string;
  reviewContext?: ReviewContext | null;
  findings: Finding[];
  /** 가장 최근 합의 기록. 없으면 null — 이 값이 null 이면 확정할 수 없다. */
  consensus: Consensus | null;
  canConfirm: boolean;
  /** 확정하면 부여될 버전 — 화면에 "확정 시 v1.0.0" 으로 미리 보여준다. */
  nextVersion: string;
  versions: RequirementVersion[];
  createdAt: string | null;
  updatedAt: string | null;
};

export type ConsensusInput = {
  userId: number;
  method: string;
  customerContact: string;
  /** yyyy-MM-dd */
  agreedOn: string;
  note: string;
  /** 이 합의로 확정하기로 한 본문 — 화면의 "최종 본문" 값. */
  agreedContent: string;
};

export type RequirementInput = {
  userId: number;
  reqKey?: string;
  title?: string;
  content: string;
  requesterDept: string;
  requesterName: string;
};

export type AssigneeCandidate = { userId: number; name: string };

export function listRequirements(projectId: number, userId: number): Promise<RequirementSummary[]> {
  return getJson<RequirementSummary[]>(`/api/projects/${projectId}/requirements?userId=${userId}`);
}

export function listAssignees(projectId: number, userId: number): Promise<AssigneeCandidate[]> {
  return getJson<AssigneeCandidate[]>(`/api/projects/${projectId}/requirements/assignees?userId=${userId}`);
}

/**
 * 요구사항 등록.
 *
 * 저장 + AI 초기 검토가 끝난 뒤에 응답이 온다(동기). 그래서 이 Promise 가 풀릴 때까지
 * 화면에 로딩을 띄워야 하고, 응답에는 AI 참고 의견이 이미 들어 있다.
 */
export function createRequirement(projectId: number, input: RequirementInput): Promise<RequirementDetail> {
  return postJson<RequirementDetail>(`/api/projects/${projectId}/requirements`, input);
}

export type RequirementAttachment = { id:number; fileName:string; mediaType:string; fileSize:number; extractionState:"EXTRACTED"|"UNSUPPORTED"|"FAILED"; extractedText:string|null; createdAt:string|null };
export async function uploadRequirementAttachment(projectId:number,requirementId:number,userId:number,file:File):Promise<RequirementAttachment>{
  const form=new FormData();form.append("file",file);
  const response=await fetch(`${BACKEND}/api/projects/${projectId}/requirements/${requirementId}/attachments?userId=${userId}`,{method:"POST",body:form});
  if(!response.ok){let message="첨부 파일 업로드에 실패했습니다.";try{const body=await response.json();if(body?.message)message=body.message;}catch{}throw new Error(message);}return response.json();
}
export function listRequirementAttachments(projectId:number,requirementId:number,userId:number):Promise<RequirementAttachment[]>{return getJson<RequirementAttachment[]>(`/api/projects/${projectId}/requirements/${requirementId}/attachments?userId=${userId}`);}

export function getRequirement(
  projectId: number,
  requirementId: number,
  userId: number,
): Promise<RequirementDetail> {
  return getJson<RequirementDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}?userId=${userId}`,
  );
}

/**
 * 요구사항 수정 화면의 AI 검토 — 현재 본문(등록 원문 또는 확정본) 대비 바뀐 부분과
 * 수정 사유만 본다. 최초 확정도 이 API를 그대로 쓴다.
 *
 * 기준 본문은 서버가 DB에서 가져오므로 보내지 않는다.
 */
export function diffAnalyzeRequirement(
  projectId: number,
  requirementId: number,
  input: { userId: number; content: string; reason: string },
): Promise<RequirementDetail> {
  return postJson<RequirementDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/diff-analyze`,
    input,
  );
}

/** 고객 합의 기록 — 확정의 전제 조건. */
export function recordConsensus(
  projectId: number,
  requirementId: number,
  input: ConsensusInput,
): Promise<RequirementDetail> {
  return postJson<RequirementDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/consensus`,
    input,
  );
}

/** 확정 — 합의 기록이 없으면 서버가 409로 거부한다. */
export function confirmRequirement(
  projectId: number,
  requirementId: number,
  input: { userId: number; content: string; title?: string; consensusId?: number; blockingDecisionReason?: string; decisions?: { findingId: number; action: string; reason: string }[] },
): Promise<RequirementDetail> {
  return postJson<RequirementDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/confirm`,
    input,
  );
}

/**
 * 두 버전 비교 — 화면 6의 split diff.
 *
 * base/head 를 생략하면 서버가 "직전 버전 ↔ 최신 버전"을 골라준다.
 */
export function compareVersions(
  projectId: number,
  requirementId: number,
  userId: number,
  base?: string | null,
  head?: string | null,
): Promise<CompareResult> {
  const q = new URLSearchParams({ userId: String(userId) });
  if (base) q.set("base", base);
  if (head) q.set("head", head);
  return getJson<CompareResult>(
    `/api/projects/${projectId}/requirements/${requirementId}/compare?${q}`,
  );
}

/** 보류 — 고객 협의가 더 필요할 때. 나중에 이어서 확정할 수 있다. */
export function holdRequirement(
  projectId: number,
  requirementId: number,
  userId: number,
): Promise<RequirementDetail> {
  return postJson<RequirementDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/hold?userId=${userId}`,
  );
}

// ── 산출물 도출(기능 3) — 이슈 나누기 ──────────────────────────────
// 요구사항 1건 ↔ 개발 이슈 N건(1:N).

/** AI가 제안한 이슈 분할 후보 한 건 — 아직 저장 전. */
export type IssueCandidate = { issueId?: number; title: string; quote: string };

export type SplitPreviewResult = { issues: IssueCandidate[]; engine: string };

/** 확정된 개발 이슈 한 건. */
export type DevIssue = {
  id: number;
  issueKey: string;
  title: string;
  quote: string | null;
  symptom: string | null;
  improvementReq: string | null;
  changeScope: string | null;
  constraintsNote: string | null;
  beforeState: string | null;
  afterState: string | null;
  dueOn: string | null;
  resolvedAt: string | null;
  state: "DRAFT" | "CONFIRMED" | "RETIRED";
  revision: number;
  displayOrder: number;
  createdByName: string | null;
  createdAt: string | null;
};

export type DevIssueUpdate = Pick<DevIssue,
  "title" | "quote" | "symptom" | "improvementReq" | "changeScope" |
  "constraintsNote" | "beforeState" | "afterState" | "dueOn"
> & { userId: number; confirmed: boolean };

/** AI 분할 초안 요청 — 저장하지 않는다. 화면 진입 시·"AI 다시 나눠줘" 클릭 시 호출. */
export function previewIssueSplit(
  projectId: number,
  requirementId: number,
  input: { userId: number; reason: string },
): Promise<SplitPreviewResult> {
  return postJson<SplitPreviewResult>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues/split-preview`,
    input,
  );
}

/** 분할 확정 — 사람이 다듬은 최종 목록으로 기존 이슈를 교체한다. */
export function confirmIssueSplit(
  projectId: number,
  requirementId: number,
  input: { userId: number; issues: IssueCandidate[]; artifactTypes?: ArtifactTypeSlug[] },
): Promise<DevIssue[]> {
  return postJson<DevIssue[]>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues`,
    input,
  );
}

/** 이미 나눠 놓은 이슈 목록. */
export function listDevIssues(
  projectId: number,
  requirementId: number,
  userId: number,
): Promise<DevIssue[]> {
  return getJson<DevIssue[]>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues?userId=${userId}`,
  );
}

export function updateDevIssue(
  projectId: number,
  requirementId: number,
  issueId: number,
  input: DevIssueUpdate,
): Promise<DevIssue> {
  return patchJson<DevIssue>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues/${issueId}`,
    input,
  );
}

// ── 산출물 4종(SWVOC·기능·비기능 요구사항·Detail Design) ────────────────
// 개발 이슈 1건당 1개씩. 유형마다 필드가 전혀 달라 content는 그 유형에 맞는
// 모양의 JSON을 그대로 주고받는다(백엔드도 해석하지 않고 통과시킨다) —
// content는 서버의 schemaVersion=2 고정 양식을 사용한다.

export type ArtifactTypeSlug = "voc" | "functional" | "nonfunctional" | "detail-design";

export type ArtifactState = "DRAFT" | "CONFIRMED";

/** 산출물 1건 — content는 유형에 따라 다른 모양(VocContent 등)이므로 호출부에서 캐스팅해 쓴다. */
export type ArtifactDetail = {
  type: ArtifactTypeSlug;
  state: ArtifactState;
  content: Record<string, unknown>;
  engine: string;
  updatedAt: string | null;
};

/** 조회 — 저장된 게 없으면 서버가 그 자리에서 AI 초안을 만들어 저장한 뒤 돌려준다. */
export function getArtifact(
  projectId: number,
  requirementId: number,
  issueKey: string,
  type: ArtifactTypeSlug,
  userId: number,
): Promise<ArtifactDetail> {
  return getJson<ArtifactDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues/${issueKey}/artifacts/${type}?userId=${userId}`,
  );
}

/** AI로 다시 생성 — "재생성 시 참고할 내용"을 반영해 새 초안으로 덮어쓴다(DRAFT로 되돌아감). */
export function regenerateArtifact(
  projectId: number,
  requirementId: number,
  issueKey: string,
  type: ArtifactTypeSlug,
  input: { userId: number; reason: string },
): Promise<ArtifactDetail> {
  return postJson<ArtifactDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues/${issueKey}/artifacts/${type}/regenerate`,
    input,
  );
}

/** 확정 — 화면에서 편집한 최종 내용을 저장한다. */
export function confirmArtifact(
  projectId: number,
  requirementId: number,
  issueKey: string,
  type: ArtifactTypeSlug,
  input: { userId: number; content: Record<string, unknown> },
): Promise<ArtifactDetail> {
  return postJson<ArtifactDetail>(
    `/api/projects/${projectId}/requirements/${requirementId}/issues/${issueKey}/artifacts/${type}/confirm`,
    input,
  );
}

// Jira project registrations belong to one ReqOps project and are shared with its members.
export type JiraTarget = { id: number; baseUrl: string; jiraProjectKey: string; displayName: string; issueTypeId: string | null; revision: number };
export type JiraTargetInput = Omit<JiraTarget, "id" | "revision"> & { userId: number; expectedRevision?: number };
export type JiraIssueLink = { targetId: number; devIssueId: number; jiraIssueKey: string; url: string; created: boolean };
export type JiraDiffLine = { kind: "SAME" | "REMOVED" | "ADDED"; text: string };
export type JiraSyncResult = {
  targetId: number;
  devIssueId: number;
  jiraIssueKey: string;
  url: string;
  remoteSummary: string;
  remoteStatus: string;
  remoteUpdatedAt: string | null;
  remoteAssignee: string | null;
  remoteLabels: string[];
  localDescription: string;
  remoteDescription: string;
  modifiedInJira: boolean;
  diffLines: JiraDiffLine[];
};
export type JiraConfirmResponse = {
  targetId: number;
  devIssueId: number;
  jiraIssueKey: string;
  url: string;
  labelsUpdated: boolean;
  transitioned: boolean;
  remoteStatus: string;
};
export const listJiraTargets = (projectId: number, userId: number) => getJson<JiraTarget[]>(`/api/projects/${projectId}/jira/targets?userId=${userId}`);
export const saveJiraTarget = (projectId: number, id: number | null, input: JiraTargetInput) => id === null
  ? postJson<JiraTarget>(`/api/projects/${projectId}/jira/targets`, input)
  : patchJson<JiraTarget>(`/api/projects/${projectId}/jira/targets/${id}`, input);
export const deleteJiraTarget = (projectId: number, id: number, userId: number) => request<void>(`/api/projects/${projectId}/jira/targets/${id}?userId=${userId}`, { method: "DELETE" });
export const listProjectJiraLinks = (projectId: number, userId: number) => getJson<JiraIssueLink[]>(`/api/projects/${projectId}/jira/links?userId=${userId}`);
export const listJiraIssueLinks = (projectId: number, requirementId: number, userId: number) => getJson<JiraIssueLink[]>(`/api/projects/${projectId}/jira/requirements/${requirementId}/links?userId=${userId}`);
export const openAllJiraIssues = (projectId: number, requirementId: number, userId: number, targetId: number) => postJson<JiraIssueLink[]>(`/api/projects/${projectId}/jira/requirements/${requirementId}/open-all`, { userId, targetId });
export const openJiraIssue = (projectId: number, requirementId: number, issueId: number, userId: number, targetId: number) => postJson<JiraIssueLink>(`/api/projects/${projectId}/jira/requirements/${requirementId}/issues/${issueId}/open`, { userId, targetId });
export const syncJiraIssue = (projectId: number, requirementId: number, issueId: number, userId: number, targetId: number) => postJson<JiraSyncResult>(`/api/projects/${projectId}/jira/requirements/${requirementId}/issues/${issueId}/sync`, { userId, targetId });
export const pushJiraIssue = (projectId: number, requirementId: number, issueId: number, userId: number, targetId: number) => postJson<JiraIssueLink>(`/api/projects/${projectId}/jira/requirements/${requirementId}/issues/${issueId}/push`, { userId, targetId });
export const confirmJiraIssue = (projectId: number, requirementId: number, issueId: number, userId: number, targetId: number, syncDescription = false) => postJson<JiraConfirmResponse>(`/api/projects/${projectId}/jira/requirements/${requirementId}/issues/${issueId}/confirm`, { userId, targetId, syncDescription });

export function keepReviewFinding(projectId: number, requirementId: number, findingId: number, userId: number, content: string, reason?: string): Promise<RequirementDetail> {
  return postJson(`/api/projects/${projectId}/requirements/${requirementId}/findings/${findingId}/decision`, { userId, content, action: "KEEP", reason });
}

export type ReviewEditDecision = { action: "APPLY" | "UNDO"; content: string; resultContent: string; proposalIndex: number; start: number; end: number };
export function recordReviewEdit(projectId: number, requirementId: number, findingId: number, userId: number, input: ReviewEditDecision): Promise<RequirementDetail> {
  return postJson(`/api/projects/${projectId}/requirements/${requirementId}/findings/${findingId}/decision`, { userId, ...input });
}

export type GlossaryUsage = { requirementId: number; reqKey: string; quote: string };
export type ProjectTerm = { id: number; name: string; definition: string; aiDefinition: string; status: "PENDING"|"CONFIRMED"|"DISMISSED"; revision: number; usages: GlossaryUsage[] };
export type GlossaryView = { terms: ProjectTerm[]; pendingCount: number };
export type ClarificationQuestion = { id: number; category: string; question: string; sourceText: string; options: string[]; status: "OPEN"|"DEFERRED"|"ANSWERED"; answer: string|null; replacement: string|null; note: string|null };
export type RefinementView = { exists: boolean; revision: number; content: string; status: "ANALYZING"|"READY"|"PARTIAL"|"FAILED"; questions: ClarificationQuestion[]; pendingTerms: number; newTermCount: number; termStatus: "COMPLETE"|"RULE_ONLY"|"FAILED"; dictionaryChanged: boolean };
export function getGlossary(projectId:number,userId:number):Promise<GlossaryView>{return getJson(`/api/projects/${projectId}/glossary?userId=${userId}`);}
export function getGlossarySummary(projectId:number,userId:number):Promise<{pendingCount:number}>{return getJson(`/api/projects/${projectId}/glossary/summary?userId=${userId}`);}
export function reviewGlossaryTerm(projectId:number,term:ProjectTerm,userId:number):Promise<GlossaryView>{return patchJson(`/api/projects/${projectId}/glossary/${term.id}`,{userId,revision:term.revision,name:term.name,definition:term.definition,status:term.status});}
export function getRefinement(projectId:number,requirementId:number,userId:number):Promise<RefinementView>{return getJson(`/api/projects/${projectId}/requirements/${requirementId}/refinement?userId=${userId}`);}
export function answerClarification(projectId:number,requirementId:number,questionId:number,userId:number,revision:number,answer:string):Promise<RefinementView>{return postJson(`/api/projects/${projectId}/requirements/${requirementId}/clarifications/${questionId}/answer`,{userId,revision,answer});}
export function deferClarification(projectId:number,requirementId:number,questionId:number,userId:number,revision:number,note:string):Promise<RefinementView>{return postJson(`/api/projects/${projectId}/requirements/${requirementId}/clarifications/${questionId}/defer`,{userId,revision,note});}

export type ProposalDecision = { findingId:number; action:"APPLY"|"EDIT"|"EXCLUDE"; proposalIndex?:number; replacement?:string; reason?:string };
export function completeProposalReview(projectId:number,requirementId:number,input:{userId:number;inputHash:string;content:string;manualContent:boolean;decisions:ProposalDecision[]}):Promise<RequirementDetail>{
  return postJson(`/api/projects/${projectId}/requirements/${requirementId}/complete-review`,input);
}
