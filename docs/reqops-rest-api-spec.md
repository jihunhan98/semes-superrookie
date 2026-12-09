# ReqOps REST API 상세 명세서 (OpenAPI-Grade · Agent AI 글로벌 스킬 생성용)

> **문서 목적**: 사내 Agent AI가 이 문서 하나만 읽고 **데이터 타입·필수 여부·길이 제약·Enum 값·정확한 JSON 예시·호출 순서·에러 처리**까지 오차 없이 ReqOps 글로벌 스킬을 생성할 수 있도록 백엔드 Java DTO/Controller/Entity 소스를 전수 반영한 완전 명세서입니다.

---

## 0. 접속 · 인코딩 · 에러 규약 (스킬 생성 시 최우선 준수)

### 0-1. 서버 주소
- **Backend REST API**: `http://localhost:8080` *(환경변수 `REQOPS_BASE_URL` 사용 권장)*
- **Next.js Jira Bridge API**: `http://localhost:3000` *(환경변수 `REQOPS_WEB_URL` 사용 권장 — 사내 Jira 커스텀 필드 매핑·발행 전용)*

### 0-2. 공통 헤더 & 타입 규약
- **Content-Type**: `application/json; charset=utf-8` *(첨부파일 업로드만 `multipart/form-data`)*
- **타입 표기**:
  - `int64`: JSON 숫자 (`1`, **문자열 `"1"` 금지**)
  - `string`: UTF-8 문자열
  - `boolean`: JSON 불리언 (`true` / `false`)
  - `date`: `"yyyy-MM-dd"` 형식 문자열 (예: `"2026-12-09"`)
  - `nullable`: `null` 또는 필드 생략 가능
- **보안 규칙**: `password`, Jira `token`(PAT)은 스킬 파일에 절대 하드코딩하지 말고 환경변수(`REQOPS_EMP_NO`, `REQOPS_PASSWORD`, `JIRA_PAT`) 또는 실행 시 입력으로만 전달.

### 0-3. Windows PowerShell 호출 시 한글·JSON 깨짐 방지 (필수!)
Windows PowerShell에서 `Invoke-RestMethod -Body $json`을 그대로 쓰면 기본 인코딩(CP949/ISO-8859-1) 때문에 한글이 깨지거나 JSON 오류가 발생합니다. **반드시 아래 둘 중 하나**를 사용하세요:

```powershell
# 방법 1 (PowerShell 네이티브 — 반드시 UTF-8 바이트 배열로 변환)
$body = @{
  userId  = [long]1
  title   = "알람 해제 후 태스크 재할당"
  content = "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다."
} | ConvertTo-Json -Depth 10 -Compress

Invoke-RestMethod -Method Post `
  -Uri "$env:REQOPS_BASE_URL/api/projects/1/requirements" `
  -ContentType "application/json; charset=utf-8" `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

```python
# 방법 2 (Python 3 표준 라이브러리 — 한글/긴 본문/줄바꿈 가장 안전)
import json, urllib.request
payload = {"userId": 1, "title": "제목", "content": "본문"}
req = urllib.request.Request(
    "http://localhost:8080/api/projects/1/requirements",
    data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    headers={"Content-Type": "application/json; charset=utf-8"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=60) as r:
    print(r.read().decode("utf-8"))
```

### 0-4. 공통 HTTP 상태 코드 & 에러 응답 형식
모든 에러 응답은 JSON `{"message": "<한국어 원인 설명>"}` 형식으로 반환됩니다.

| HTTP 코드 | 의미 | 자주 발생하는 원인 & 해결법 |
|---|---|---|
| `400 Bad Request` | 유효성/형식 오류 | 필수 필드 누락(`@NotNull`/`@NotBlank`), 타입 불일치(`userId`에 문자열 전달), 날짜 형식 오류(`yyyy-MM-dd` 위반), JSON 구문 오류 |
| `401 Unauthorized` | 로그인 실패 | `empNo` 또는 `password` 불일치 |
| `403 Forbidden` | 권한 없음 | `userId`가 해당 `projectId`의 멤버가 아님 → 먼저 `POST /api/projects` 또는 `POST /api/projects/join` 필요 |
| `404 Not Found` | 대상 없음 | `projectId`, `requirementId`, `issueKey`, `artifactType` slug 오타 |
| `409 Conflict` | 업무 상태 충돌 | `reqKey` 중복, `inputHash` 불일치(재검토 필요), 미확정 요구사항에 이슈 분할 시도, 본문 변경 후 `consensus` 없이 `confirm` 시도, 본문에 `⟦...⟧` 미입력 마커 잔존 |
| `413 Payload Too Large` | 파일 초과 | 첨부파일 10MB 초과 |
| `500 Internal Server Error` | 서버 내부 오류 | `message`에 `(오류 코드: xxxxxxxx)` 포함 → 백엔드 콘솔 로그에서 해당 코드로 확인. *(파라미터 누락·타입 오타·없는 경로는 이제 `400/404/405`로 정확히 반환됩니다.)* |

---

## ★ 1. Agent AI 필수 표준 시퀀스 (원스톱 Facade API + Saga 자동 롤백)

> **스킬 생성 지침 (최우선!)**: Agent AI는 기존 웹 UI용 12단계 미세 API 대신, 아래 **`/api/agent/*` 원스톱 3단계 시퀀스**를 기본 경로로 사용해야 합니다.  
> `inputHash` · `consensusId` · `revision` · 비동기 `AiJob` 폴링을 백엔드가 내부에서 자동 처리하며, 중간 실패 시 **Saga 보상 롤백**으로 DB와 이미 생성된 Jira 티켓을 흔적 없이 원복합니다.

### 데이터 연결 흐름 한눈에 보기 (Return → Next Request 바인딩)
```text
[Step 0] POST /api/login                ──▶ res0.id          (= userId, int64)
         GET  /api/projects?userId=..   ──▶ proj.id          (= projectId, int64)
   │
   ▼
[Step 1] POST /api/agent/projects/{projectId}/requirements/register
         (userId + title + content)
         ──▶ res1.requirementId (int64), res1.reqKey ("REQ-01"), res1.findings[]
         ★ 폴링 불필요! 동기 AI 분석 결과 즉시 반환. 실패 시 rollbackOnFailure=true로 자동 삭제.
   │  (사용자에게 res1.findings 요약 보고 → 수정안 및 안전 기준값 확인)
   ▼
[Step 2] POST /api/agent/projects/{projectId}/requirements/{res1.requirementId}/deliver
         (userId + revisedContent + consensus + artifactTypes + rollbackOnFailure)
         ──▶ res2.version ("v1.0.0"), res2.issues[], res2.artifacts[]
         ★ 검토완료 + 합의 + 확정 + 이슈분할 + 선택 산출물 생성을 1회 호출로 완료!
   │  (사용자에게 생성된 이슈·산출물 보고 → Jira 발행 승인 요청)
   ▼
[Step 3] POST /api/agent/projects/{projectId}/requirements/{res1.requirementId}/publish-jira
         ① 먼저 dryRun=true 로 발행 예정 목록 미리보기 보고
         ② 사용자 승인 후 dryRun=false, rollbackOnFailure=true 로 실제 발행
         ──▶ res3.items[].jiraIssueKey ("VCS-421" 등)
         ★ 중간 실패 시 이미 생성한 Jira 티켓 자동 삭제/취소(보상 롤백)!
            rollbackRequirementOnFailure=true 주면 ReqOps DB 요구사항까지 전체 원복!
   │
   ▼ (실패 또는 사용자 취소 시 수동 원복)
[Rollback] POST /api/agent/projects/{projectId}/requirements/{res1.requirementId}/rollback
         ──▶ ReqOps DB 하위 26개 테이블 + 지정 Jira 티켓 일괄 삭제!
```

### Step 0. 서버 상태 확인 & `userId` / `projectId` 확보
- **`GET /api/agent/health`** → `{"status":"UP","db":"UP","ai":"UP"}`
- **`POST /api/login`** (`{"empNo":"...","password":"..."}`) → **`userId = res.id`** (`int64`)
- **`GET /api/projects?userId={userId}`** → **`projectId = res[i].id`** (`int64`, 없으면 `POST /api/projects`)

### Step 1. `POST /api/agent/projects/{projectId}/requirements/register` — 등록 + 동기 AI 분석
- **Path**: `projectId` (`int64`, Step 0에서 획득)
- **Request Body**:
  | 필드 | 타입 | 필수 | 기본값 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | — | Step 0 `login.id` (정수) |
  | `reqKey` | `string` | 선택 | `null` | 생략 시 `REQ-01, 02...` 서버 자동 부여 |
  | `title` | `string` | 선택 | `reqKey` | 요구사항 제목 (max 200) |
  | `content` | `string` | **필수** | — | 요구사항 본문 전문 |
  | `requesterDept` / `requesterName` | `string` | 선택 | `null` | 요청 부서 / 요청자 |
  | `skipAi` | `boolean` | 선택 | `false` | `true`면 AI 분석 건너뜀 |
  | `requireAiSuccess` | `boolean` | 선택 | `false` | `true`면 AI 분석 `FAILED`/`unavailable` 시 예외 발생 |
  | `rollbackOnFailure` | `boolean` | 선택 | `true` | 등록 후 AI 분석 실패 시 생성된 요구사항 자동 롤백 삭제 |
- **Request Example**:
  ```json
  {
    "userId": 1,
    "title": "알람 해제 후 태스크 재할당",
    "content": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다.\n서버는 MES 응답이 없으면 재시도한다.",
    "rollbackOnFailure": true
  }
  ```
- **Response (`201 Created`)**:
  ```json
  {
    "ok": true,
    "requirementId": 12,
    "projectId": 1,
    "reqKey": "REQ-01",
    "title": "알람 해제 후 태스크 재할당",
    "state": "RECEIVED",
    "aiEngine": "internal",
    "reviewStatus": "COMPLETE",
    "inputHash": "a1b2c3...",
    "reviewWarnings": [],
    "findingCount": 2,
    "findings": [
      {
        "id": 101, "findingType": "예외 처리 누락", "severity": "ADVISORY",
        "targetSpan": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다.",
        "reason": "SOC 20% 미만일 때 기존 태스크 처리가 누락되었습니다.",
        "proposals": [{ "label": "안전 기준 입력 필요: ...", "operation": "REPLACE", "after": "...⟦안전 기준값: 입력 필요⟧...", "needsInput": true }]
      }
    ],
    "nextStep": "검출된 2건의 누락·모호성을 사용자에게 요약 보고하고..."
  }
  ```
- **다음 단계로 넘길 값**: **`res1.requirementId`** (`12` — 문자열 `"REQ-01"`이 아니라 정수 `12`!)

### Step 2. `POST /api/agent/projects/{projectId}/requirements/{requirementId}/deliver` — 확정 + 이슈 분할 + 선택 산출물 1방 생성
- **Path**: `projectId` (`int64`), `requirementId` (`int64`, **Step 1의 `res1.requirementId`**)
- **Request Body**:
  | 필드 | 타입 | 필수 | 기본값 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | — | Step 0 `login.id` |
  | `revisedContent` | `string` | 선택 | 원문 유지 | 누락 반영 최종 본문 (**`⟦...⟧` 마커가 남아있으면 `409` 거부**) |
  | `analyzeReason` | `string` | 선택 | `null` | 수정 사유 |
  | `consensus` | `object` | 선택 | 자동 기본값 | `{ "method": "화상회의", "customerContact": "김담당", "agreedOn": "2026-12-09", "note": "합의 내용" }` (`revisedContent`가 변경된 경우 기록) |
  | `versionTitle` | `string` | 선택 | `"최초 확정"` | 버전 이력 제목 (max 200) |
  | `issues` | `array` | 선택 | **AI 자동 분할** | 직접 이슈를 지정할 때만 전달 (`[{ title, quote }]`). 생략하면 서버가 AI 분할 초안으로 자동 구성 |
  | `artifactTypes` | `string[]` | 선택 | 4종 전체 | 원하는 산출물만 지정 가능: `["voc", "functional", "nonfunctional", "detail-design"]` |
  | `generateArtifacts` | `boolean` | 선택 | `true` | `true`면 선택 산출물을 동기 생성해 응답에 바로 포함 |
  | `rollbackOnFailure` | `boolean` | 선택 | `false` | `true`면 중간 실패 시 해당 요구사항 전체를 Saga 보상 롤백 |
- **Request Example**:
  ```json
  {
    "userId": 1,
    "revisedContent": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당하고, 20% 미만이면 기존 태스크를 취소한다.\n서버는 MES 응답이 5초 이내 없으면 최대 3회 재시도한다.",
    "consensus": { "method": "화상회의", "customerContact": "SEMES 김책임", "agreedOn": "2026-12-09", "note": "SOC 20% 미만 취소 및 5초/3회 재시도 합의" },
    "versionTitle": "SOC 미만 처리 및 MES 타임아웃 확정",
    "artifactTypes": ["voc", "detail-design"],
    "generateArtifacts": true,
    "rollbackOnFailure": true
  }
  ```
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true, "requirementId": 12, "projectId": 1, "reqKey": "REQ-01",
    "title": "알람 해제 후 태스크 재할당", "version": "v1.0.0", "state": "CONFIRMED",
    "issues": [{ "id": 201, "displayId": "DEV-000201", "issueKey": "I-xxxx", "title": "...", "quote": "..." }],
    "artifacts": [
      { "issueId": 201, "issueKey": "I-xxxx", "issueDisplayId": "DEV-000201", "type": "voc", "state": "DRAFT", "content": { ... } },
      { "issueId": 201, "issueKey": "I-xxxx", "issueDisplayId": "DEV-000201", "type": "detail-design", "state": "DRAFT", "content": { ... } }
    ],
    "warnings": [],
    "nextStep": "확정(v1.0.0), 개발이슈 1건, 산출물 2건이 준비되었습니다..."
  }
  ```

### Step 3. `POST /api/agent/projects/{projectId}/requirements/{requirementId}/publish-jira` — 헤드리스 Jira 발행 + 자동 보상 롤백
- **Path**: `projectId` (`int64`), `requirementId` (`int64`, **Step 1의 `res1.requirementId`**)
- **Request Body**:
  | 필드 | 타입 | 필수 | 기본값 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | — | 사용자 ID |
  | `jira` | `object` | **필수** | — | `{ baseUrl, authType("pat"|"basic"), token, username?, password?, projectKey, defaultIssueTypeId, issueTypeByKind?: { "dev-issue":"...", "voc":"...", "detail-design":"..." }, extraFields?: {} }` |
  | `includeKinds` | `string[]` | 선택 | 전체 | 발행할 종류 필터: `["dev-issue", "voc", "functional", "nonfunctional", "detail-design"]` |
  | `dryRun` | `boolean` | 선택 | `false` | **`true`로 먼저 호출해 발행 예정 목록을 사용자에게 보여준 뒤, 승인받으면 `false`로 실행!** |
  | `rollbackOnFailure` | `boolean` | 선택 | `true` | `true`면 N번째 Jira 생성 실패 시 1~(N-1)번째 이미 생성된 Jira 티켓을 자동 `DELETE`(권한 없으면 `[ReqOps-Rollback]` 라벨+취소 코멘트) 보상 롤백 |
  | `rollbackRequirementOnFailure` | `boolean` | 선택 | `false` | `true`면 Jira 실패 시 ReqOps DB의 요구사항+이슈+산출물까지 통째로 전체 롤백 |
  | `reqopsWebBaseUrl` | `string` | 선택 | `null` | Jira 본문 하단에 첨부할 ReqOps 링크 베이스 URL (예: `"http://localhost:3000"`) |
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true, "dryRun": false, "requirementId": 12, "reqKey": "REQ-01",
    "items": [{ "kind": "dev-issue", "issueId": 201, "issueDisplayId": "DEV-000201", "summary": "[REQ-01][DEV-000201] ...", "jiraIssueKey": "VCS-421", "jiraUrl": "https://jira.../browse/VCS-421", "created": true }],
    "rolledBack": false, "compensatedJiraKeys": [], "requirementRolledBack": false, "warnings": [], "error": null
  }
  ```

### Step 4. `POST /api/agent/projects/{projectId}/requirements/{requirementId}/rollback` — 명시적 전체 보상 롤백
- **용도**: 어느 단계에서든 실패하거나 사용자가 "방금 작업 전부 취소/롤백해줘"라고 지시할 때 호출. ReqOps DB 26개 하위 테이블 + 지정한 외부 Jira 이슈를 한 번에 정리합니다.
- **Request Body**: `{ "userId": 1, "jira": { ...선택... }, "jiraIssueKeys": ["VCS-421"] }` *(DB만 롤백할 때는 `DELETE .../rollback?userId=1` 도 가능)*
- **Response (`200 OK`)**: `{ "ok": true, "requirementId": 12, "deletedRows": { "requirements": 1, "dev_issues": 1, "dev_issue_artifacts": 2 }, "compensatedJiraKeys": ["VCS-421"], "warnings": [] }`

### Step 5. `GET /api/agent/projects/{projectId}/requirements/{requirementId}/context?userId={userId}` — 코드 구현용 통합 컨텍스트 1회 조회
- **용도**: Agent AI가 소스코드 구현을 위해 요구사항·개발이슈·산출물 4종(상세설계 Mermaid 포함)·Jira 링크를 **단 1회 호출**로 전부 가져올 때 사용.
- **Response (`200 OK`)**: `{ "requirement": DetailResponse, "issues": IssueResponse[], "artifacts": DeliverArtifactItem[], "jiraLinks": IssueLinkResponse[] }`

---

## 2. 공통 Enum 정의 (하위 미세 API 레퍼런스)

| Enum 이름 | 허용값 (정확히 대소문자 일치) | 설명 |
|---|---|---|
| `ReqState` | `RECEIVED`, `IN_REVIEW`, `PENDING_CONSENSUS`, `CONFIRMED`, `REVISING`, `ON_HOLD` | 요구사항 상태 (접수 / 검토중 / 고객 합의 대기 / 확정 / 변경중 / 보류) |
| `ArtifactType` (URI slug) | `voc`, `functional`, `nonfunctional`, `detail-design` | 산출물 4종 URI 경로 및 `artifactTypes[]` 값 |
| `FindingType` | `수치·판단 기준 불명확`, `수행 주체 불명확`, `동작 조건 불명확`, `예외 처리 누락`, `기존 요구사항과 상충` | AI 검출 유형 5종 |
| `ProposalOperation` | `REPLACE`, `INSERT_BEFORE`, `INSERT_AFTER`, `DELETE` | AI 제안 편집 연산 |
| `ProposalDecision.action` | `APPLY`, `EDIT`, `EXCLUDE` | `/complete-review`에서 각 finding에 대한 결정 |
| `DecisionRequest.action` | `KEEP`, `APPLY`, `UNDO` | `/findings/{findingId}/decision` 단건 결정 |
| `TermReview.status` | `CONFIRMED`, `DISMISSED` | 용어사전 승인/제외 |
| `ConsensusRequest.method` | 자유 문자열 ≤ 40자 (권장: `"대면 미팅"`, `"유선"`, `"메일"`, `"화상회의"`) | 고객 합의 방법 |
| `JiraAuthType` | `"pat"`, `"basic"` | Next.js Jira Bridge 인증 방식 |

---

## 2. 인증 API (`AuthController`)

### 2-1. `POST /api/signup` — 회원가입
- **Request Body** (`application/json`):
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `empNo` | `string` | 필수 | `@NotBlank` | 사번 (고유값, 중복 시 `409`) |
  | `name` | `string` | 필수 | `@NotBlank` | 이름 |
  | `dept` | `string` | 선택 | nullable | 부서명 |
  | `password` | `string` | 필수 | `@NotBlank` | 비밀번호 |
- **Response (`201 Created` / `200 OK`)**:
  ```json
  { "id": 1, "empNo": "E1001", "name": "홍길동", "dept": "SW개발팀" }
  ```

### 2-2. `POST /api/login` — 로그인 (`userId` 획득)
- **Request Body**:
  | 필드 | 타입 | 필수 | 제약 |
  |---|---|---|---|
  | `empNo` | `string` | 필수 | `@NotBlank` |
  | `password` | `string` | 필수 | `@NotBlank` |
- **Response (`200 OK`)**: `{ "id": 1, "empNo": "E1001", "name": "홍길동", "dept": "SW개발팀" }`
  - 이후 모든 API의 `userId`에 이 `id`(`int64`)를 사용.

---

## 3. 프로젝트 API (`ProjectController`)

### 3-1. `POST /api/projects` — 프로젝트 생성
- **Request Body**:
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | 필수 | `@NotNull` | 생성자 ID (자동으로 `OWNER` 멤버 등록) |
  | `name` | `string` | 필수 | `@NotBlank` | 프로젝트명 (예: `"VCS-AMR"`) |
  | `customer` | `string` | 선택 | nullable | 고객사명 |
  | `description` | `string` | 선택 | nullable | 프로젝트 설명 (AI 용어 추출 문맥에 사용) |
- **Request Example**:
  ```json
  { "userId": 1, "name": "VCS-AMR", "customer": "SEMES", "description": "반도체 반송제어 시스템" }
  ```
- **Response (`201 Created`)** — `ProjectDetailResponse`:
  ```json
  {
    "id": 1,
    "name": "VCS-AMR",
    "customer": "SEMES",
    "description": "반도체 반송제어 시스템",
    "role": "OWNER",
    "token": "abc123...",
    "members": [{ "userId": 1, "name": "홍길동", "empNo": "E1001", "dept": "SW개발팀", "role": "OWNER" }]
  }
  ```

### 3-2. `GET /api/projects?userId={userId}` — 내 프로젝트 목록 조회
- **Query**: `userId` (`int64`, 필수)
- **Response (`200 OK`)**: `Array<{ id: int64, name: string, customer: string|null, description: string|null, role: string, memberCount: int32 }>`

### 3-3. `POST /api/projects/join` — 초대 토큰으로 참여
- **Request Body**: `{ "userId": int64(필수), "token": string(필수, @NotBlank) }`
- **Response (`200 OK`)**: `ProjectSummaryResponse`

### 3-4. `GET /api/projects/{id}?userId={userId}` — 프로젝트 상세 조회
- **Path**: `id` (`int64`), **Query**: `userId` (`int64`, 필수)
- **Response (`200 OK`)**: `ProjectDetailResponse`

### 3-5. `PATCH /api/projects/{id}` — 프로젝트 수정
- **Request Body**: `{ "userId": int64(필수), "name": string(필수), "customer": string|null, "description": string|null }`
- **Response (`200 OK`)**: `ProjectDetailResponse`

### 3-6. `POST /api/projects/{id}/token/reissue?userId={userId}` — 초대 토큰 재발급
- **Response (`200 OK`)**: `{ "token": string }`

---

## 4. 요구사항 관리 & AI 검토 API (`RequirementController`)

### 4-1. `POST /api/projects/{projectId}/requirements` — 요구사항 최초 등록 ★
- **동작**: 요구사항을 저장하고, **비동기 AI 초기 검토 작업(`AiJob`)을 큐에 등록**한 뒤 즉시 `201 Created`를 반환합니다. `reviewContext`는 초기 응답 시 `null`이며, 1~2초 간격으로 `4-4. GET /{requirementId}`를 폴링해 `reviewContext != null`이 될 때까지 기다려야 AI 분석 결과를 얻습니다.
- **Path**: `projectId` (`int64`, 필수 — 실제 존재하는 프로젝트 ID)
- **Request Body** (`CreateRequest`):
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | `@NotNull`, 해당 프로젝트 멤버여야 함 | 등록자 ID (정수!) |
  | `reqKey` | `string` | 선택 | nullable, max 50자 | **생략 또는 `null` 권장** → 서버가 `REQ-01`, `REQ-02` 자동 부여. 직접 입력 시 프로젝트 내 고유해야 함(중복 `409`) |
  | `title` | `string` | 선택 | nullable, max 200자 | 요구사항 제목 (생략 시 `reqKey`로 자동 설정) |
  | `content` | `string` | **필수** | `@NotBlank`, CLOB | 요구사항 본문 전문 |
  | `requesterDept` | `string` | 선택 | nullable, max 100자 | 요청 부서 |
  | `requesterName` | `string` | 선택 | nullable, max 50자 | 요청자 이름 |
- **Request Example (권장 최소 형태)**:
  ```json
  {
    "userId": 1,
    "title": "알람 해제 후 태스크 재할당",
    "content": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다.\n서버는 MES 응답이 없으면 재시도한다.",
    "requesterDept": "반송제어그룹",
    "requesterName": "김담당"
  }
  ```
- **Response (`201 Created`)** — `DetailResponse`:
  ```json
  {
    "id": 12,
    "projectId": 1,
    "reqKey": "REQ-01",
    "title": "알람 해제 후 태스크 재할당",
    "content": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다.\n서버는 MES 응답이 없으면 재시도한다.",
    "requesterDept": "반송제어그룹",
    "requesterName": "김담당",
    "state": "RECEIVED",
    "stateLabel": "접수",
    "version": null,
    "assigneeId": 1,
    "assigneeName": "홍길동",
    "aiDraftContent": "...",
    "aiEngine": "unavailable",
    "reviewContext": null,
    "findings": [],
    "consensus": null,
    "canConfirm": false,
    "nextVersion": "v1.0.0",
    "versions": [],
    "createdAt": "2026-12-09 10:00",
    "updatedAt": "2026-12-09 10:00",
    "workflow": { "step": 1, "label": "...", "bundleState": null, "issueCount": 0, "artifactCount": 0, "expectedArtifactCount": 0 }
  }
  ```

### 4-2. `GET /api/projects/{projectId}/requirements?userId={userId}` — 요구사항 목록 조회
- **Query**: `userId` (`int64`, 필수)
- **Response (`200 OK`)**: `Array<SummaryResponse>`:
  `{ id: int64, reqKey: string, title: string, content: string, state: ReqState, stateLabel: string, version: string|null, assigneeId: int64|null, assigneeName: string|null, findingCount: int32, updatedAt: string, workflow: Progress }`

### 4-3. `GET /api/projects/{projectId}/requirements/assignees?userId={userId}` — 담당자 후보 조회
- **Response (`200 OK`)**: `Array<{ id: int64, name: string, empNo: string, dept: string|null }>`

### 4-4. `GET /api/projects/{projectId}/requirements/{requirementId}?userId={userId}` — 요구사항 상세 + AI 검토 결과 조회 ★
- **용도**: 등록 직후 AI 검토 완료 대기 폴링 (`reviewContext != null`이 되면 완료).
- **Response (`200 OK`)**: `DetailResponse`
  - `reviewContext` 객체:
    ```json
    {
      "inputHash": "sha256hex...",
      "existingHash": "sha256hex...",
      "status": "COMPLETE | PARTIAL | FAILED | RULE_ONLY | USER_REVIEWED",
      "comparedCount": 3,
      "totalCount": 3,
      "glossaryHash": "sha256hex...",
      "newTermCount": 1,
      "reviewWarnings": []
    }
    ```
  - `findings[]` 원소 (`FindingResponse`):
    ```json
    {
      "id": 101,
      "findingType": "예외 처리 누락",
      "targetSpan": "원문 구절 그대로",
      "reason": "누락·모호성 사유",
      "suggestion": "보완 제안 안내",
      "conflictReqKey": "REQ-01 또는 null",
      "severity": "ADVISORY | BLOCKING",
      "resolutionState": "OPEN | KEPT | RESOLVED | ACCEPTED_WITH_REASON",
      "proposals": [
        {
          "label": "안전 기준 입력 필요: SOC 미만 처리 추가",
          "operation": "REPLACE | INSERT_BEFORE | INSERT_AFTER | DELETE",
          "before": "원문 구절",
          "after": "수정안 문장 (안전값은 ⟦안전 기준값: 입력 필요⟧ 포함)",
          "start": 0,
          "end": 37,
          "needsInput": true
        }
      ],
      "interpretations": "개발자 A/B 해석 차이",
      "conflictQuote": "상충 시 기존 원문 인용 또는 null",
      "spanStart": 0,
      "spanEnd": 37
    }
    ```

### 4-5. `POST /api/projects/{projectId}/requirements/{requirementId}/diff-analyze` — 본문 수정 후 AI 재검토 (동기)
- **Request Body** (`DiffAnalyzeRequest`):
  | 필드 | 타입 | 필수 | 설명 |
  |---|---|---|---|
  | `userId` | `int64` | **필수** | 요청자 ID |
  | `content` | `string` | **필수** | 수정 중인 전체 본문 (`@NotBlank`) |
  | `reason` | `string` | 선택 | 수정 사유 또는 AI에게 전달할 참고 질문 (nullable) |
- **Response (`200 OK`)**: `DetailResponse` (갱신된 `reviewContext`, `findings[]`)

### 4-6. `POST /api/projects/{projectId}/requirements/{requirementId}/findings/{findingId}/decision` — 개별 검토 항목 결정
- **Request Body** (`DecisionRequest`):
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | `@NotNull` | 사용자 ID |
  | `action` | `string` | **필수** | `"KEEP"` \| `"APPLY"` \| `"UNDO"` | 결정 유형 |
  | `content` | `string` | **필수** | `@NotBlank` | 적용 전 현재 본문 |
  | `reason` | `string` | 선택 | max 1000자 | 결정 사유 |
  | `proposalIndex` | `int32` | 조건부 | `APPLY`/`UNDO` 시 필수 (`0`-based) | 선택한 `proposals[]` 인덱스 |
  | `start` | `int32` | 조건부 | `APPLY`/`UNDO` 시 필수 (UTF-16 offset) | 교체 시작 위치 |
  | `end` | `int32` | 조건부 | `APPLY`/`UNDO` 시 필수 (UTF-16 offset) | 교체 끝 위치 |
  | `resultContent` | `string` | 조건부 | `APPLY`/`UNDO` 시 필수 | 제안 적용 후 기대 본문 |
- **Response (`200 OK`)**: `DetailResponse`

### 4-7. `POST /api/projects/{projectId}/requirements/{requirementId}/complete-review` — 전체 AI 검토 완료 마킹 ★
- **전제조건**: `reviewContext.status`가 `FAILED`/`PARTIAL`이 아니어야 하며, `inputHash`가 최신 `detail.reviewContext.inputHash`와 일치해야 함.
- **Request Body** (`CompleteReviewRequest`):
  | 필드 | 타입 | 필수 | 설명 |
  |---|---|---|---|
  | `userId` | `int64` | **필수** | 사용자 ID |
  | `inputHash` | `string` | **필수** | `detail.reviewContext.inputHash` 값 그대로 복사 |
  | `content` | `string` | **필수** | 검토 완료된 최종 본문 |
  | `manualContent` | `boolean` | **필수** | 본문을 직접 자유 수정했으면 `true`, 제안 조합이면 `false` *(Agent가 본문을 직접 수정해 넘길 때는 `true` 권장)* |
  | `decisions` | `array` | **필수** | 현재 `OPEN`/`KEPT` 상태인 모든 `findingId` 각각에 대한 결정 배열 (0건이면 `[]`) |
- **`decisions[]` 원소 (`ProposalDecision`)**:
  | 필드 | 타입 | 필수 | 제약 |
  |---|---|---|---|
  | `findingId` | `int64` | **필수** | finding의 `id` |
  | `action` | `string` | **필수** | `"APPLY"` \| `"EDIT"` \| `"EXCLUDE"` |
  | `proposalIndex` | `int32` | 선택 | `action="APPLY"`일 때 선택 인덱스 (기본 `0`) |
  | `replacement` | `string` | 선택 | `action="EDIT"`일 때 대체 문장 (max 12000자) |
  | `reason` | `string` | 선택 | max 1000자 |
- **Request Example (모든 finding을 직접 수정/반영 후 검토 완료)**:
  ```json
  {
    "userId": 1,
    "inputHash": "a1b2c3...",
    "content": "수정 완료된 최종 요구사항 본문",
    "manualContent": true,
    "decisions": [
      { "findingId": 101, "action": "EXCLUDE", "reason": "본문에 직접 반영함" }
    ]
  }
  ```
- **Response (`200 OK`)**: `DetailResponse` (`reviewContext.status = "USER_REVIEWED"`)

### 4-8. `POST /api/projects/{projectId}/requirements/{requirementId}/consensus` — 고객 합의 기록
- **필요 시점**: 등록 원문(또는 직전 확정본) 대비 본문이 **변경된 경우에만** `confirm` 직전 필수. 원문 그대로 확정할 때는 생략 가능.
- **Request Body** (`ConsensusRequest`):
  | 필드 | 타입 | 필수 | 제약 |
  |---|---|---|---|
  | `userId` | `int64` | **필수** | `@NotNull` |
  | `method` | `string` | **필수** | `@NotBlank`, max 40자 (`"대면 미팅"`, `"유선"`, `"메일"`, `"화상회의"`) |
  | `customerContact` | `string` | **필수** | `@NotBlank`, max 100자 (예: `"SEMES 김책임"`) |
  | `agreedOn` | `date` | **필수** | `"yyyy-MM-dd"` (예: `"2026-12-09"`) |
  | `note` | `string` | 선택 | max 2000자, 합의 요약 내용 |
  | `agreedContent` | `string` | **필수** | `@NotBlank`, 이후 `/confirm`에 보낼 `content`와 줄바꿈 정규화 기준 완전 일치해야 함 |
- **Response (`200 OK`)**: `DetailResponse` (`consensus.id` 반환)

### 4-9. `POST /api/projects/{projectId}/requirements/{requirementId}/confirm` — 요구사항 최종 확정 ★
- **전제조건**:
  1. `content`에 `⟦` 또는 `⟧` 미입력 마커가 없어야 함 (`409`)
  2. `content`의 해시가 최신 `reviewContext.inputHash`와 일치해야 함 (즉, 현재 본문으로 `complete-review` 또는 분석 완료 상태여야 함, 불일치 시 `409`)
  3. 본문이 변경되었다면 해당 본문으로 기록된 미사용 `consensusId`가 필요 (`409`)
- **Request Body** (`ConfirmRequest`):
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | `@NotNull` | 확정자 ID |
  | `content` | `string` | **필수** | `@NotBlank` | 최종 확정 본문 |
  | `title` | `string` | 선택 | max 200자 | 버전 이력 제목 (생략 시 `"최초 확정"` 또는 `"등록 본문 그대로 확정"`) |
  | `consensusId` | `int64` | 조건부 | 본문 변경 시 필수 | `4-8` 응답의 `consensus.id` |
- **Response (`200 OK`)**: `DetailResponse` (`state = "CONFIRMED"`, `version = "v1.0.0"`)

### 4-10. `GET /api/projects/{projectId}/requirements/{requirementId}/compare` — 버전 Diff 비교
- **Query**: `userId` (`int64`, 필수), `base` (`string`, 선택 — 예 `"v1.0.0"`), `head` (`string`, 선택 — 예 `"v1.1.0"`)
- **Response (`200 OK`)**: `{ baseVersion, headVersion, headTitle, headConfirmedByName, headCreatedAt, added, removed, rows: [{ type: "ctx|add|del|change", baseNo, baseText, headNo, headText }] }`

### 4-11. `POST /api/projects/{projectId}/requirements/{requirementId}/hold?userId={userId}` — 보류 처리
- **Query**: `userId` (`int64`, 필수)
- **Response (`200 OK`)**: `DetailResponse` (`state = "ON_HOLD"`)

---

## 5. 첨부파일 API (`AttachmentController`)

### 5-1. `POST /api/projects/{projectId}/requirements/{requirementId}/attachments?userId={userId}` — 파일 첨부
- **Content-Type**: `multipart/form-data`, **Part 이름**: `file` (PDF/DOCX/TXT, 최대 10MB)
- **Response (`200 OK`)**: `{ id: int64, fileName: string, mediaType: string, fileSize: int64, extractionState: "EXTRACTED|UNSUPPORTED|FAILED", extractedText: string|null, createdAt: string }`
  - `EXTRACTED` 상태의 텍스트는 이후 AI 검토(`/diff-analyze` 등) 시 교차 대조 근거로 자동 전달됩니다.

### 5-2. `GET /api/projects/{projectId}/requirements/{requirementId}/attachments?userId={userId}` — 첨부 목록
- **Response (`200 OK`)**: `Array<AttachmentResponse>`

---

## 6. 용어사전 & 명확화 질문 API (`KnowledgeController`)

### 6-1. `GET /api/projects/{projectId}/glossary?userId={userId}` — 용어사전 목록
- **Response (`200 OK`)**: `{ terms: [{ id, name, definition, aiDefinition, status: "PENDING|CONFIRMED|DISMISSED", revision: int64, usages: [{ requirementId, reqKey, quote }] }], pendingCount: int64 }`

### 6-2. `GET /api/projects/{projectId}/glossary/summary?userId={userId}` — 미확정 용어 수
- **Response (`200 OK`)**: `{ "pendingCount": 2 }`

### 6-3. `PATCH /api/projects/{projectId}/glossary/{termId}` — 용어 확정/수정/제외
- **Request Body** (`TermReview`):
  `{ "userId": int64(필수), "revision": int64(필수, 낙관적 락), "name": string(필수, max 100), "definition": string(필수, max 30000), "status": "CONFIRMED"|"DISMISSED" }`
- **Response (`200 OK`)**: `GlossaryView`

### 6-4. `GET /api/projects/{projectId}/requirements/{requirementId}/refinement?userId={userId}` — 명확화 질문 목록
- **Response (`200 OK`)**: `{ exists: boolean, revision: int64, content: string, status: string, questions: [{ id, category, question, sourceText, options: string[], status, answer, replacement, note }], pendingTerms: int64, newTermCount: int32, termStatus: string, dictionaryChanged: boolean }`

### 6-5. `POST /api/projects/{projectId}/requirements/{requirementId}/clarifications/{questionId}/answer` — 질문 답변
- **Request Body**: `{ "userId": int64(필수), "revision": int64(필수), "answer": string(필수, max 4000) }`
- **Response (`200 OK`)**: `RefinementView`

### 6-6. `POST /api/projects/{projectId}/requirements/{requirementId}/clarifications/{questionId}/defer` — 질문 보류
- **Request Body**: `{ "userId": int64(필수), "revision": int64(필수), "note": string|null(max 4000) }`
- **Response (`200 OK`)**: `RefinementView`

---

## 7. 개발 이슈 분할 & 관리 API (`DevIssueController`)

### 7-1. `POST /api/projects/{projectId}/requirements/{requirementId}/issues/split-preview` — AI 이슈 분할 초안
- **전제조건**: 요구사항이 `CONFIRMED` 상태여야 함 (`409`).
- **Request Body**: `{ "userId": int64(필수), "reason": string|null }`
- **Response (`200 OK`)**: `{ "issues": [{ "title": string, "quote": string }], "engine": "internal|rule|unavailable" }`

### 7-2. `POST /api/projects/{projectId}/requirements/{requirementId}/issues` — 이슈 확정 & 선택 산출물 자동 생성 ★
- **주의**: 각 이슈의 `quote`는 **반드시 확정 요구사항 `content` 안에 글자 그대로 존재하는 연속 구절**이어야 함 (불일치 시 `400`/`409`).
- **Request Body** (`ConfirmSplitRequest`):
  | 필드 | 타입 | 필수 | 제약 | 설명 |
  |---|---|---|---|---|
  | `userId` | `int64` | **필수** | `@NotNull` | 사용자 ID |
  | `issues` | `array` | **필수** | `@NotEmpty` | 확정할 개발 이슈 배열 |
  | `artifactTypes` | `string[]` | 선택 | `["voc","functional","nonfunctional","detail-design"]` 부분집합 | 생성할 산출물 종류만 지정. 생략/`null`이면 4종 전체 생성 |
- **`issues[]` 원소 (`IssueInput`)**:
  | 필드 | 타입 | 필수 | 제약 |
  |---|---|---|---|
  | `issueId` | `int64` | 선택 | 기존 이슈 유지 시 ID, 신규면 `null` |
  | `title` | `string` | **필수** | `@NotBlank`, max 200자 |
  | `quote` | `string` | **필수** | `@NotBlank`, max 4000자 (확정 원문의 연속 부분문자열!) |
  | `symptom` | `string` | 선택 | 현상 |
  | `improvementReq` | `string` | 선택 | 개선 요구 및 완료 기준 |
  | `changeScope` | `string` | 선택 | 변경 범위 |
  | `constraintsNote` | `string` | 선택 | 제약 사항 |
  | `beforeState` | `string` | 선택 | 변경 전 상태 |
  | `afterState` | `string` | 선택 | 변경 후 상태 |
  | `dueOn` | `date` | 선택 | `"yyyy-MM-dd"` |
- **Request Example**:
  ```json
  {
    "userId": 1,
    "artifactTypes": ["voc", "detail-design"],
    "issues": [
      {
        "title": "알람 해제 시 SOC 조건별 태스크 재할당/취소 구현",
        "quote": "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다."
      }
    ]
  }
  ```
- **Response (`201 Created`)**: `Array<IssueResponse>` (`id`, `displayId: "DEV-000001"`, `issueKey`, `title`, `quote`, `state`, `revision`, ...)
  - 산출물 생성은 비동기로 시작되므로 `8-5. GET /bundle`에서 `generation.id`를 확인 후 `8-8. GET /api/v2/jobs/{jobId}`를 폴링합니다.

### 7-3. `GET /api/projects/{projectId}/requirements/{requirementId}/issues?userId={userId}` — 이슈 목록 조회
- **Response (`200 OK`)**: `Array<IssueResponse>`

### 7-4. `PATCH /api/projects/{projectId}/requirements/{requirementId}/issues/{issueId}` — 개발 이슈 단건 수정
- **Request Body** (`UpdateRequest`):
  `{ "userId": int64(필수), "title": string(필수, max 200), "quote": string|null(max 4000), "symptom": string|null, "improvementReq": string|null, "changeScope": string|null, "constraintsNote": string|null, "beforeState": string|null, "afterState": string|null, "dueOn": "yyyy-MM-dd"|null, "confirmed": boolean }`
- **Response (`200 OK`)**: `IssueResponse`

---

## 8. 산출물 4종 · 커버리지 · 번들 · Job · 영향 알림 API

### 8-1. `GET /api/projects/{projectId}/requirements/{requirementId}/issues/{issueKey}/artifacts/{type}?userId={userId}` — 산출물 조회
- **Path**: `issueKey` (`string`, `IssueResponse.issueKey`), `type` (`voc` | `functional` | `nonfunctional` | `detail-design`)
- **동작**: 저장된 산출물이 없으면 그 자리에서 AI 초안을 생성해 저장 후 반환.
- **Response (`200 OK`)**: `{ "type": string, "state": "DRAFT|CONFIRMED", "content": object, "engine": string, "updatedAt": string }`
- **유형별 `content` JSON 구조**:
  - `voc`: `{ requester, requestContent, specialNotes, legacyExtras, evidence[] }`
  - `functional` / `nonfunctional`: `{ overview, constraintsNote, scenarios: [{ type: "BASIC|VARIANT|EXCEPTION", precondition, scenario, postcondition }], legacyExtras, evidence[] }`
  - `detail-design`: `{ description, classDiagram(Mermaid), sequenceDiagramAsIs(Mermaid), sequenceDiagramToBe(Mermaid), legacyExtras, evidence[] }`

### 8-2. `POST /api/projects/{projectId}/requirements/{requirementId}/issues/{issueKey}/artifacts/{type}/regenerate` — 산출물 AI 재생성
- **Request Body**: `{ "userId": int64(필수), "reason": string|null }`
- **Response (`200 OK`)**: `ArtifactResponse`

### 8-3. `POST /api/projects/{projectId}/requirements/{requirementId}/issues/{issueKey}/artifacts/{type}/confirm` — 산출물 확정
- **Request Body**: `{ "userId": int64(필수), "content": object(필수, 위 유형별 JSON) }`
- **Response (`200 OK`)**: `ArtifactResponse` (`state = "CONFIRMED"`)

### 8-4. `GET / POST /api/projects/{projectId}/artifact-review/coverage/{reqId}?userId={userId}` — 커버리지 검토 조회/실행
- **Response (`200 OK`)**: `{ atoms: [{ quote, kind, issueIds[], artifacts[], reason }], concerns: string[], approved: boolean }`

### 8-5. `GET /api/v2/projects/{projectId}/requirements/{requirementId}/bundle?userId={userId}` — 요구사항 번들(이슈+산출물+Job 진행률) 조회
- **Response (`200 OK`)**:
  ```json
  {
    "id": 5, "requirementId": 12, "revisionNo": 1, "state": "GENERATING | REVIEW | CONFIRMED",
    "revision": 2,
    "issues": [{ "id": 1, "displayId": "DEV-000001", "issueKey": "ISS-1", "title": "...", "artifacts": [{ "id": 10, "type": "voc", "state": "DRAFT", "schemaVersion": 2, "revision": 1 }] }],
    "manifestJson": "...",
    "generation": { "id": 7, "status": "RUNNING | SUCCEEDED | FAILED", "total": 2, "succeeded": 1, "failed": 0, "pending": 1 }
  }
  ```

### 8-6. `POST /api/v2/projects/{projectId}/requirements/{requirementId}/bundle/confirm` — 번들 전체 확정
- **Request Body**: `{ "userId": int64(필수), "expectedRevision": int64(필수, bundle.revision), "idempotencyKey": string|null }`

### 8-7. `GET /api/v2/projects/{projectId}/deliverables?userId={userId}` — 프로젝트 전체 산출물 허브 조회
- **Response (`200 OK`)**: `Array<{ requirementId, reqKey, title, content, version, state, workflow, issues[] }>`

### 8-8. `GET /api/v2/jobs/{jobId}` & `POST /api/v2/jobs/{jobId}/retry` — 비동기 AI 작업 폴링/재시도
- `GET` Response: `{ "id": int64, "kind": "ANALYZE|GENERATE", "status": "QUEUED|RUNNING|SUCCEEDED|FAILED", "total": int32, "succeeded": int32, "failed": int32, "pending": int32 }`
- `POST /retry` Body: `{ "userId": int64(필수) }`

### 8-9. `GET /api/v2/projects/{projectId}/impact-events` & `POST .../impact-events/{eventId}/read` — 상충/영향 알림
- `GET` Query: `userId` (`int64`, 필수), `requirementId` (`int64`, 선택), `includeRead` (`boolean`, 기본 `false`)
- `POST /read` Body: `{ "userId": int64(필수) }` → `204 No Content`

---

## 9. 사내 Jira 연동 API (`JiraController` + Next.js Jira Bridge)

### 9-1. Backend Jira 관리 API (Base: `http://localhost:8080/api/projects/{projectId}/jira`)
| Method | URI | Request Body / Query | Response |
|---|---|---|---|
| `GET` | `/targets?userId={uid}` | Query: `userId: int64` | `Array<TargetResponse>` |
| `POST` | `/targets` | `{ userId: int64, baseUrl: string(≤512), jiraProjectKey: string(≤100), displayName: string(≤200), issueTypeId?: string(숫자만, ≤40), expectedRevision?: int64 }` | `TargetResponse` (`id`, `revision`) |
| `PATCH` | `/targets/{id}` | 위 `TargetInput` (`expectedRevision` 필수) | `TargetResponse` |
| `DELETE` | `/targets/{id}?userId={uid}` | Query: `userId: int64` | `204 No Content` |
| `GET` | `/links?userId={uid}` | Query: `userId: int64` | `Array<IssueLinkResponse>` |
| `GET` | `/requirements/{reqId}/links?userId={uid}` | Query: `userId: int64` | `Array<IssueLinkResponse>` |
| `POST` | `/requirements/{reqId}/open-all` | `{ userId: int64, targetId: int64 }` | `Array<IssueLinkResponse>` |
| `POST` | `/requirements/{reqId}/issues/{issueId}/open` | `{ userId: int64, targetId: int64 }` | `IssueLinkResponse` |
| `POST` | `/requirements/{reqId}/issues/{issueId}/sync` | `{ userId: int64, targetId: int64 }` | `SyncResult` (`remoteStatus`, `modifiedInJira`, `diffLines[]`) |
| `POST` | `/requirements/{reqId}/issues/{issueId}/push` | `{ userId: int64, targetId: int64 }` | `IssueLinkResponse` |
| `POST` | `/requirements/{reqId}/issues/{issueId}/confirm` | `{ userId: int64, targetId: int64, syncDescription: boolean }` | `PushConfirmResponse` |

### 9-2. Next.js 사내 Jira 실발행 Bridge API (Base: `http://localhost:3000/api/jira-test`)
> **주의**: 실제 사내 Jira 커스텀 필드 매핑·이슈 생성/덮어쓰기·PNG 첨부는 아래 3개 엔드포인트가 정확한 필드명을 사용합니다(`pat`이 아니라 **`token`**!).

- **`POST /api/jira-test/connect`** — 연결 테스트 & 이슈 타입 조회
  ```json
  {
    "baseUrl": "https://jira.company.internal",
    "authType": "pat",
    "token": "<환경변수 JIRA_PAT에서 주입>",
    "projectKey": "VCS"
  }
  ```
  *(Basic 인증 시 `"authType": "basic", "username": "...", "password": "..."`)*

- **`POST /api/jira-test/fields`** — 이슈 타입별 커스텀 필드 메타 조회
  ```json
  {
    "baseUrl": "https://jira.company.internal",
    "authType": "pat",
    "token": "<JIRA_PAT>",
    "projectKey": "VCS",
    "issueTypeId": "10001"
  }
  ```

- **`POST /api/jira-test/issue`** — Jira 이슈 생성(`issueKey` 생략) 또는 덮어쓰기 수정(`issueKey` 지정)
  | 필드 | 타입 | 필수 | 설명 |
  |---|---|---|---|
  | `baseUrl` | `string` | **필수** | 사내 Jira 주소 (`http://` 또는 `https://`) |
  | `authType` | `"pat" \| "basic"` | 선택 | 기본 `"pat"` |
  | `token` | `string` | 조건부 | `authType="pat"`일 때 필수 (PAT 토큰) |
  | `username` / `password` | `string` | 조건부 | `authType="basic"`일 때 필수 |
  | `projectKey` | `string` | 조건부 | 신규 생성 시 필수 (예: `"VCS"`) |
  | `issueTypeId` | `string` | 조건부 | 신규 생성 시 필수 (`connect` 응답의 이슈 타입 ID) |
  | `summary` | `string` | **필수** | Jira 이슈 제목 |
  | `description` | `string` | 선택 | Jira 본문 (Wiki Markup) |
  | `issueKey` | `string` | 선택 | 지정 시 기존 이슈 덮어쓰기 수정(`PUT`), 생략 시 신규 생성(`POST`) |
  | `parentKey` | `string` | 선택 | 서브태스크 발행 시 부모 Jira 이슈 키 (예: `"VCS-400"`) |
  | `extraFields` | `object` | 선택 | 커스텀 필드 맵 (예: `{ "customfield_10200": "..." }`) |
  | `attachments` | `array` | 선택 | `[{ "filename": "class.png", "base64": "...", "mimeType": "image/png" }]` |
  | `postAttachmentFields` | `object` | 선택 | 첨부 업로드 후 `!class.png|width=900!` 포함해 업데이트할 커스텀 필드 맵 |

---

## 10. 대표 End-to-End 호출 순서 체크리스트 (Agent AI 필수 숙지)

1. **요구사항 등록 + AI 검토**:
   `POST /api/login` → `GET /api/projects?userId={uid}` → `POST /api/projects/{pid}/requirements` (`userId`는 정수, `reqKey` 생략) → `GET /api/projects/{pid}/requirements/{reqId}?userId={uid}` **1~2초 폴링** (`reviewContext != null`까지) → `findings[]` 요약 보고.
2. **수정 + 확정 + 이슈분할 + 선택 산출물**:
   `POST .../diff-analyze` *(본문 수정 시)* → `POST .../complete-review` (`inputHash` 일치 + `manualContent: true` + `decisions[]`) → *(본문 변경 시)* `POST .../consensus` → `POST .../confirm` (`consensusId` 포함, `⟦⟧` 제거 필수) → `POST .../issues/split-preview` → `POST .../issues` (`quote`는 확정 본문 그대로 + `artifactTypes`) → `GET /api/v2/.../bundle` → `GET /api/v2/jobs/{jobId}` 폴링 (`pending == 0`까지) → `GET .../artifacts/{type}` 조회.
3. **요구사항 등록 시 `500` 발생 시 즉시 점검 체크리스트**:
   - `userId`가 숫자인지 & `USERS` 테이블에 실제 존재하는지 (`/api/login`으로 반환받은 `id` 사용)
   - `projectId`가 `GET /api/projects?userId={uid}`에 실제 존재하는지
   - `content`가 비어 있지 않고 PowerShell UTF-8 바이트 인코딩으로 전송되었는지
   - 백엔드 서버 콘솔에서 응답 메시지의 `(오류 코드: xxxxxxxx)`로 검색해 실제 DB/SQL 예외 원인 확인 *(예: `ORA-00904: "TITLE": invalid identifier`가 뜨면 `db/migrations/V002__agent_expand.sql` 미적용 상태)*
