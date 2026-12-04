"""Contextual findings and precise, opt-in edits. Offsets on the wire are UTF-16."""
from __future__ import annotations
import re
import json
import logging
import unicodedata
from difflib import SequenceMatcher
from dataclasses import dataclass, field
import rules

log = logging.getLogger("ai-model.review")

MARKER = re.compile(r"⟦[^⟧]+⟧")


def parse_findings_response(raw: str, parse_json):
    """Accept explicit no-issue answers without treating an absent answer as success."""
    text = raw.strip()
    unfenced = re.sub(r'^```(?:json)?\s*|\s*```$', '', text, flags=re.I).strip()
    try:
        value = json.loads(unfenced)
    except (ValueError, TypeError):
        value = parse_json(text)
    if isinstance(value, list):
        # Some models omit the object wrapper when there are zero findings.
        if not value:
            return {'findings': []}
        if all(isinstance(row, dict) and 'targetSpan' in row for row in value):
            return {'findings': value}
    if isinstance(value, dict) and 'findings' in value:
        if value['findings'] is None:
            return dict(value, findings=[])
        if isinstance(value['findings'], list):
            return value
    # Only explicit, standalone no-issue statements count. Blank, {}, broken JSON,
    # and generic success messages require a structured retry, never a clean bill.
    normalized = re.sub(r'[\s.!。]', '', unfenced).casefold()
    if normalized in {
        '수정할사항이없습니다', '수정할사항없음', '수정사항없음', '수정사항이없습니다',
        '검토항목이없습니다', '검토항목없음', '변경할사항이없습니다', '문제없음', '문제가없습니다',
        'nofindings', 'noissues', 'noissuesfound', 'nochangesneeded',
    }:
        return {'findings': []}
    raise ValueError('검토 결과 목록 누락 또는 형식 오류')


def generate_findings(provider, system: str, user: str, parse_json, validate=None, diagnostic_context=None, prepare=None):
    """Retry an absent/malformed answer once, preserving all review context."""
    from providers.base import ProviderError
    for attempt in range(2):
        try:
            raw = provider.generate(system, user)
            parsed = parse_findings_response(raw, parse_json)
            if prepare is not None:
                parsed = prepare(parsed)
            if validate is not None:
                validate(parsed)
            return parsed
        except ProviderError as error:
            if attempt or error.code != 'INVALID_RESPONSE':
                raise
        except FindingValidationError as error:
            context = diagnostic_context or {}
            for issue in error.issues:
                log.warning('AI review finding rejected analysisId=%s batch=%s attempt=%s finding=%s code=%s details=%s',
                    context.get('analysisId', 'unknown'), context.get('batch', 'unknown'), attempt + 1,
                    issue['findingIndex'], issue['code'], json.dumps(issue, ensure_ascii=False))
            if attempt:
                raise
            system += '\n직전 응답의 검증 실패 항목입니다. 원래 검토 문맥을 유지하고 해당 필드를 규격에 맞춰 다시 작성하세요: ' + json.dumps(error.issues, ensure_ascii=False)
        except (ValueError, TypeError, AttributeError):
            if attempt:
                raise
        system += '\nfindingType과 operation은 허용값 각각 하나만 사용하세요. |로 값을 묶지 마세요. targetId는 전달된 targetSpans 목록에서 그대로 선택하세요. 원문 인용 방식으로 응답한다면 targetSpan은 현재 본문에 한 번만 등장하는 500자 이내 원문을 그대로 복사하세요. interpretations와 유효한 proposals를 포함하세요. 응답 형식을 다시 확인하세요. JSON 객체만 반환하세요. 수정할 문제가 없으면 반드시 {"findings":[]}를 반환하세요. 빈 응답이나 설명 문장을 반환하지 마세요.'


def source_targets(content):
    """Build exact source excerpts; the model selects IDs instead of retyping text."""
    targets, seen = [], set()
    for text, offset in sentences(content):
        for relative in ([0] if len(text) <= 500 else range(0, len(text), 400)):
            start, end = offset + relative, offset + min(relative + 500, len(text))
            # Add original context to disambiguate repeated short sentences.
            while content.count(content[start:end]) > 1 and end - start < 500:
                remaining = 500 - (end - start)
                left = min(start, min(20, remaining))
                right = min(len(content) - end, min(20, remaining - left))
                if not left and not right:
                    break
                start, end = start - left, end + right
            span = content[start:end]
            if (start, end) not in seen:
                seen.add((start, end))
                targets.append({'targetId': f'T{len(targets) + 1:04}', 'text': span})
            if relative + 500 >= len(text):
                break
    return targets


SAFETY_RE = re.compile(r'(?:SOC|SoC|배터리|전압|전류|속도|하중|온도|안전거리|비상정지|EMO|인터락|충돌방지)')
STYLE_NIT_RE = re.compile(r'(?:맞춤법|띄어쓰기|오탈자|문체가|문장이\s*어색|가독성|매끄럽게|간결하게\s*다듬)')
TECH_SIGNAL_RE = re.compile(r'(?:예외|오류|에러|충돌|상충|범위|경계|기준|조건|동작|타임아웃|대기|수치|모드|권한|복구|재시도|누락|알람|취소|이관|첨부|불일치|재기동|동률|동시)')
DOC_GAP_PREFIX = '[문서 전체 누락] '


def _snap_attachment_quote(quote, text: str) -> str | None:
    if not isinstance(quote, str) or not quote.strip() or not isinstance(text, str) or not text:
        return None
    if quote in text:
        return quote
    stripped = quote.strip().strip('"\'“”‘’')
    if stripped and stripped in text:
        return stripped
    tokens = re.findall(r'\S+', stripped)
    if not tokens:
        return None
    pattern = r'\s+'.join(re.escape(tok) for tok in tokens)
    match = re.search(pattern, text)
    return text[match.start():match.end()] if match else None


def bind_source_targets(raw, targets, content=None, existing=None, attachments=None):
    """Resolve only known IDs to exact source text; never fuzzy-match model prose."""
    source = {row['targetId']: row['text'] for row in targets}
    last_target_text = targets[-1]['text'] if targets else ''
    rows, row_indices, issues = [], [], []
    for index, row in enumerate(raw['findings'], 1):
        if not isinstance(row, dict) or 'targetId' not in row:
            rows.append(row)  # Exact-quote clients retain the existing validation path.
            row_indices.append(index)
            continue
        target_id = row['targetId']
        if target_id == 'T0000' and last_target_text:
            # Document-level omission anchor: safely append after the last non-empty span.
            fixed_proposals = []
            for p in (row.get('proposals') or [])[:4]:
                if isinstance(p, dict) and isinstance(p.get('after'), str) and p['after'].strip():
                    after_text = p['after']
                    if not after_text.startswith('\n'):
                        after_text = '\n' + after_text.lstrip()
                    fixed_proposals.append(dict(p, operation='INSERT_AFTER', after=after_text))
            reason_text = str(row.get('reason') or '')
            if reason_text and not reason_text.startswith(DOC_GAP_PREFIX):
                reason_text = DOC_GAP_PREFIX + reason_text
            rows.append(dict(row, targetSpan=last_target_text, reason=reason_text,
                             proposals=fixed_proposals if fixed_proposals else (row.get('proposals') or []),
                             _docGap=True))
            row_indices.append(index)
            continue
        if not isinstance(target_id, str) or target_id not in source:
            issues.append({'findingIndex': index, 'code': 'TARGET_ID_UNKNOWN', 'field': 'targetId',
                           'targetId': _preview(target_id), 'availableTargetCount': len(source)})
            continue
        rows.append(dict(row, targetSpan=source[target_id]))
        row_indices.append(index)
    if issues:
        valid = []
        if content is not None:
            try:
                validate_findings({'findings': rows}, content, existing or [], attachments=attachments)
                valid = model_findings({'findings': rows}, content, existing or [], attachments=attachments)
            except FindingValidationError as error:
                valid = error.findings
                issues.extend(dict(issue, findingIndex=row_indices[issue['findingIndex'] - 1]) for issue in error.issues)
        raise FindingValidationError(valid, issues)
    return dict(raw, findings=rows)


class FindingValidationError(ValueError):
    def __init__(self, findings, issues=None):
        super().__init__('INVALID_FINDING')
        self.findings = findings
        self.issues = issues or []


def _preview(value, limit=180):
    if value is None:
        return None
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return text[:limit] + ('…' if len(text) > limit else '')


def _target_mismatch_details(span, content):
    # Diagnostic comparisons only: they never change matching or acceptance.
    compact = lambda text: re.sub(r'\s+', '', text)
    match = SequenceMatcher(None, span[:500], content[:20000]).find_longest_match()
    start = max(match.b - match.a, 0)
    return {
        'targetSpanPreview': _preview(span),
        'closestSourcePreview': _preview(content[start:start + min(len(span) + 40, 220)]),
        'exactOccurrences': content.count(span),
        'matchesIgnoringWhitespace': bool(compact(span)) and compact(span) in compact(content),
        'matchesAfterUnicodeNFC': unicodedata.normalize('NFC', span) in unicodedata.normalize('NFC', content),
    }


def _model_filter_details(row, content, existing, attachments=None):
    """Describe the existing model_findings guards without changing them."""
    category = rules.normalize_type(row.get('findingType'))
    if category is None or category not in rules.ALL_TYPES:
        return 'FINDING_TYPE_UNSUPPORTED', {'findingType': _preview(row.get('findingType'))}
    key = row.get('conflictReqKey')
    other = next((r for r in existing if r['reqKey'] == key), None)
    quote = row.get('conflictQuote')
    if key and not other:
        return 'CONFLICT_REQUIREMENT_NOT_IN_BATCH', {'conflictReqKey': _preview(key), 'availableReqKeys': [r['reqKey'] for r in existing]}
    if key and not quote:
        return 'CONFLICT_QUOTE_MISSING', {'conflictReqKey': _preview(key)}
    if key and quote not in other['content']:
        return 'CONFLICT_QUOTE_NOT_FOUND', {'conflictReqKey': _preview(key), **_target_mismatch_details(quote, other['content'])}
    if category == rules.T_CONFLICT and not other:
        return 'CONFLICT_REQUIREMENT_MISSING', {'conflictReqKey': _preview(key)}
    if category == rules.T_CONFLICT and not row.get('sameCondition'):
        return 'CONFLICT_SAME_CONDITION_MISSING', {'conflictReqKey': _preview(key)}
    att_name = row.get('attachmentName')
    att_quote = row.get('attachmentQuote')
    if att_name or att_quote:
        att_map = {a['fileName']: a.get('text', '') for a in (attachments or []) if isinstance(a, dict) and a.get('fileName')}
        if not att_name or att_name not in att_map:
            return 'ATTACHMENT_NOT_FOUND', {'attachmentName': _preview(att_name)}
        if not _snap_attachment_quote(att_quote, att_map[att_name]):
            return 'ATTACHMENT_QUOTE_NOT_FOUND', {'attachmentName': _preview(att_name), 'attachmentQuote': _preview(att_quote)}
    return 'MODEL_FINDING_FILTERED', {}


def _proposal_filter_details(proposals):
    details = []
    for index, proposal in enumerate(proposals[:4], 1):
        operation, after = proposal.get('operation', 'REPLACE'), str(proposal.get('after', ''))
        if operation not in ('REPLACE', 'INSERT_BEFORE', 'INSERT_AFTER', 'DELETE'):
            code = 'PROPOSAL_OPERATION_UNSUPPORTED'
        elif operation != 'DELETE' and not after.strip():
            code = 'PROPOSAL_AFTER_EMPTY'
        elif len(after) > 6000:
            code = 'PROPOSAL_AFTER_TOO_LONG'
        else:
            code = 'PROPOSAL_FILTERED'
        details.append({'proposalIndex': index, 'code': code, 'operation': _preview(operation), 'afterLength': len(after)})
    return details


def _is_style_nit(row: dict) -> bool:
    reason = str(row.get('reason') or '')
    return bool(STYLE_NIT_RE.search(reason) and not TECH_SIGNAL_RE.search(reason))


def validate_findings(raw, content, existing, attachments=None):
    """Original validation decisions, with the precise rejection reasons attached."""
    valid, invalid, issues = [], False, []
    def reject(index, row, code, field=None, **details):
        issue = {'findingIndex': index, 'code': code, 'field': field}
        if isinstance(row, dict):
            issue.update(findingType=_preview(row.get('findingType')), targetSpanPreview=_preview(row.get('targetSpan')))
        issue.update(details)
        issues.append(issue)

    for index, row in enumerate(raw['findings'], 1):
        if isinstance(row, dict) and row.get('findingType') == rules.T_REFERENCE:
            continue
        if not isinstance(row, dict) or not isinstance(row.get('targetSpan'), str):
            invalid = True
            reject(index, row, 'FINDING_NOT_OBJECT' if not isinstance(row, dict) else 'TARGET_SPAN_NOT_STRING',
                   'finding' if not isinstance(row, dict) else 'targetSpan', actualType=type(row).__name__ if not isinstance(row, dict) else type(row.get('targetSpan')).__name__)
            continue
        span = row['targetSpan']
        if not span or span not in content:
            invalid = True
            reject(index, row, 'TARGET_SPAN_EMPTY' if not span else 'TARGET_SPAN_NOT_FOUND', 'targetSpan',
                   **(_target_mismatch_details(span, content) if span else {}))
            continue
        if not row.get('_docGap') and (heading(span) or scope_note(span)):
            continue
        if _is_style_nit(row):
            continue
        if len(span) > 500 or content.count(span) != 1 or not row.get('interpretations'):
            invalid = True
            if len(span) > 500:
                reject(index, row, 'TARGET_SPAN_TOO_LONG', 'targetSpan', actualLength=len(span), maximumLength=500)
            if content.count(span) != 1:
                reject(index, row, 'TARGET_SPAN_NOT_UNIQUE', 'targetSpan', exactOccurrences=content.count(span))
            if not row.get('interpretations'):
                reject(index, row, 'INTERPRETATIONS_MISSING', 'interpretations', actualType=type(row.get('interpretations')).__name__)
            continue
        proposals = row.get('proposals', [])
        if not isinstance(proposals, list) or any(not isinstance(p, dict) for p in proposals):
            invalid = True
            reject(index, row, 'PROPOSALS_NOT_ARRAY' if not isinstance(proposals, list) else 'PROPOSAL_NOT_OBJECT', 'proposals',
                   actualType=type(proposals).__name__, itemTypes=[type(p).__name__ for p in proposals] if isinstance(proposals, list) else [])
            continue
        try:
            checked = model_findings({'findings': [row]}, content, existing, attachments=attachments)
        except (ValueError, TypeError, AttributeError) as error:
            invalid = True
            reject(index, row, 'MODEL_FINDING_EXCEPTION', exceptionType=type(error).__name__, exceptionMessage=_preview(str(error)),
                   fieldTypes={key: type(value).__name__ for key, value in row.items()})
            continue
        if not checked or (proposals and not checked[0].proposals):
            invalid = True
            if not checked:
                code, details = _model_filter_details(row, content, existing, attachments=attachments)
                reject(index, row, code, **details)
            else:
                reject(index, row, 'NO_VALID_PROPOSALS', 'proposals', proposals=_proposal_filter_details(proposals))
            continue
        valid.extend(checked)
    if invalid:
        raise FindingValidationError(valid, issues)


def utf16(text: str) -> int:
    return len(text.encode('utf-16-le')) // 2


def sentences(content: str):
    for match in re.finditer(r"[^\n]+", content):
        for piece in re.finditer(r".+?(?:[.!?](?!\d)|$)", match.group()):
            text = piece.group().strip()
            if text:
                yield text, match.start() + piece.start() + len(piece.group()) - len(piece.group().lstrip())


def heading(text: str) -> bool:
    if re.search(r'(?:SOC|SoC|주기|시간|제한|최소|최대).*?\d+\s*(?:%|ms|초|분|회)', text):
        return False
    return not re.search(r"한다|된다|해야|하면|이면|시킨다|합니다|처리하|전환하|기록하|선택하|재시도|수행하|설정하|포함하|보고하|기다린다|허용", text)


def scope_note(text: str) -> bool:
    """Scope and administrative agreements are not executable behaviour."""
    return bool(re.search(r'(?:범위.{0,20}(?:제외|포함하지|해당하지)|별도(?:로)?\s*협의|본 문서.{0,20}(?:다루지|제외)|out of scope)', text, re.I))


@dataclass
class Finding:
    finding_type: str
    target_span: str
    reason: str
    suggestion: str
    conflict_req_key: str | None = None
    severity: str = 'ADVISORY'
    proposals: list[dict] = field(default_factory=list)
    interpretations: str = ''
    conflict_quote: str | None = None
    span_start: int = 0
    span_end: int = 0
    question_text: str = ''
    options: list[str] = field(default_factory=list)

    def to_dict(self):
        return dict(findingType=self.finding_type, targetSpan=self.target_span,
                    reason=self.reason, suggestion=self.suggestion, conflictReqKey=self.conflict_req_key,
                    severity=self.severity, proposals=self.proposals, interpretations=self.interpretations,
                    conflictQuote=self.conflict_quote, spanStart=self.span_start, spanEnd=self.span_end, questionText=self.question_text, options=self.options)


def make(content, text, offset, kind, reason, suggestion, after=None, **kwargs):
    proposals = []
    if after is not None:
        proposals = [dict(label='템플릿 적용' if MARKER.search(after) else '제안 적용', operation='REPLACE',
                          before=text, after=after, start=utf16(content[:offset]),
                          end=utf16(content[:offset + len(text)]), needsInput=bool(MARKER.search(after)))]
    return Finding(kind, text, reason, suggestion, proposals=proposals,
                   span_start=utf16(content[:offset]), span_end=utf16(content[:offset + len(text)]), **kwargs)


def detect(content: str, existing: list[dict] | None = None, definitions: str = ""):
    existing = existing or []
    result = []
    known = {r['reqKey'].casefold(): r for r in existing}
    for text, offset in sentences(content):
        if heading(text) or scope_note(text):
            continue
        refs = rules._REQ_REFERENCE.findall(text)
        reference_text = '\n'.join(known[r.casefold()]['content'] for r in refs if r.casefold() in known)
        other_context = content[:offset] + content[offset + len(text):] + '\n' + reference_text + '\n' + definitions
        context_text = '\n'.join([content, reference_text, definitions])
        logic = re.search(r'([A-Za-z가-힣0-9_]+)\s*또는\s*([A-Za-z가-힣0-9_]+)\s*및\s*([A-Za-z0-9_]+|[가-힣]+?)(?=이면|일 때|인 경우|\s|[,.])', text)
        if logic and not re.search(r'모두|중 하나|괄호|\(', text):
            a, b, c = logic.groups()
            f = make(content, text, offset, rules.T_CONJ,
                     'OR와 AND의 우선순위가 명시되지 않아 전환 결과가 달라집니다.',
                     '조건식을 선택하세요. AI가 우선순위를 임의로 정하지 않습니다.',
                     interpretations=f'{a}=참, {b}=거짓, {c}=거짓일 때 (A OR B) AND C는 거짓, A OR (B AND C)는 참입니다.')
            for label, replacement in [(f'({a} 또는 {b}) 그리고 {c}', f'({a} 또는 {b}) 그리고 {c}'),
                                       (f'{a} 또는 ({b} 그리고 {c})', f'{a} 또는 ({b} 그리고 {c})')]:
                f.proposals.append(dict(label=label, operation='REPLACE', before=text,
                    after=text[:logic.start()]+replacement+text[logic.end():], start=f.span_start,
                    end=f.span_end, needsInput=False))
            result.append(f)
        if '응답' in text and '재시도' in text and not re.search(r'\d+\s*(ms|초|분)|대기시간|타임아웃|주기', text + other_context):
            result.append(make(content, text, offset, rules.T_TIME,
                '응답을 언제까지 기다린 뒤 재시도하는지 기준이 없어 같은 지연에 대해 동작이 달라집니다.',
                '고객이 정한 대기시간과 재시도 정책을 입력하세요. 기존 공통 정책이 있으면 참조하세요.',
                '요청 전송 후 ⟦응답 대기시간(ms): 입력 필요⟧ 이내에 응답이 없으면 '
                '⟦재시도 간격(ms): 입력 필요⟧마다 최대 ⟦재시도 횟수: 입력 필요⟧회 재시도한다. '
                '이후 ⟦실패 처리 정책: 입력 필요⟧에 따른다.'))
        for phrase, kind, reason, question, _ in rules.PHRASE_RULES:
            if phrase in ('및', '등을', '담당자가', '관련 부서') or phrase not in text:
                continue
            # A definition or explicit reference supplies context; do not flag its reuse.
            if refs and reference_text:
                continue
            if re.search(re.escape(phrase) + r'.{0,80}(정의|기준|란|의미|=)', other_context):
                continue
            if phrase in ('가용한 AMR', '가용 AMR') and re.search(r'가용[^.\n]{0,80}(?:IDLE|정의|상태|SOC|SoC)', context_text):
                continue
            if phrase == 'SoC 최소값' and re.search(r'(?:SoC|SOC|배터리).{0,25}\d+\s*%\s*(?:이상|초과)|(?:SoC|SOC|배터리).{0,20}최소.{0,12}\d+\s*%', context_text):
                continue
            if phrase == '가장 가까운' and re.search(r'경로거리|직선거리|맨해튼|거리 기준', context_text):
                continue
            if phrase in ('즉시', '신속히', '주기적으로', '가능한 한 빠르게') and re.search(r'\d+\s*(ms|초|분)', context_text):
                continue
            replacements = {'SoC 최소값': '⟦최소 SOC(%): 입력 필요⟧',
                            '주기적으로': '⟦주기(ms): 입력 필요⟧마다',
                            '즉시': '⟦허용 지연시간(ms): 입력 필요⟧ 이내에',
                            '신속히': '⟦처리시간(ms): 입력 필요⟧ 이내에',
                            '가장 가까운': '⟦거리 계산 기준: 입력 필요⟧으로 가장 가까운',
                            '필요 시': '⟦발생 조건: 입력 필요⟧일 때',
                            '이상 발생 시': '⟦이상 판정 조건: 입력 필요⟧일 때',
                            '가용한 AMR': '⟦가용 판정 조건: 입력 필요⟧을 만족하는 AMR',
                            '가용 AMR': '⟦가용 판정 조건: 입력 필요⟧을 만족하는 AMR'}
            after = text.replace(phrase, replacements.get(phrase, f'⟦{phrase}의 구체적 기준: 입력 필요⟧'), 1)
            result.append(make(content, text, offset, kind, reason, question, after))
        if 'AMR' in text and ('매칭' in content):
            if '맨해튼 거리' in text and not any(x in content for x in ('작업 시작 위치', '요청 위치', '목적지', '도착 위치')):
                result.append(make(content, text, offset, rules.T_QUANT, '거리 계산의 출발점과 도착점이 없어 같은 거리값을 재현할 수 없습니다.',
                    '거리 계산의 양 끝점을 입력하세요.', text.replace('맨해튼 거리', '⟦출발 위치: 입력 필요⟧와 ⟦도착 위치: 입력 필요⟧ 사이의 맨해튼 거리')))
            if '선택한다' in text and not re.search(r'후보가 없|AMR이 없|대기|재시도|매칭 실패', context_text):
                result.append(make(content, text, offset, rules.T_BOUNDARY, '조건을 만족하는 AMR이 한 대도 없을 때 매칭 요청의 결과가 정의되지 않았습니다.',
                    '후보가 없을 때의 동작을 정하세요.', text + ' 후보가 없으면 ⟦매칭 실패/대기 정책: 입력 필요⟧에 따른다.'))
        if 'SoC 높은 순' in text and not re.search(r'동률|같으면|동일하면|같은 경우', context_text):
            result.append(make(content, text, offset, rules.T_BOUNDARY, '거리와 SoC가 모두 같을 때 최종 선택 기준이 없습니다.',
                '동률 처리 기준을 입력하세요.', text + ' 동률이면 ⟦최종 선택 기준: 입력 필요⟧으로 정한다.'))
    result.extend(soc_conflicts(content, existing))
    return dedupe(result)


def soc_policies(content):
    for text, offset in sentences(content):
        if heading(text) or scope_note(text):
            continue
        m = re.search(r'(?:SOC|SoC|배터리(?: 잔량)?).{0,12}?(\d+(?:\.\d+)?)\s*%\s*(이상|초과|이하|미만)', text)
        scope = '매칭' if re.search(r'매칭|후보', text) else ('충전' if '충전' in text else None)
        if m and scope:
            yield text, offset, m, scope


def soc_conflicts(content, existing):
    out = []
    for text, offset, mine, scope in soc_policies(content):
        for row in existing:
            for quote, _, other, other_scope in soc_policies(row['content']):
                # Exceptions require contextual review instead of keyword-only contradiction claims.
                if scope != other_scope or re.search(r'예외|단,|경우에|때에는', text + quote):
                    continue
                if mine.group(1, 2) == other.group(1, 2):
                    continue
                f = make(content, text, offset, rules.T_CONFLICT,
                    f'{row["reqKey"]}와 같은 {scope} SOC 기준이 다릅니다: {other.group(1)}% {other.group(2)} ↔ {mine.group(1)}% {mine.group(2)}.',
                    '기존 기준을 적용하거나 새 합의에 따라 원문을 유지하고 기존 요구사항을 별도로 수정하세요.',
                    text[:mine.start(1)] + other.group(1) + '% ' + other.group(2) + text[mine.end(2):],
                    conflict_req_key=row['reqKey'], conflict_quote=quote,
                    severity='ADVISORY')
                # A deterministic rule cannot infer equivalent application conditions from keywords.
                # Only an otherwise identical policy can be a mandatory contradiction here.
                lhs = re.sub(r'\s+', '', text[:mine.start(1)] + '#' + text[mine.end(2):]).casefold()
                rhs = re.sub(r'\s+', '', quote[:other.start(1)] + '#' + quote[other.end(2):]).casefold()
                if lhs == rhs and (row.get('state') == 'CONFIRMED' or bool(row.get('version'))):
                    f.severity = 'BLOCKING'
                f.proposals[0]['label'] = f'{row["reqKey"]} 기준 적용'
                out.append(f)
    return out


def dedupe(findings):
    out = []
    for f in findings:
        match_idx = None
        for idx, old in enumerate(out):
            if old.finding_type != f.finding_type or old.span_start != f.span_start or old.conflict_req_key != f.conflict_req_key:
                continue
            if old.reason == f.reason or SequenceMatcher(None, old.reason, f.reason).ratio() >= 0.72:
                match_idx = idx
                break
        if match_idx is None:
            out.append(f)
        elif (f.interpretations and f.proposals) and not (out[match_idx].interpretations and out[match_idx].proposals):
            out[match_idx] = f
    return out


_PRIORITY_ORDER = {
    rules.T_CONFLICT: 1,
    rules.T_BOUNDARY: 2,
    rules.T_WHEN: 3,
    rules.T_QUANT: 4,
    rules.T_SUBJECT: 5,
}


def prioritize_and_cap(findings, *, max_total: int = 8, max_doc_gaps: int = 2):
    """Rank verified findings by engineering impact and cap volume to prevent UI noise."""
    def sort_key(f: Finding):
        is_blocking = 0 if f.severity == 'BLOCKING' else 1
        is_doc_gap = 1 if DOC_GAP_PREFIX in f.reason else 0
        type_rank = _PRIORITY_ORDER.get(f.finding_type, 9)
        return (is_blocking, is_doc_gap, type_rank, f.span_start)

    ranked = sorted(dedupe(findings), key=sort_key)
    kept, doc_gaps = [], 0
    for f in ranked:
        if len(kept) >= max_total:
            break
        if DOC_GAP_PREFIX in f.reason:
            if doc_gaps >= max_doc_gaps:
                continue
            doc_gaps += 1
        kept.append(f)
    return kept


def model_findings(raw: dict, content: str, existing: list[dict], attachments: list[dict] | None = None):
    """Reject ungrounded locations, hallucinations, style nitpicks, and unconstrained safety numbers."""
    out = []
    sources = {r['reqKey']: r for r in existing}
    att_map = {a['fileName']: a.get('text', '') for a in (attachments or []) if isinstance(a, dict) and a.get('fileName')}
    for row in raw.get('findings', []):
        if not isinstance(row, dict):
            continue
        row = dict(row, findingType=rules.normalize_type(row.get('findingType')))
        if row['findingType'] is None:
            continue
        span = row.get('targetSpan', '')
        is_doc_gap = bool(row.get('_docGap'))
        if not span or len(span) > 500 or content.count(span) != 1:
            continue
        if not is_doc_gap and (heading(span) or scope_note(span)):
            continue
        if _is_style_nit(row):
            continue
        if row.get('findingType') not in rules.ALL_TYPES or not row.get('interpretations'):
            continue
        conflict_key = row.get('conflictReqKey')
        other = sources.get(conflict_key)
        quote = row.get('conflictQuote')
        if conflict_key and (not other or not quote or quote not in other['content']):
            continue
        if row['findingType'] == rules.T_CONFLICT and (not other or not row.get('sameCondition')):
            continue
        att_name = row.get('attachmentName')
        att_quote = row.get('attachmentQuote')
        snapped_att_quote = None
        if att_name or att_quote:
            if not att_name or att_name not in att_map:
                continue
            snapped_att_quote = _snap_attachment_quote(att_quote, att_map[att_name])
            if not snapped_att_quote:
                continue
        start = content.index(span)
        reason_text = str(row.get('reason', ''))[:1000]
        if att_name and snapped_att_quote and att_name not in reason_text:
            badge = f"[첨부 '{att_name}' 대조] "
            if reason_text.startswith(DOC_GAP_PREFIX):
                reason_text = (DOC_GAP_PREFIX + badge + reason_text[len(DOC_GAP_PREFIX):])[:1000]
            else:
                reason_text = (badge + reason_text)[:1000]
        f = make(content, span, start, row['findingType'], reason_text,
                 str(row.get('suggestion', ''))[:1000], interpretations=str(row['interpretations']),
                 conflict_req_key=conflict_key, conflict_quote=quote,
                 severity='BLOCKING' if other and (other.get('state') == 'CONFIRMED' or bool(other.get('version'))) and row['findingType'] == rules.T_CONFLICT else 'ADVISORY')
        f.question_text = str(row.get('questionText') or '')[:1000]
        f.options = [str(x)[:1000] for x in row.get('options', []) if isinstance(x, str)][:8]
        evidence = content + '\n' + (quote or '') + '\n' + (snapped_att_quote or '')
        evidence_numbers = set(re.findall(r'\d+(?:\.\d+)?', evidence))
        is_safety_context = bool(SAFETY_RE.search(span + ' ' + reason_text))
        for p in row.get('proposals', [])[:4]:
            operation = p.get('operation', 'REPLACE')
            after = str(p.get('after', ''))
            if operation not in ('REPLACE', 'INSERT_BEFORE', 'INSERT_AFTER', 'DELETE'):
                continue
            if operation != 'DELETE' and not after.strip():
                continue
            # Drop no-op REPLACE proposals that make zero textual change.
            if operation == 'REPLACE' and re.sub(r'\s+', '', after) == re.sub(r'\s+', '', span):
                continue
            # New numerical candidates remain proposals; safety/physical limits require explicit user input.
            new_numbers = re.findall(r'\d+(?:\.\d+)?', MARKER.sub('', after))
            invented_numbers = [n for n in new_numbers if n not in evidence_numbers]
            label = str(p.get('label', '제안 적용'))
            if invented_numbers and is_safety_context and not MARKER.search(after):
                for n in dict.fromkeys(invented_numbers):
                    after = re.sub(rf'(?<!\d){re.escape(n)}(?!\d)', '⟦안전 기준값: 입력 필요⟧', after)
                label = '안전 기준 입력 필요: ' + label
                notice = '안전·물리 제약 수치는 AI가 임의로 확정할 수 없으므로 사용자가 직접 기준값을 입력해야 합니다.'
                if notice not in f.interpretations:
                    f.interpretations += '\n' + notice
            elif invented_numbers:
                # Candidates are allowed only as explicit user-reviewed proposals, never source facts.
                label = 'AI 제안값 · 사용자 확인: ' + label
                notice = 'AI 제안값은 원문에서 확인된 수치가 아니므로 적용 전에 사용자가 검토해야 합니다.'
                if notice not in f.interpretations:
                    f.interpretations += '\n' + notice
            if len(after) > 6000:
                continue
            f.proposals.append(dict(label=label[:100],
                operation=operation, before=span, after='' if operation == 'DELETE' else after,
                start=f.span_start, end=f.span_end, needsInput=bool(MARKER.search(after))))
        out.append(f)
    return out
