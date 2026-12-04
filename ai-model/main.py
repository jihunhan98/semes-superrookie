"""요구사항 검토 AI 서버 (FastAPI).

Spring Boot 백엔드가 요구사항 등록/수정 시 이 서버를 호출한다.

  1. 규칙 기반 검출(rules.py)을 먼저 항상 돌린다.
  2. 사내 LLM API(GPT-OSS-120B · OpenAI 호환 Chat Completions)를 호출해서
     규칙이 못 잡는 것까지 보충한다.

사내 LLM이 응답하지 못해도(주소 미설정·연결 실패·타임아웃) 요청 자체는 실패하지
않는다 — 규칙 기반 결과만 담아 engine="rule"로 응답한다. 그래서 요구사항 등록은
사내 LLM 상태와 무관하게 항상 끝까지 진행된다.

engine="unavailable"은 이 서버가 내려주는 값이 아니다. 이 서버 자체가 응답하지
못했을 때 백엔드가 채우는 값이다 — "규칙만 돌았다"(rule)와 "아무 검토도 못
했다"(unavailable)는 화면에서 다르게 보여야 하므로 섞지 않는다.

실행:
    uvicorn main:app --host 0.0.0.0 --port 8001
"""

from __future__ import annotations

import json
import hashlib
import uuid
import logging
import os
import time
import urllib.error
import urllib.request

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import artifacts
import artifact_validation as validation
import artifact_review
import rules
from config import Settings
from providers import GeminiProvider, InternalProvider, RuleProvider
from providers.base import ProviderError

log = logging.getLogger("ai-model")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def _load_dotenv() -> None:
    """ai-model/.env 를 읽어 환경 변수로 올린다 (.env 는 커밋되지 않는다).

    python-dotenv 를 쓰지 않는 이유: 폐쇄망에 반입할 패키지를 하나라도 줄이려고.
    이미 셸에 설정된 값이 우선이라, 실행할 때 준 값이 .env 에 덮이지 않는다.
    """
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()

# 사내 LLM API 서비스 (OpenAI 호환). OpenAI 파이썬 라이브러리와 같은 규격이라,
# 아래 호출은 이것과 동등하다.
#   client = OpenAI(api_key="...", base_url=LLM_API_BASE)
#   client.chat.completions.create(model=..., messages=[...])
# 폐쇄망 반출이 막혀 있어 외부 API는 못 쓰고, 이 사내 서비스만 쓴다.
#
# 사내 서버 주소는 소스에 두지 않는다 — 저장소가 사외로 나가도 사내망 정보가 같이
# 나가면 안 되므로. 커밋되지 않는 ai-model/.env 나 환경 변수로 넘긴다.
# 비어 있으면 LLM 호출 자체를 건너뛰고 규칙 기반 결과만 사용한다.
LLM_API_BASE = os.getenv("LLM_API_BASE", "").strip()
LLM_API_MODEL = os.getenv("LLM_API_MODEL", "gpt-4")  # 서버가 서빙하는 모델명에 맞춘다
LLM_API_KEY = os.getenv("LLM_API_KEY", "EMPTY")      # 사내 서비스는 인증 없이 EMPTY
LLM_API_TIMEOUT = float(os.getenv("LLM_API_TIMEOUT", "30"))
SETTINGS = Settings()
SETTINGS.validate()
PROVIDER = ({
    "rule": lambda: RuleProvider(),
    "internal": lambda: InternalProvider(
        SETTINGS.internal_base,
        SETTINGS.internal_model,
        SETTINGS.internal_key,
        SETTINGS.timeout,
        max_retries=SETTINGS.provider_max_retries,
        max_tokens=SETTINGS.max_tokens,
    ),
    "gemini": lambda: GeminiProvider(SETTINGS.gemini_key, SETTINGS.gemini_model, SETTINGS.timeout),
}[SETTINGS.provider])()

# 개발 중 로딩 UI를 확인하기 위한 인위적 지연(초). 폐쇄망 실서버에서는 0.
ANALYZE_DELAY = float(os.getenv("ANALYZE_DELAY", "0"))

app = FastAPI(title="요구사항 검토 AI", version="1.0")


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError):
    # Log field names and error types only, never requirement text or credentials.
    fields=[{'loc':list(e['loc']),'msg':e['msg'],'type':e['type']} for e in error.errors()]
    log.warning('AI request rejected path=%s code=REQUEST_VALIDATION fields=%s',request.url.path,
                [(e['loc'],e['type']) for e in fields])
    return JSONResponse(status_code=422,content={'code':'REQUEST_VALIDATION','detail':fields})


# ── 요청/응답 스키마 ──────────────────────────────────────────────

class ExistingRequirement(BaseModel):
    reqKey: str
    content: str
    state: str | None = None
    version: str | None = None


class GlossaryTerm(BaseModel):
    id: int | None = None
    name: str
    definition: str
    status: str = "PENDING"


class ProjectContext(BaseModel):
    name: str
    description: str | None = None


class AttachmentRef(BaseModel):
    fileName: str
    text: str


class AnalyzeRequest(BaseModel):
    content: str = Field(..., description="검토할 요구사항 본문")
    # 변경 전 본문도 현재 본문 전체와 함께 문맥으로 검토한다.
    baseContent: str | None = Field(None, description="수정 전 확정본")
    reason: str | None = Field(None, description="수정 사유")
    # 상충 검출용 — 같은 프로젝트의 기존 요구사항
    existing: list[ExistingRequirement] = Field(default_factory=list)
    glossary: list[GlossaryTerm] = Field(default_factory=list)
    projectContext: ProjectContext | None = None
    attachments: list[AttachmentRef] = Field(default_factory=list)


class FindingOut(BaseModel):
    findingType: str
    targetSpan: str
    reason: str
    suggestion: str
    conflictReqKey: str | None = None
    severity: str = "ADVISORY"
    proposals: list[dict] = Field(default_factory=list)
    interpretations: str = ""
    conflictQuote: str | None = None
    spanStart: int | None = None
    spanEnd: int | None = None
    questionText: str = ""
    options: list[str] = Field(default_factory=list)


class AnalyzeResponse(BaseModel):
    findings: list[FindingOut]
    # 입력 본문 그대로. 수정안은 findings[].proposals로 반환한다.
    draftContent: str
    # llm-api(사내 LLM 응답 받음) | rule(LLM 미응답, 규칙 결과만) — 운영 중 확인용
    engine: str
    scope: str  # full | diff
    elapsedMs: int
    reviewStatus: str = "RULE_ONLY"
    reviewWarnings: list[str] = Field(default_factory=list)
    reviewedCount: int = 0
    terms: list[dict] = Field(default_factory=list)
    termStatus: str = "RULE_ONLY"
    comparisons: list[dict] = Field(default_factory=list)
    comparisonStatus: str = "FAILED"


class SplitRequest(BaseModel):
    content: str = Field(..., description="확정된 요구사항 본문")
    # 사람이 "AI에게 물어보기"에 적은 참고 사항 — 선택.
    reason: str | None = Field(None, description="분할 시 참고할 추가 지시")
    existing: list[ExistingRequirement] = Field(default_factory=list)


class IssueOut(BaseModel):
    title: str
    # content 안에 그대로 등장하는 구절이어야 한다 — 화면이 원문에 형광펜을 칠하기 위함.
    quote: str


class SplitResponse(BaseModel):
    issues: list[IssueOut]
    engine: str
    elapsedMs: int


class ArtifactGenerateRequest(BaseModel):
    type: str = Field(..., description="voc | functional | nonfunctional | detail-design")
    issueTitle: str = ""
    issueQuote: str | None = None
    requirementContent: str = Field("", description="근거가 된 확정 요구사항 전문 — 도메인 맥락용")
    reason: str | None = Field(None, description="재생성 시 참고할 내용 — 선택")
    # 같은 프로젝트의 다른 요구사항 — req-1~4가 지금 다루는 req와 유기적으로 엮여
    # 있을 수 있어(같은 모듈·같은 판정 기준 등) 참고용으로 함께 받는다. /analyze의
    # 상충 검출용 existing과 같은 값을 그대로 재사용한다(백엔드에서).
    existing: list[ExistingRequirement] = Field(default_factory=list)

    reqKey: str = "TARGET"
    issueContent: dict = Field(default_factory=dict)
    currentContent: dict | None = None  # 수정 요청 시 저장된 현재 산출물


class ArtifactGenerateResponse(BaseModel):
    content: dict
    engine: str
    elapsedMs: int

class ArtifactBatchRequest(BaseModel):
    issueTitle: str
    issueQuote: str | None = None
    requirementContent: str
    requestedTypes: list[str] = Field(default_factory=lambda: ["VOC", "FUNCTIONAL", "NONFUNCTIONAL", "DETAIL_DESIGN"])
    reqKey: str = "TARGET"
    existing: list[ExistingRequirement] = Field(default_factory=list)
    issueContent: dict = Field(default_factory=dict)

class ArtifactOutput(BaseModel):
    type: str
    status: str
    content: dict | None
    errors: list[str] = Field(default_factory=list)

class ArtifactBatchResponse(BaseModel):
    schemaVersion: int = 2
    issue: dict
    outputs: list[ArtifactOutput]
    engine: str


class ReviewIssue(BaseModel):
    title: str
    quote: str | None = None
    content: dict = Field(default_factory=dict)
    artifacts: list[dict] = Field(default_factory=list)


class ReviewRequest(BaseModel):
    requirementContent: str
    existing: list[ExistingRequirement] = Field(default_factory=list)
    issues: list[ReviewIssue]


class ReviewResponse(BaseModel):
    approved: bool
    concerns: list[str]
    engine: str


@app.get("/health")
def health() -> dict:
    """사내 LLM API 설정 여부 — 폐쇄망 배포 후 첫 확인용."""
    return {
        "status": "ok",
        "provider": PROVIDER.name,
        "providerConfigured": PROVIDER.enabled,
    }


@app.get("/types")
def types() -> dict:
    """검출 유형 목록 — 프론트 안내 문구와 동일한 순서."""
    return {"types": rules.ALL_TYPES}


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest) -> AnalyzeResponse:
    started = time.monotonic()
    deadline = started + SETTINGS.analyze_budget_seconds

    if ANALYZE_DELAY > 0:
        time.sleep(ANALYZE_DELAY)

    import concurrent.futures
    import monitoring
    import review
    import intake

    glossary = [t.model_dump() for t in req.glossary]
    existing = [e.model_dump() for e in req.existing]
    attachments = []
    att_budget = 6000
    for att in req.attachments:
        text = (att.text or "").strip()
        if not text or att_budget <= 0:
            continue
        clipped = text[: min(3000, att_budget)]
        attachments.append({"fileName": att.fileName, "text": clipped})
        att_budget -= len(clipped)
    provider = PROVIDER

    # Run existing-requirement comparison concurrently with term extraction + contextual review
    # so serial LLM calls do not stack past backend HTTP read timeout.
    compare_executor = None
    compare_future = None
    if existing and provider.enabled:
        compare_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        compare_future = compare_executor.submit(
            monitoring.compare,
            req.content,
            existing,
            provider,
            _parse_json,
            glossary,
            req.baseContent,
            max_batch_chars=SETTINGS.batch_max_chars,
            deadline=deadline,
        )

    try:
        term_context = _user_msg(req.content, req.reason, req.existing)
        if req.baseContent:
            term_context += "\n변경 전 본문 전체:\n" + req.baseContent
        terms, term_status = intake.extract_terms(
            req.content,
            glossary,
            provider,
            _parse_json,
            term_context,
            req.projectContext.model_dump() if req.projectContext else None,
        )
        effective_glossary = glossary + [
            dict(id=None, name=t["name"], definition=t["definition"], status="PENDING")
            for t in terms
        ]
        confirmed_definitions = "\n".join(
            t["definition"] for t in glossary if t["status"] == "CONFIRMED"
        )
        findings = review.detect(req.content, existing, confirmed_definitions)
        rule_invalid = any(len(f.target_span) > 500 for f in findings)
        warnings = []
        findings = [f for f in findings if len(f.target_span) <= 500]
        engine, status, reviewed = "rule", "RULE_ONLY", 0
        # Every batch contains the entire current document; no source is silently dropped.
        batch_limit = SETTINGS.batch_max_chars
        batches, batch, size = [], [], len(req.content)
        for row in existing:
            if batch and size + len(row["content"]) > batch_limit:
                batches.append(batch)
                batch, size = [], len(req.content)
            batch.append(row)
            size += len(row["content"])
        batches.append(batch)
        if provider.enabled:
            analysis_id = uuid.uuid4().hex[:12]
            input_hash = hashlib.sha256(req.content.encode("utf-8")).hexdigest()[:12]
            log.info(
                "AI review started analysisId=%s inputHash=%s existingCount=%s attachments=%s batches=%s batchLimit=%s",
                analysis_id,
                input_hash,
                len(existing),
                len(attachments),
                len(batches),
                batch_limit,
            )
            targets = review.source_targets(req.content)
            successes = 0
            total_units = 0
            model_results = []

            def run_review_batch(unit_batch, unit_label):
                nonlocal successes, reviewed, total_units
                total_units += 1
                if time.monotonic() >= deadline and total_units > 1:
                    warnings.append("TIMEOUT")
                    log.warning(
                        "AI review skipped batch=%s due to analyze time budget analysisId=%s",
                        unit_label,
                        analysis_id,
                    )
                    return
                try:
                    user = _review_user_msg(
                        req.content, req.reason, unit_batch, targets, req.baseContent, attachments=attachments
                    )
                    user += intake.glossary_text(effective_glossary)
                    parsed = review.generate_findings(
                        provider,
                        _SYSTEM_PROMPT,
                        user,
                        _parse_json,
                        lambda result: review.validate_findings(result, req.content, unit_batch, attachments=attachments),
                        diagnostic_context={"analysisId": analysis_id, "batch": unit_label},
                        prepare=lambda result: review.bind_source_targets(
                            result, targets, req.content, unit_batch, attachments=attachments
                        ),
                    )
                    if isinstance(parsed, dict) and isinstance(parsed.get("gapChecklist"), dict):
                        gaps = [k for k, v in parsed["gapChecklist"].items() if isinstance(v, str) and "GAP" in v.upper()]
                        log.info(
                            "AI review gapChecklist analysisId=%s batch=%s gapAxes=%s",
                            analysis_id,
                            unit_label,
                            ",".join(gaps) if gaps else "none",
                        )
                    validated = review.model_findings(parsed, req.content, unit_batch, attachments=attachments)
                    findings.extend(validated)
                    model_results.extend(validated)
                    reviewed += len(unit_batch)
                    successes += 1
                except ProviderError as error:
                    log.warning(
                        "AI review failed stage=%s code=%s upstreamStatus=%s batch=%s batchSize=%s detail=%s; keeping rule results",
                        error.stage,
                        error.code,
                        error.upstream_status,
                        unit_label,
                        len(unit_batch),
                        str(error),
                    )
                    if (
                        len(unit_batch) > 1
                        and error.code in ("HTTP_400", "TIMEOUT")
                        and time.monotonic() < deadline
                    ):
                        total_units -= 1
                        mid = len(unit_batch) // 2
                        run_review_batch(unit_batch[:mid], f"{unit_label}a")
                        run_review_batch(unit_batch[mid:], f"{unit_label}b")
                        return
                    warnings.append(error.code)
                except review.FindingValidationError as error:
                    findings.extend(error.findings)
                    warnings.append("INVALID_FINDING")
                    log.warning(
                        "AI review finding validation failed; keeping rule results analysisId=%s batch=%s existingCount=%s validFindings=%s rejectedChecks=%s codes=%s",
                        analysis_id,
                        unit_label,
                        len(unit_batch),
                        len(error.findings),
                        len(error.issues),
                        ",".join(issue["code"] for issue in error.issues),
                    )
                except (ValueError, TypeError, AttributeError):
                    warnings.append("INVALID_RESPONSE")
                    log.warning("AI review response validation failed; keeping rule results")
                except TimeoutError:
                    warnings.append("TIMEOUT")
                    log.warning("AI review timed out; keeping rule results")
                except Exception:
                    warnings.append("BATCH_FAILED")
                    log.warning("요구사항 검토 배치 실패; 규칙 검토 결과를 유지합니다.")

            for batch_index, chunk in enumerate(batches, 1):
                run_review_batch(chunk, str(batch_index))

            engine = provider.name if successes else "rule"
            status = "COMPLETE" if total_units > 0 and successes == total_units else "PARTIAL"
            log.info(
                "AI review finished analysisId=%s status=%s acceptedBatches=%s/%s comparedCount=%s/%s warnings=%s elapsedMs=%s",
                analysis_id,
                status,
                successes,
                total_units,
                reviewed,
                len(existing),
                ",".join(warnings),
                int((time.monotonic() - started) * 1000),
            )
            if status == "COMPLETE":
                findings = model_results  # A successful contextual review supersedes mechanical fallback questions.
        if rule_invalid and not provider.enabled:
            status = "PARTIAL"
            warnings.append("SOURCE_TOO_LONG")
        findings = intake.attach_questions(review.prioritize_and_cap(findings), effective_glossary)
        if compare_future is not None:
            comparisons, comparison_status = compare_future.result()
        else:
            comparisons, comparison_status = monitoring.compare(
                req.content,
                existing,
                provider,
                _parse_json,
                effective_glossary,
                req.baseContent,
                max_batch_chars=SETTINGS.batch_max_chars,
                deadline=deadline,
            )
        return AnalyzeResponse(
            comparisons=comparisons,
            comparisonStatus=comparison_status,
            findings=[FindingOut(**f.to_dict()) for f in findings],
            draftContent=req.content,
            engine=engine,
            scope="full-context",
            elapsedMs=int((time.monotonic() - started) * 1000),
            reviewStatus=status,
            reviewWarnings=list(dict.fromkeys(warnings)),
            reviewedCount=reviewed,
            terms=terms,
            termStatus=term_status,
        )
    finally:
        if compare_executor is not None:
            compare_executor.shutdown(wait=False)


@app.post("/split", response_model=SplitResponse)
def split(req: SplitRequest) -> SplitResponse:
    """확정 요구사항을 개발 이슈 후보 N개로 나눈다 — "이슈 나누기" 화면의 AI 초안.

    규칙 기반(문장 단위)을 항상 먼저 돌려 결과를 보장하고, 사내 LLM이 설정돼
    있으면 더 나은 분할로 교체를 시도한다. LLM이 만든 인용구가 원문에 없으면
    (환각) 그 결과 전체를 버리고 규칙 결과로 되돌아간다 — 이슈 몇 개만 반쪽으로
    섞이면 화면에서 원인을 찾기 더 어렵기 때문.
    """
    started = time.monotonic()

    content = req.content or ""
    rule_issues = rules.split_issues(content)
    engine = "rule"
    issues = rule_issues

    if PROVIDER.enabled:
        try:
            llm_issues = _ask_llm_split(content, req.reason, req.existing)
            if llm_issues:
                issues = llm_issues
                engine = PROVIDER.name
        except Exception as e:
            log.warning("사내 LLM 분할 호출 실패, 규칙 결과만 사용: %s", e)

    elapsed = int((time.monotonic() - started) * 1000)
    log.info("split engine=%s issues=%d %dms", engine, len(issues), elapsed)

    return SplitResponse(
        issues=[IssueOut(**i.to_dict()) for i in issues],
        engine=engine,
        elapsedMs=elapsed,
    )


@app.post("/artifacts/generate", response_model=ArtifactGenerateResponse)
def generate_artifact(req: ArtifactGenerateRequest) -> ArtifactGenerateResponse:
    """Return a complete AI-authored document; never publish an empty template."""
    if not PROVIDER.enabled:
        raise HTTPException(status_code=503, detail="AI 서버가 설정되지 않아 산출물을 생성할 수 없습니다.")

    started = time.monotonic()
    title, quote = req.issueTitle or "", req.issueQuote or ""
    try:
        sources = {e.reqKey: e.content for e in req.existing}
        sources[req.reqKey] = req.requirementContent
        content = _ask_llm_artifact(
            req.type, title, quote, req.requirementContent, req.reason,
            req.existing, req.reqKey, req.issueContent, req.currentContent)
        evidence_errors: list[str] = []
        numeric_errors: list[str] = []
        for attempt in range(2):
            if not artifacts.is_valid_v2_shape(req.type, content):
                raise ValueError("산출물의 필수 업무 내용이 비어 있습니다.")
            validation.attach_source_evidence(content, req.type, req.reqKey, req.issueQuote, sources)
            evidence_errors = validation.validate_evidence(content, sources)
            numeric_errors = validation.numeric_concerns(content, "\n".join(sources.values()))
            if not evidence_errors:
                break
            if attempt == 0:
                log.warning("산출물 근거 인용 검증 실패: type=%s errors=%s; 한 번 재요청", req.type, evidence_errors[:5])
                correction = ("기존 산출물의 업무 내용을 유지하고 evidence만 수정하세요. "
                              "field는 실제 산출물의 JSON 경로를, reqKey는 입력의 실제 요구사항 ID를, "
                              "quote는 해당 ID의 요구사항 원문에서 복사한 연속 구절을 쓰세요. "
                              "검증 오류: " + "; ".join(evidence_errors[:5]))
                content = _ask_llm_artifact(
                    req.type, title, quote, req.requirementContent, correction,
                    req.existing, req.reqKey, req.issueContent, content)
                continue
            log.warning("산출물 근거 인용 자동 복구 적용: type=%s warnings=%s", req.type, evidence_errors[:5])
            validation.repair_evidence(content, req.type, req.reqKey, req.issueQuote, sources)
        concerns = (evidence_errors + numeric_errors)[:8]
        quality_status = "GROUNDED" if not concerns else "PARTIAL_GROUNDED"
        content.setdefault("legacyExtras", {})["quality"] = {"status": quality_status, "concerns": concerns}
        elapsed = int((time.monotonic() - started) * 1000)
        log.info("artifacts.generate type=%s engine=%s status=%s %dms", req.type, PROVIDER.name, quality_status, elapsed)
        return ArtifactGenerateResponse(content=content, engine=PROVIDER.name, elapsedMs=elapsed)
    except Exception as exc:
        log.warning("AI 산출물 생성 실패: %s", exc)
        raise HTTPException(status_code=502, detail="AI 산출물을 완성하지 못했습니다. 다시 생성해주세요.") from exc


@app.post("/v2/artifacts/batch", response_model=ArtifactBatchResponse)
def generate_batch(req: ArtifactBatchRequest) -> ArtifactBatchResponse:
    allowed = {"VOC": "voc", "FUNCTIONAL": "functional", "NONFUNCTIONAL": "nonfunctional", "DETAIL_DESIGN": "detail-design"}
    outputs: list[ArtifactOutput] = []
    for requested in req.requestedTypes:
        if requested not in allowed:
            outputs.append(ArtifactOutput(type=requested, status="FAILED", content=None, errors=["UNSUPPORTED_TYPE"]))
            continue
        try:
            generated = generate_artifact(ArtifactGenerateRequest(type=allowed[requested],
                issueTitle=req.issueTitle, issueQuote=req.issueQuote, requirementContent=req.requirementContent,
                reqKey=req.reqKey, existing=req.existing, issueContent=req.issueContent))
            outputs.append(ArtifactOutput(type=requested, status="SUCCEEDED",
                content=generated.content, errors=[]))
        except HTTPException as exc:
            outputs.append(ArtifactOutput(type=requested, status="FAILED",
                content=None, errors=[str(exc.detail)]))
    issue = {"title": req.issueTitle, "symptom": None, "improvementReq": req.issueQuote,
             "changeScope": None, "constraintsNote": None, "beforeState": None, "afterState": None}
    return ArtifactBatchResponse(issue=issue, outputs=outputs, engine=PROVIDER.name)


_REVIEW_PROMPT = """당신은 VCS/AMR 요구사항과 개발 이슈, 산출물을 전체 검토하는 전문가다.
대상 확정 요구사항과 프로젝트의 모든 다른 요구사항을 근거로 이슈와 산출물의 누락,
모순, 근거 없는 수치·정책, 이슈 간 불일치를 점검하라. 다른 요구사항은 맥락이다.
자료에 없는 사실을 지어내지 마라. JSON만 답하라:
{"approved":true,"concerns":[]}
문제가 있으면 approved=false와 구체적인 concerns 배열을 반환하라."""


@app.post("/review", response_model=ReviewResponse)
def review(req: ReviewRequest) -> ReviewResponse:
    if not PROVIDER.enabled:
        return ReviewResponse(approved=False, concerns=["LLM 제공자가 설정되지 않아 AI 검토를 할 수 없습니다."], engine="rule")
    try:
        user = "확정 요구사항 전문:\n" + req.requirementContent
        user += _all_requirements(req.existing)
        user += "\n\n검토할 개발 이슈와 산출물 전문(JSON):\n" + json.dumps(
            [issue.model_dump() for issue in req.issues], ensure_ascii=False)
        result = _parse_json(PROVIDER.generate(_REVIEW_PROMPT, user))
        if type(result.get("approved")) is not bool or not isinstance(result.get("concerns"), list):
            raise ValueError("검토 결과의 JSON 형식이 올바르지 않습니다.")
        concerns = [str(item) for item in result["concerns"]]
        return ReviewResponse(approved=result["approved"] and not concerns,
                              concerns=concerns, engine=PROVIDER.name)
    except Exception as exc:
        log.warning("AI 전체 검토 실패: %s", exc)
        return ReviewResponse(approved=False, concerns=["AI 전체 검토에 실패했습니다. 연결과 응답 형식을 확인하세요."], engine="unavailable")


# ── 내부 구현 ────────────────────────────────────────────────────

_SYSTEM_PROMPT = """당신은 반도체 설비·반송제어(VCS/AMR/MES/UI) SW 요구사항의 구현 결함과 QA 인수시험 실패 원인을 사전에 찾아내는 시니어 QA·설계 검토자다.

[1단계: 8대 필수 누락 체크리스트 — gapChecklist에 먼저 기록]
요구사항 본문(currentRequirement)을 읽고 아래 8개 축을 하나씩 점검한 결과를 JSON 최상단의 gapChecklist에 간단히 적는다.
1. boundary (경계값·범위 초과): 수치 범위(예: 1~99, 20% 이상)의 경계값·범위 초과·음수·누락(null) 처리 기준이 있는가?
2. tieBreaker (동점·경합·동시성): 우선순위·거리·시각이 같을 때의 2차 정렬 기준이나 동시 요청 경합 처리가 있는가?
3. recovery (상태전이·반대분기·복구): "A 조건이면 B 한다"가 있을 때 반대 조건(미만/실패/알람/EMO/통신단절/모드전환)의 처리가 있는가?
4. timeout (외부 I/F·타임아웃·재시도): 외부 시스템·장비 응답 대기시간, 재시도 횟수, 최종 실패 시 알람/보고가 있는가?
5. actorMode (수행 주체·모드·권한): 시스템 자동 vs 운영자 수동, 허용 장비 모드(Auto/Manual/Maint)가 명확한가?
6. persistence (재기동·이력): 서버/제어기 재기동 시 진행 중 작업 복구 또는 필수 로그/알람 이력 기준이 필요한데 빠졌는가?
7. testability (정량 검증 가능성): "신속히/적절히/가용한/최소/정상"처럼 QA가 Pass/Fail을 판정할 수 없는 모호 표현이 있는가?
8. crossCheck (교차 대조): 기존 요구사항(existingRequirements) 또는 첨부 참고자료(attachments)와 수치·조건이 충돌하는가?

[2단계: findings 작성 규칙 — gapChecklist에서 GAP이 확인된 것만 작성]
- 구현 결과·안전·인수시험 합격 여부가 실제로 달라지는 항목만 findings에 넣는다.
- 단순 문체·맞춤법·제목·목차·'별도 협의/범위 제외' 문구·전체 본문/용어사전에 이미 정의된 기준은 지적하지 않는다.
- 등록되지 않은 요구사항 ID 참조 자체는 검출하지 않고, 실제 전달된 기존 요구사항 내용과의 상충만 검토한다.
- 모든 항목은 "개발자 A와 B가 서로 다르게 구현할 수 있는 구체적 차이"를 interpretations에 반드시 적는다. null이나 빈 문자열로 보내지 않는다.
- 기존 본문·용어사전·첨부자료에 없는 안전/물리 수치(SOC, 속도, 안전거리, 온도 등)는 임의로 확정하지 말고 ⟦안전 기준값: 입력 필요⟧ 마커를 사용한다.
- 일반적인 통신 타임아웃·재시도 횟수 등 비안전 후보는 합리적 예시를 제안하되 reason 또는 interpretations에 "AI 제안값 · 사용자 확인 필요"를 명시한다.
- 특정 문장에 걸 수 있는 문제는 targetSpans의 해당 targetId(T0001 등)를 그대로 복사한다. 원문은 서버가 targetId로 복원하므로 targetSpan을 새로 작성하거나 요약하지 않는다.
- 원문 전체에 아예 해당 항목이 한 줄도 빠져 있는 문서 수준 누락은 targetId="T0000", operation="INSERT_AFTER"로 최대 2건까지만 제안한다.
- 기존 요구사항 상충 시 conflictReqKey, conflictQuote(원문 그대로 복사), sameCondition을 모두 채운다.
- 첨부 참고자료와 불일치 시 attachmentName, attachmentQuote(첨부 원문 그대로 복사)를 반드시 채운다.

[기준 예시 (Few-Shot)]
- 잡아야 할 예 1 (반대 분기 누락):
  원문(T0002): "알람이 조치되면 SOC 20% 이상인 경우 태스크를 재할당한다."
  → findingType: "예외 처리 누락", targetId: "T0002",
     reason: "SOC 20% 이상일 때만 정의되어 있고 20% 미만일 때 기존 태스크 처리가 누락됨",
     interpretations: "개발자 A는 태스크를 취소하고, 개발자 B는 다른 가용 AMR로 이관하도록 구현해 시험 결과가 달라짐"
- 잡아야 할 예 2 (경계값 초과 누락):
  원문(T0001): "태스크 우선순위 값은 1~99이며 값이 낮을수록 먼저 할당한다."
  → findingType: "예외 처리 누락", targetId: "T0001",
     reason: "1~99 범위를 벗어난 값(0, 100, null) 수신 시 거절/보정 기준이 누락됨",
     interpretations: "0 입력 시 최우선으로 오동작하거나 예외로 중단되는 등 구현이 갈림"
- 잡지 말아야 할 예 (정상/제외):
  원문: "본 기능의 UI 상세 화면은 2차 마일스톤에서 별도 협의한다."
  → findings에 넣지 않음 (범위 제외/별도 협의 안내)

출력 규격:
- findingType은 아래 허용값 중 정확히 하나의 문자열이다. 구분자 |, /, 쉼표로 타입을 묶지 않는다.
  · 수치·판단 기준 불명확
  · 수행 주체 불명확
  · 동작 조건 불명확
  · 예외 처리 누락
  · 기존 요구사항과 상충
- 같은 원문에 동작 조건 문제와 예외 처리 문제가 각각 있으면 findings에 객체를 두 개 만들고 각 객체에 단일 타입을 지정한다. 두 항목은 같은 targetId를 사용할 수 있다.
- operation도 정확히 하나의 문자열이다. 허용값은 REPLACE, INSERT_BEFORE, INSERT_AFTER, DELETE이다.
- JSON 객체만 반환한다. gapChecklist를 함께 포함해도 되며, 문제 없으면 {"findings":[]}를 반환한다.
{"findings":[{"findingType":"수치·판단 기준 불명확","targetId":"T0001",
"reason":"실제 문제와 근거","suggestion":"선택 안내","interpretations":"구체적인 해석과 결과 차이",
"questionText":"사용자에게 묻는 구체적인 질문","options":["선택 가능한 답변 후보"],
"conflictReqKey":null,"conflictQuote":null,"sameCondition":null,
"attachmentName":null,"attachmentQuote":null,
"proposals":[{"label":"제안 적용","operation":"REPLACE","after":"수정된 본문"}]}],"gapChecklist":{"boundary":"OK 또는 GAP 사유","tieBreaker":"OK 또는 GAP 사유","recovery":"OK 또는 GAP 사유","timeout":"OK 또는 GAP 사유","actorMode":"OK 또는 GAP 사유","persistence":"OK 또는 GAP 사유","testability":"OK 또는 GAP 사유","crossCheck":"OK 또는 GAP 사유"}}
"""


def _review_user_msg(content, reason, existing, targets, base_content=None, attachments=None):
    """Keep the editable source separate from reference documents and generated text."""
    payload = {'currentRequirement': content, 'targetSpans': targets,
               'existingRequirements': existing, 'reason': reason}
    if targets:
        payload['documentGapAnchor'] = 'T0000'
    if base_content:
        payload['변경 전 본문 전체'] = base_content
    if attachments:
        payload['attachments'] = attachments
    return '검토 입력 JSON. 수정 대상은 currentRequirement이며 위치는 targetSpans의 targetId로 선택하세요.\n' + json.dumps(payload, ensure_ascii=False)


def _post_json(url: str, payload: dict, timeout: float, headers: dict | None = None) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    with urllib.request.urlopen(request, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))


def _all_requirements(existing: list[ExistingRequirement] | None) -> str:
    rows = existing or []
    return "\n\n같은 프로젝트의 다른 요구사항 전문(모두 검토하고 관련성·상충 여부를 판단):\n" + (
        "\n".join(f"- {e.reqKey} (상태={e.state or '미상'}, 버전={e.version or '없음'}): {e.content}" for e in rows) if rows else "(없음)")


def _user_msg(content: str, reason: str | None, existing: list[ExistingRequirement] | None = None) -> str:
    user = f"요구사항: {content}"
    if reason:
        user += f"\n수정 사유: {reason}"
    return user + _all_requirements(existing)


_SPLIT_SYSTEM_PROMPT = """당신은 VCS/AMR 요구사항을 독립적으로 구현하고 검증할 수 있는 개발 이슈(Jira 티켓)로 나누는 전문가다.
요구사항의 전체 목적과 결과를 먼저 파악한 뒤, 구현을 마쳤을 때 따로 검증할 수 있는 업무 결과를 찾는다.

분할 원칙:
1. 기본값은 이슈 1개다. 서로 다른 시작점과 업무 결과가 있고, 각 결과를 독립적으로 구현·시험·완료할 수 있을 때만 분리한다.
2. 외부 이벤트 수신을 통한 생성과 사용자 메뉴를 통한 수동 생성처럼 진입 경로, 권한 또는 외부 연동 책임, 결과 확인 방법이 달라 각각 완료할 수 있다면 별도 이슈로 만든다.
3. 한 경로를 완성하기 위한 메시지 형식, 입력 필드, 입력 제약, 권한, 상태 확인 가정, 외부 보고 여부는 그 경로의 이슈에 포함한다. 문장 수·화면 수·클래스 수만으로 분리하지 않는다.
4. 서로 떨어져 있는 문장도 같은 경로의 조건이라면 같은 이슈에 포함한다. 원문 순서가 섞여 있다는 이유로 독립된 두 결과를 한 이슈로 합치지 않는다.
5. 각 이슈의 quote에는 그 경로를 가장 잘 대표하는 원문의 연속된 구절 하나를 글자 그대로 넣는다. quote가 하나라고 해서 떨어진 다른 조건을 이슈 범위에서 빼지 않는다. 원문에 없는 구절을 만들거나 서로 다른 구절을 이어 붙이지 않는다.
6. 태스크 저장 같은 공통 내부 구현을 고객에게 독립된 결과로 확인받는 별도 기능처럼 추가하지 않는다.
7. 정의가 필요하다고만 적힌 필드·중복 허용 정책·메시지 값·오류 처리·보고 정책은 임의로 확정하지 않는다. 명시된 수동 생성의 미보고 조건을 외부 이벤트 생성까지 확대하지 않는다.
8. title은 구현할 업무 결과가 보이게 간결하게 작성한다. 원문에 두 결과가 없으면 억지로 2개를 만들지 않는다.

JSON만 반환한다. 설명이나 코드 블록을 붙이지 않는다.
{"issues":[{"title":"구현할 업무 결과","quote":"원문에 실제 등장하는 연속된 대표 구절"}]}"""


def _ask_llm_split(content: str, reason: str | None,
                   existing: list[ExistingRequirement] | None = None) -> list[rules.IssueCandidate]:
    """사내 LLM API로 이슈 분할을 요청한다. 환각 구절은 걸러낸다."""
    user = f"요구사항: {content}"
    if reason:
        user += f"\n참고 지시: {reason}"

    raw = PROVIDER.generate(_SPLIT_SYSTEM_PROMPT, user + _all_requirements(existing))
    parsed = _parse_json(raw)

    out: list[rules.IssueCandidate] = []
    for item in parsed.get("issues") or []:
        title = (item.get("title") or "").strip()
        quote = (item.get("quote") or "").strip()
        if not title or not quote or quote not in content:
            continue  # 원문에 없는 구절은 환각으로 보고 버린다.
        out.append(rules.IssueCandidate(title, quote))
    return out


# ── 산출물 4종(SWVOC·기능·비기능 요구사항·Detail Design) 생성 프롬프트 ──────────
#
# DESIGN.md 1.1(배경)·5.3(진행상황)에 적어 둔 프로젝트 도메인 지식을 그대로
# 시스템 프롬프트에 넣는다 — 이 맥락 없이 산출물을 생성하면 모듈명·용어가
# 프로젝트와 무관하게 뭉뚱그려진 결과가 나오기 쉽다.
_ARTIFACT_DOMAIN_CONTEXT = """[출력 언어]
JSON 키는 지정한 영문 그대로 두고, 업무 설명은 한국어로 쓴다.
[작성 원칙]
개발 이슈, 확정 요구사항, 제공된 관련 요구사항을 종합해 모든 업무 필드를 AI가 작성한다.
수치, 정책, 인명, 실제 코드 식별자를 근거 없이 만들지 않는다.
근거에 없는 특정 정보는 null이나 사용자 작성 요청 대신
"제공된 요구사항에 명시되지 않음"이라는 완성된 설명으로 기입한다.
가능한 동작은 요구사항의 조건과 순서에 맞춰 구체적으로 작성한다.
적용 여부, 검토 사항, 확인 필요 상태를 별도 필드로 출력하지 않는다."""

_VOC_PROMPT = f"""반도체 장비 소프트웨어 개발 이슈의 SWVOC를 작성한다.
{_ARTIFACT_DOMAIN_CONTEXT}
요청자 이름이 제공되지 않으면 요청자 필드에 "제공된 요구사항에 명시되지 않음"이라고 쓴다.
고객 요청 내용과 특이 사항은 요구사항 근거를 바탕으로 완성된 문장으로 쓴다.
JSON만 반환:
{{"requester":"요청자 또는 제공된 요구사항에 명시되지 않음",
"requestContent":"확정 본문의 구체적인 고객 요청",
"specialNotes":"관련 제약·특이 사항 또는 제공된 요구사항에 명시되지 않음",
"legacyExtras":{{}},"evidence":[{{"field":"requestContent","reqKey":"실제 요구사항 ID","quote":"원문 그대로의 구절"}}]}}"""

_FUNCTIONAL_PROMPT = f"""반도체 장비 소프트웨어 개발 이슈의 기능 요구사항 명세를 작성한다.
{_ARTIFACT_DOMAIN_CONTEXT}
기본·변형·예외 동작의 선행조건, 동작, 후행조건을 모두 문장으로 작성한다.
변형 또는 예외가 근거에 없으면 그 동작이 정의되지 않았다는 사실을 각 필드에 직접 서술한다.
근거 없는 오류 처리나 임의의 대기·재시도 정책은 추가하지 않는다.
JSON만 반환:
{{"overview":"기능 개요","constraintsNote":"요구사항의 제약 조건 또는 제공된 요구사항에 명시되지 않음",
"scenarios":[
{{"type":"BASIC","precondition":"기본 동작의 선행조건","scenario":"기본 처리 흐름","postcondition":"기본 처리 결과"}},
{{"type":"VARIANT","precondition":"변형 동작의 선행조건 또는 명시되지 않음","scenario":"변형 동작 또는 명시되지 않음","postcondition":"변형 결과 또는 명시되지 않음"}},
{{"type":"EXCEPTION","precondition":"예외 발생 조건 또는 명시되지 않음","scenario":"예외 처리 또는 명시되지 않음","postcondition":"예외 결과 또는 명시되지 않음"}}],
"legacyExtras":{{}},"evidence":[{{"field":"overview","reqKey":"실제 요구사항 ID","quote":"원문 그대로의 구절"}}]}}"""

_NONFUNCTIONAL_PROMPT = f"""반도체 장비 소프트웨어 개발 이슈의 비기능 요구사항을 작성한다.
{_ARTIFACT_DOMAIN_CONTEXT}
성능·가용성·신뢰성 등 요구사항에 실제로 명시된 품질 기준을 정리한다.
기본·변형·예외 동작의 선행조건, 동작, 후행조건을 모두 문장으로 작성한다.
근거에 없는 성능 수치나 장애 정책은 만들지 않고 그 정보가 명시되지 않았다고 서술한다.
JSON만 반환:
{{"overview":"품질 요구사항 개요","constraintsNote":"근거가 있는 제약 또는 제공된 요구사항에 명시되지 않음",
"scenarios":[
{{"type":"BASIC","precondition":"기본 조건","scenario":"품질 기준의 기본 동작","postcondition":"기본 결과"}},
{{"type":"VARIANT","precondition":"변형 조건 또는 명시되지 않음","scenario":"변형 동작 또는 명시되지 않음","postcondition":"변형 결과 또는 명시되지 않음"}},
{{"type":"EXCEPTION","precondition":"예외 조건 또는 명시되지 않음","scenario":"예외 동작 또는 명시되지 않음","postcondition":"예외 결과 또는 명시되지 않음"}}],
"legacyExtras":{{}},"evidence":[{{"field":"overview","reqKey":"실제 요구사항 ID","quote":"원문 그대로의 구절"}}]}}"""

_DETAIL_DESIGN_PROMPT = f"""반도체 장비 소프트웨어 개발 이슈의 상세 설계를 작성한다.
{_ARTIFACT_DOMAIN_CONTEXT}
근거에 있는 역할과 흐름으로 클래스 다이어그램 및 변경 전·후 시퀀스 다이어그램을
Mermaid 코드로 완성한다. 실제 구현 정보가 없으면 개념 설계안임을 description에 명시한다.
변경 전 흐름의 근거가 없으면 그 사실을 Mermaid Note 하나로 표현하고 임의의 흐름을 만들지 않는다.
Mermaid 코드의 개행은 JSON 문자열 규칙대로 \\n으로 쓴다.
JSON만 반환:
{{"description":"요구사항 근거에 따른 개념 설계 설명",
"classDiagram":"classDiagram\\n    class 업무개념 {{\\n      +근거속성\\n    }}",
"sequenceDiagramAsIs":"sequenceDiagram\\n    participant 검토자\\n    Note over 검토자: 변경 전 처리 흐름은 제공된 자료에 명시되지 않음",
"sequenceDiagramToBe":"sequenceDiagram\\n    participant 요청자\\n    participant 처리자\\n    요청자->>처리자: 근거가 있는 업무 동작",
"legacyExtras":{{}},"evidence":[{{"field":"description","reqKey":"실제 요구사항 ID","quote":"원문 그대로의 구절"}}]}}"""

_ARTIFACT_PROMPTS = {
    "voc": _VOC_PROMPT,
    "functional": _FUNCTIONAL_PROMPT,
    "nonfunctional": _NONFUNCTIONAL_PROMPT,
    "detail-design": _DETAIL_DESIGN_PROMPT,
}


_ARTIFACT_LABELS = {
    "voc": "SWVOC", "functional": "기능 요구사항",
    "nonfunctional": "비기능 요구사항", "detail-design": "상세 설계",
}


def _ask_llm_artifact(type_: str, title: str, quote: str, requirement_content: str,
                      reason: str | None, existing: list[ExistingRequirement] | None = None,
                      req_key: str = "TARGET", issue_content: dict | None = None,
                      current_content: dict | None = None) -> dict:
    """Generate a document, or revise its saved version with a focused request."""
    user = f"개발 이슈 제목: {title}\n이 이슈가 커버하는 요구사항 구절: {quote}\n근거 요구사항 전문:\n{requirement_content}"
    user += _all_requirements(existing)
    revision_rule = ""
    if reason and current_content is not None:
        user += "\n현재 산출물 유형: " + _ARTIFACT_LABELS[type_]
        user += "\n현재 저장된 산출물 JSON:\n" + validation.checked_context(current_content)
        user += "\n사용자 수정 요청:\n" + reason
        revision_rule = ("\n현재 산출물 JSON을 바탕으로 수정한다. 사용자 요청에 여러 산출물 유형이 "
                         "언급돼 있더라도 현재 산출물 유형에 해당하는 지시만 적용한다. "
                         "요청하지 않은 기존 내용은 유지하고 비어 있는 업무 필드는 "
                         "확정 요구사항에 근거해 완성한다. 근거 없는 수치·정책은 "
                         "추측하지 않고 자료에 명시되지 않았다고 설명한다. "
                         "해당 유형의 완성된 산출물 하나만 반환한다.")
    elif reason:
        user += f"\n재생성 시 참고할 내용: {reason}"

    user += "\n대상 요구사항 ID: " + req_key
    allowed_req_keys = list(dict.fromkeys([req_key, *(e.reqKey for e in (existing or []))]))
    user += "\n근거 인용에 사용할 수 있는 요구사항 ID: " + json.dumps(allowed_req_keys, ensure_ascii=False)
    if isinstance(quote, str) and quote and quote in requirement_content:
        user += "\n대상 요구사항에서 그대로 인용할 수 있는 구절: " + json.dumps(quote, ensure_ascii=False)
    user += "\n개발 이슈 본문:\n" + validation.checked_context({"issueContent": issue_content or {}})
    validation.checked_context(user)
    evidence_rule = ('\n위 JSON 예시의 evidence는 반드시 출력한다. field는 근거를 연결할 실제 JSON 필드 경로'
                     '(예: scenarios[0].precondition), reqKey는 입력에 있는 실제 요구사항 ID, '
                     'quote는 해당 요구사항 본문에 연속으로 존재하는 원문 구절이다. '
                     '예시의 "실제 요구사항 ID"나 "원문 그대로의 구절"은 값으로 복사하지 않는다. '
                     '품질 기준이 원문에 없다면 비기능 요구사항에 임의의 수치나 동작을 만들지 말고 '
                     '명시되지 않았다고 서술한다. 이 경우 overview에는 대상 요구사항의 범위를 인용할 수 있다. '
                     '실제 이슈 본문의 범위와 제약을 반영하고 수치·단위·이상/초과/이하/미만을 유지한다.')
    raw = PROVIDER.generate(_ARTIFACT_PROMPTS[type_] + evidence_rule + revision_rule, user)
    return _parse_json(raw)

def _parse_json(text: str) -> dict:
    """모델이 앞뒤에 군더더기를 붙여도 첫 JSON 객체를 뽑아 파싱한다.

    사내 LLM API 에는 응답 형식을 JSON으로 강제하는 옵션이 없어서, 설명 문장이
    섞여 오는 경우를 여기서 흡수한다.
    """
    try:
        parsed = json.loads(text)
    except Exception:
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            return {}
        try:
            parsed = json.loads(text[start:end + 1])
        except Exception:
            return {}
    return parsed if isinstance(parsed, dict) else {}


artifact_review.provider = PROVIDER
artifact_review.parse_json = _parse_json
app.include_router(artifact_review.router)

class ArtifactValidationRequest(ArtifactGenerateRequest):
    content: dict

@app.post('/artifacts/validate')
def validate_artifact(req: ArtifactValidationRequest):
    content = json.loads(json.dumps(req.content))
    sources = {e.reqKey:e.content for e in req.existing}
    sources[req.reqKey] = req.requirementContent
    errors = []
    if not artifacts.is_valid_v2_shape(req.type, content): errors.append('산출물 필수 필드가 누락되었습니다.')
    errors += validation.validate_evidence(content, sources)
    errors += validation.numeric_concerns(content, '\n'.join(sources.values()))
    content.setdefault('legacyExtras',{})['quality']={'status':'NEEDS_REVIEW' if errors else 'GROUNDED','concerns':errors}
    return {'valid':not errors,'content':content,'concerns':errors}


class ClarificationAnswerRequest(BaseModel):
    content: str
    targetSpan: str
    question: str
    answer: str = Field(min_length=1, max_length=4000)
    proposals: list[dict] = Field(default_factory=list)
    glossary: list[GlossaryTerm] = Field(default_factory=list)


@app.post('/clarify-answer')
def clarify_answer(req: ClarificationAnswerRequest):
    import intake
    if not req.targetSpan or req.targetSpan not in req.content:
        raise HTTPException(status_code=409, detail='질문 대상 문장이 변경되었습니다.')
    try:
        replacement=intake.answer_replacement(req.content,req.targetSpan,req.question,req.answer,
            req.proposals,[t.model_dump() for t in req.glossary],PROVIDER,_parse_json)
        if replacement==req.targetSpan: raise ValueError('답변을 반영해 문장을 구체화하지 못했습니다. 답변을 확인해주세요.')
        return {'replacement':replacement}
    except ProviderError as error:
        upstream=error.upstream_status
        if upstream is None and error.code.startswith('HTTP_'):
            try: upstream=int(error.code[5:])
            except ValueError: pass
        phase='모델 목록 조회' if error.stage=='model_discovery' else '문장 작성 요청'
        if error.code=='TIMEOUT':
            status,message=504,f'사내 AI의 {phase} 응답이 제한 시간을 초과했습니다.'
        elif upstream is not None:
            status=502 if 400<=upstream<500 and upstream!=429 else 503
            message=f'사내 AI가 {phase}에 HTTP {upstream}을 반환했습니다.'
            if error.parameter: message+=f' 확인할 요청 항목: {error.parameter}.'
        elif error.code in {'INVALID_RESPONSE','MODEL_DISCOVERY_FAILED'}:
            status,message=502,f'사내 AI의 {phase} 결과 형식이 올바르지 않습니다.'
        else:
            status,message=503,f'사내 AI에 연결하지 못했습니다. 처리 단계: {phase}.'
        log.warning('AI answer failed path=/clarify-answer stage=%s code=PROVIDER_%s upstreamStatus=%s parameter=%s',error.stage,error.code,upstream,error.parameter)
        raise HTTPException(status_code=status,detail={'code':'PROVIDER_'+error.code,'stage':error.stage,'upstreamStatus':upstream,'retryable':error.retryable,'message':message+' 입력한 답변은 유지됩니다.'})
    except intake.AnswerGenerationError as error:
        log.warning('AI answer failed path=/clarify-answer code=ANSWER_GENERATION')
        raise HTTPException(status_code=502,detail={'code':'ANSWER_GENERATION','message':str(error)})
    except ValueError as error:
        log.warning('AI answer not applied path=/clarify-answer code=ANSWER_NOT_APPLIED')
        raise HTTPException(status_code=422,detail={'code':'ANSWER_NOT_APPLIED','message':str(error)})
    except Exception as error:
        log.error('AI answer failed path=/clarify-answer code=ANSWER_INTERNAL type=%s',type(error).__name__)
        raise HTTPException(status_code=500,detail={'code':'ANSWER_INTERNAL','message':'답변 처리 중 오류가 발생했습니다. 입력은 유지됩니다. 다시 시도해주세요.'})
