# ReqOps REST API 전체 명세서 (Agent AI 글로벌 스킬 생성용)

> **목적**: ReqOps(요구사항 관리 · AI 품질 검토 · 개발 이슈 분할 · 산출물 4종 생성 · 사내 Jira 연동)의 **모든 REST API URI, 기능, 요청/응답 스펙, 표준 호출 순서**를 정리한 문서입니다.  
> 사내 Agent AI에게 **"이 문서를 기반으로 ReqOps 글로벌 스킬을 만들어줘"** 라고 전달하면 바로 글로벌 스킬을 생성할 수 있도록 구성되어 있습니다.

---

## 0. 공통 접속·호출 규칙

| 항목 | 값 / 규칙 |
|---|---|
| **Backend Base URL** | `http://localhost:8080` *(환경변수 `REQOPS_BASE_URL`로 치환 가능)* |
| **Frontend Jira Bridge URL** | `http://localhost:3000` *(사내 Jira 커스텀 필드 자동 매핑·이슈 발행용 브리지)* |
| **Content-Type** | `application/json; charset=utf-8` *(첨부파일 업로드만 `multipart/form-data`)* |
| **사용자 식별 (`userId`)** | 대부분의 `GET`/`DELETE`는 Query Parameter `?userId={id}`, `POST`/`PATCH`는 JSON Body의 `"userId": {id}` 로 전달. `/api/login` 응답의 `id` 값을 사용 |
| **보안 주의** | `password`, 사내 Jira `pat`(Personal Access Token)은 스킬 파일이나 프롬프트에 하드코딩하지 않고 실행 시 환경변수 또는 사용자 입력으로 주입 |
| **비동기 작업 주의** | `POST /requirements` (AI 초기 검토) 및 `POST /issues` (산출물 일괄 생성)은 비동기 `AiJob`으로 처리됨 → 응답 직후 폴링(`GET /requirements/{id}` 또는 `GET /api/v2/jobs/{jobId}`) 필요 |
| **PowerShell 호출 팁** | 한글 깨짐 방지를 위해 `[System.Text.Encoding]::UTF8.GetBytes($json)` 또는 Python `urllib.request`로 UTF-8 JSON 전송 권장 |

---

## 1. 전체 API 요약표 (총 46개 엔드포인트)

### 1-1. 인증 (`AuthController`) — Base: `/api`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `POST` | `/api/signup` | 회원가입 | `{ empNo, name, dept?, password }` | `{ id, empNo, name, dept }` |
| `POST` | `/api/login` | 로그인 (`userId` 조회) | `{ empNo, password }` | `{ id, empNo, name, dept }` |

### 1-2. 프로젝트 (`ProjectController`) — Base: `/api/projects`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `POST` | `/api/projects` | 프로젝트 생성 | `{ userId, name, customer?, description? }` | `DetailResponse` (`id`, `name`, `token`, `members`) |
| `GET` | `/api/projects?userId={uid}` | 내 프로젝트 목록 조회 | Query: `userId` | `List<SummaryResponse>` |
| `POST` | `/api/projects/join` | 초대 토큰으로 프로젝트 참여 | `{ userId, token }` | `SummaryResponse` |
| `GET` | `/api/projects/{id}?userId={uid}` | 프로젝트 상세 조회 | Path: `id`, Query: `userId` | `DetailResponse` |
| `PATCH` | `/api/projects/{id}` | 프로젝트 정보 수정 | `{ userId, name, customer?, description? }` | `DetailResponse` |
| `POST` | `/api/projects/{id}/token/reissue?userId={uid}` | 초대 토큰 재발급 | Query: `userId` | `{ token }` |

### 1-3. 요구사항 관리 & AI 검토 (`RequirementController`) — Base: `/api/projects/{projectId}/requirements`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `POST` | `/api/projects/{pid}/requirements` | **요구사항 등록** (`reqKey` 생략 시 `REQ-01, 02...` 서버 자동 채번 + AI 초기 검토 비동기 등록) | `{ userId, reqKey?, title?, content, requesterDept?, requesterName? }` | `DetailResponse` (`id`, `reqKey`, `reviewContext=null` → 폴링 필요) |
| `GET` | `/api/projects/{pid}/requirements?userId={uid}` | 프로젝트 요구사항 목록 조회 | Query: `userId` | `List<SummaryResponse>` |
| `GET` | `/api/projects/{pid}/requirements/assignees?userId={uid}` | 담당자 후보(프로젝트 멤버) 목록 | Query: `userId` | `List<{ id, name, empNo, dept }>` |
| `GET` | `/api/projects/{pid}/requirements/{reqId}?userId={uid}` | **요구사항 상세 + AI 검토 결과(`findings`) 조회** *(등록 후 `reviewContext != null` 될 때까지 폴링)* | Query: `userId` | `DetailResponse` (`reqKey`, `title`, `content`, `findings[]`, `reviewContext`, `versions[]`, `consensus`) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/diff-analyze` | 본문 수정분 AI 재검토 | `{ userId, content, reason? }` | `DetailResponse` (갱신된 `findings[]`) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/findings/{findingId}/decision` | 개별 AI 검출 항목 결정 기록 | `{ userId, action, content, reason?, proposalIndex?, start?, end?, resultContent? }` | `DetailResponse` |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/complete-review` | 현재 AI 분석 전체 검토 완료 확정 | `{ userId, inputHash, content, manualContent, decisions: [{ findingId, action, proposalIndex?, replacement?, reason? }] }` | `DetailResponse` (`reviewContext.status = "USER_REVIEWED"`) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/consensus` | 고객 합의 기록 *(본문 변경 확정 전 필수)* | `{ userId, method, customerContact, agreedOn("yyyy-MM-dd"), note?, agreedContent }` | `DetailResponse` (`consensus.id` 반환) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/confirm` | **요구사항 최종 확정** (`v1.0.0` 등 버전 생성) | `{ userId, content, title?, consensusId? }` | `DetailResponse` (`state = "CONFIRMED"`, `version`) |
| `GET` | `/api/projects/{pid}/requirements/{reqId}/compare?userId={uid}&base=&head=` | 버전 간 Split Diff 비교 | Query: `userId`, `base?`, `head?` | `CompareResponse` (`rows[]`, `added`, `removed`) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/hold?userId={uid}` | 요구사항 보류 처리 | Query: `userId` | `DetailResponse` (`state = "ON_HOLD"`) |

### 1-4. 요구사항 첨부파일 (`AttachmentController`) — Base: `/api/projects/{projectId}/requirements/{requirementId}/attachments`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `POST` | `/api/projects/{pid}/requirements/{reqId}/attachments?userId={uid}` | PDF/DOCX 첨부 업로드 & 텍스트 자동 추출 *(AI 분석 교차 대조에 자동 반영)* | `multipart/form-data`, Part: `file` (최대 12MB) | `{ id, fileName, mediaType, fileSize, extractionState, extractedTextPreview }` |
| `GET` | `/api/projects/{pid}/requirements/{reqId}/attachments?userId={uid}` | 첨부파일 목록 조회 | Query: `userId` | `List<AttachmentResponse>` |

### 1-5. 용어사전 & 질문-답변 (`KnowledgeController`) — Base: `/api/projects/{projectId}`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `GET` | `/api/projects/{pid}/glossary?userId={uid}` | 프로젝트 도메인 용어사전 조회 | Query: `userId` | `{ terms[], pendingCount }` |
| `GET` | `/api/projects/{pid}/glossary/summary?userId={uid}` | 미확정 용어 건수 요약 | Query: `userId` | `{ pendingCount }` |
| `PATCH` | `/api/projects/{pid}/glossary/{termId}` | 용어 확정/수정/제외 | `{ userId, revision, name, definition, status("CONFIRMED"|"DISMISSED") }` | `GlossaryView` |
| `GET` | `/api/projects/{pid}/requirements/{reqId}/refinement?userId={uid}` | AI 명확화 질문 목록 조회 | Query: `userId` | `RefinementView` (`questions[]`, `revision`) |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/clarifications/{questionId}/answer` | AI 질문에 답변 → 문장 자동 구체화 | `{ userId, revision, answer }` | `RefinementView` |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/clarifications/{questionId}/defer` | AI 질문 보류 | `{ userId, revision, note? }` | `RefinementView` |

### 1-6. 개발 이슈 분할 & 관리 (`DevIssueController`) — Base: `/api/projects/{projectId}/requirements/{requirementId}/issues`
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `POST` | `/api/projects/{pid}/requirements/{reqId}/issues/split-preview` | AI 개발 이슈 분할 초안 미리보기 *(미저장)* | `{ userId, reason? }` | `{ issues: [{ title, quote }], engine }` |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/issues` | **개발 이슈 확정 & 선택 산출물 자동 생성 시작** | `{ userId, issues: [{ issueId?, title, quote, symptom?, improvementReq?, changeScope?, constraintsNote?, beforeState?, afterState?, dueOn? }], artifactTypes?: ["voc","functional","nonfunctional","detail-design"] }` | `List<IssueResponse>` *(주의: `quote`는 확정 요구사항 원문의 연속 구절이어야 함)* |
| `GET` | `/api/projects/{pid}/requirements/{reqId}/issues?userId={uid}` | 요구사항의 개발 이슈 목록 조회 | Query: `userId` | `List<IssueResponse>` (`displayId = "DEV-000001"`) |
| `PATCH` | `/api/projects/{pid}/requirements/{reqId}/issues/{issueId}` | 개발 이슈 단건 수정/확정 | `{ userId, title, quote?, symptom?, improvementReq?, changeScope?, constraintsNote?, beforeState?, afterState?, dueOn?, confirmed }` | `IssueResponse` |

### 1-7. 산출물 4종 · 커버리지 · 번들 · 비동기 작업
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `GET` | `/api/projects/{pid}/requirements/{reqId}/issues/{issueKey}/artifacts/{type}?userId={uid}` | 산출물 조회 *(없으면 즉시 AI 초안 생성)*. `type`: `voc` \| `functional` \| `nonfunctional` \| `detail-design` | Query: `userId` | `{ type, state, content, engine, updatedAt }` |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/issues/{issueKey}/artifacts/{type}/regenerate` | 산출물 AI 재생성 *(수정 지시 반영)* | `{ userId, reason? }` | `ArtifactResponse` |
| `POST` | `/api/projects/{pid}/requirements/{reqId}/issues/{issueKey}/artifacts/{type}/confirm` | 산출물 내용 저장 및 확정 | `{ userId, content: { ... } }` | `ArtifactResponse` (`state = "CONFIRMED"`) |
| `GET` | `/api/projects/{pid}/artifact-review/coverage/{reqId}?userId={uid}` | 최근 커버리지 검토 결과 조회 | Query: `userId` | `{ atoms[], concerns[], approved }` |
| `POST` | `/api/projects/{pid}/artifact-review/coverage/{reqId}?userId={uid}` | 요구사항-이슈-산출물 커버리지 AI 점검 실행 | Query: `userId` | `{ atoms[], concerns[], approved }` |
| `GET` | `/api/v2/projects/{pid}/requirements/{reqId}/bundle?userId={uid}` | 요구사항 전체 번들(이슈+산출물+생성 진행률 `generation.id`) 조회 | Query: `userId` | `BundleResponse` |
| `POST` | `/api/v2/projects/{pid}/requirements/{reqId}/bundle/confirm` | 요구사항 전체 산출물 번들 일괄 확정 | `{ userId, expectedRevision, idempotencyKey? }` | `BundleResponse` |
| `GET` | `/api/v2/projects/{pid}/deliverables?userId={uid}` | 프로젝트 전체 산출물 허브 목록 조회 | Query: `userId` | `List<Group>` |
| `GET` | `/api/v2/jobs/{jobId}` | 비동기 AI 작업 진행률 폴링 | Path: `jobId` | `{ id, kind, status, total, succeeded, failed, pending }` |
| `POST` | `/api/v2/jobs/{jobId}/retry` | 실패한 비동기 AI 작업 재시도 | `{ userId }` | Job 상태 객체 |
| `GET` | `/api/v2/projects/{pid}/impact-events?userId={uid}&requirementId=&includeRead=false` | 요구사항 간 상충/영향 알림 조회 | Query: `userId`, `requirementId?`, `includeRead?` | `List<ImpactEvent>` |
| `POST` | `/api/v2/projects/{pid}/impact-events/{eventId}/read` | 영향 알림 읽음 처리 | `{ userId }` | `204 No Content` |

### 1-8. 사내 Jira 연동 (`JiraController` + Next.js Jira Bridge)
| Method | URI | 기능 | 주요 요청 파라미터 / Body | 주요 응답 |
|---|---|---|---|---|
| `GET` | `/api/projects/{pid}/jira/targets?userId={uid}` | 등록된 Jira 대상 프로젝트 목록 | Query: `userId` | `List<TargetResponse>` |
| `POST` | `/api/projects/{pid}/jira/targets` | Jira 대상 프로젝트 등록 | `{ userId, baseUrl, jiraProjectKey, displayName, issueTypeId? }` | `TargetResponse` |
| `PATCH` | `/api/projects/{pid}/jira/targets/{id}` | Jira 대상 설정 수정 | `TargetInput` (`expectedRevision` 포함) | `TargetResponse` |
| `DELETE` | `/api/projects/{pid}/jira/targets/{id}?userId={uid}` | Jira 대상 삭제 | Query: `userId` | `204 No Content` |
| `GET` | `/api/projects/{pid}/jira/links?userId={uid}` | 프로젝트 전체 개발이슈-Jira 링크 목록 | Query: `userId` | `List<IssueLinkResponse>` |
| `GET` | `/api/projects/{pid}/jira/requirements/{reqId}/links?userId={uid}` | 특정 요구사항의 Jira 링크 목록 | Query: `userId` | `List<IssueLinkResponse>` |
| `POST` | `/api/projects/{pid}/jira/requirements/{reqId}/open-all` | 요구사항의 모든 이슈 Jira 일괄 생성/연결 | `{ userId, targetId }` | `List<IssueLinkResponse>` |
| `POST` | `/api/projects/{pid}/jira/requirements/{reqId}/issues/{issueId}/open` | 개별 개발이슈 Jira 생성/연결 | `{ userId, targetId }` | `IssueLinkResponse` |
| `POST` | `/api/projects/{pid}/jira/requirements/{reqId}/issues/{issueId}/sync` | Jira 원격 이슈 상태·본문 Diff 동기화 조회 | `{ userId, targetId }` | `SyncResult` (`remoteStatus`, `diffLines[]`) |
| `POST` | `/api/projects/{pid}/jira/requirements/{reqId}/issues/{issueId}/push` | ReqOps 최신 본문을 Jira로 덮어쓰기 반영 | `{ userId, targetId }` | `IssueLinkResponse` |
| `POST` | `/api/projects/{pid}/jira/requirements/{reqId}/issues/{issueId}/confirm` | Jira 확정(라벨/상태 전환 + 선택적 본문 동기화) | `{ userId, targetId, syncDescription }` | `PushConfirmResponse` |
| `POST` | `http://localhost:3000/api/jira-test/connect` *(Next.js Bridge)* | 사내 Jira 연결 테스트 및 이슈 타입 목록 조회 | `{ baseUrl, pat, projectKey }` | `{ ok, projectName, issueTypes[] }` |
| `POST` | `http://localhost:3000/api/jira-test/fields` *(Next.js Bridge)* | 이슈 타입별 커스텀 필드 메타 조회 | `{ baseUrl, pat, projectKey, issueTypeId }` | `{ fields[] }` |
| `POST` | `http://localhost:3000/api/jira-test/issue` *(Next.js Bridge)* | **사내 Jira 실제 이슈 발행 + 커스텀 필드 매핑 + PNG 다이어그램 첨부** | `{ baseUrl, pat, projectKey, issueTypeId, summary, description, customFields?, attachments? }` | `{ ok, key, url, warnings? }` |

---

## 2. Agent AI가 따라야 할 대표 업무 워크플로우 (호출 순서)

### 워크플로우 A: 신규 요구사항 등록 → AI 누락 검토
1. `POST /api/login` → 본인 `userId` 확보 *(이미 알고 있으면 생략)*
2. `GET /api/projects?userId={uid}` → 대상 `projectId` 확인 *(없으면 `POST /api/projects`)*
3. `POST /api/projects/{pid}/requirements` (`{ userId, title, content }`) → `id`, `reqKey(REQ-01)` 생성
4. `GET /api/projects/{pid}/requirements/{reqId}?userId={uid}` 를 **1~2초 간격으로 폴링** → `reviewContext != null`이 되면 완료
5. `findings[]`의 누락·모호성·상충 항목을 사용자에게 요약 보고 *(특히 `needsInput: true` 안전 기준값은 절대 임의로 채우지 말고 사용자에게 확인)*

### 워크플로우 B: 검토 완료 → 고객 합의 → 확정 → 이슈 분할 → 선택 산출물 생성
1. `POST /api/projects/{pid}/requirements/{reqId}/complete-review` → 검토 완료 마킹
2. *(본문이 등록 원문과 달라졌다면)* `POST /api/projects/{pid}/requirements/{reqId}/consensus` → `consensus.id` 획득
3. `POST /api/projects/{pid}/requirements/{reqId}/confirm` → 요구사항 확정 (`v1.0.0`)
4. `POST /api/projects/{pid}/requirements/{reqId}/issues/split-preview` → 이슈 분할 후보 확인 후 사용자 승인
5. `POST /api/projects/{pid}/requirements/{reqId}/issues` (`artifactTypes: ["voc","detail-design"]` 등 필요한 것만 선택 가능) → 이슈 확정 + 산출물 비동기 생성 시작
6. `GET /api/v2/projects/{pid}/requirements/{reqId}/bundle?userId={uid}` → `generation.id` 확인 후 `GET /api/v2/jobs/{jobId}` 폴링 (`pending == 0` 될 때까지)
7. `GET /api/projects/{pid}/requirements/{reqId}/issues/{issueKey}/artifacts/{type}?userId={uid}` → 생성된 산출물 조회

### 워크플로우 C: 확정 요구사항·상세설계 불러와 소스코드 구현 → Jira 반영
1. `GET /api/projects/{pid}/requirements/{reqId}?userId={uid}` → 확정 요구사항 전문 조회
2. `GET /api/v2/projects/{pid}/requirements/{reqId}/bundle?userId={uid}` → 개발 이슈 및 산출물 목록 조회
3. `GET /api/projects/{pid}/requirements/{reqId}/issues/{issueKey}/artifacts/detail-design?userId={uid}` (및 `functional`) → 상세설계·시나리오 조회
4. 로컬 소스코드 구현 & 테스트 수행
5. 사용자 확인 후 Jira API(`push` / `confirm` 또는 `jira-test/issue`)로 티켓 생성·업데이트
