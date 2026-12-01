"""Requirement evidence and numeric validation for generated artifacts."""
from __future__ import annotations
import json
import os
import re

MAX_CONTEXT = int(os.getenv('AI_MAX_CONTEXT_CHARS', '120000'))

def checked_context(value):
    text = json.dumps(value, ensure_ascii=False)
    if len(text) > MAX_CONTEXT:
        raise ValueError(f'전체 입력 {len(text):,}자가 AI_MAX_CONTEXT_CHARS={MAX_CONTEXT:,}를 초과했습니다. 요구사항을 생략하지 않았습니다.')
    return text


def _resolve_source_key(req_key, sources):
    if not isinstance(req_key, str):
        return None
    if req_key in sources:
        return req_key
    target = req_key.strip().lower()
    if not target:
        return None
    for key in sources:
        if isinstance(key, str) and key.strip().lower() == target:
            return key
    return None


def _normalized_find(quote, source, mode):
    """Find quote in source under a normalization mode and return the original substring."""
    if mode == 'ws':
        def build(text):
            chars, indices = [], []
            prev_ws = False
            for idx, ch in enumerate(text):
                if ch.isspace():
                    if chars and not prev_ws:
                        chars.append(' ')
                        indices.append(idx)
                        prev_ws = True
                else:
                    chars.append(ch)
                    indices.append(idx)
                    prev_ws = False
            while chars and chars[-1] == ' ':
                chars.pop()
                indices.pop()
            return ''.join(chars), indices
    else:
        def build(text):
            chars, indices = [], []
            for idx, ch in enumerate(text):
                if ch.isalnum() or ch == '%':
                    chars.append(ch.lower())
                    indices.append(idx)
            return ''.join(chars), indices

    norm_source, src_idx = build(source)
    norm_quote, _ = build(quote)
    min_len = 1 if mode == 'ws' else 8
    if len(norm_quote) < min_len:
        return None
    pos = norm_source.find(norm_quote)
    if pos == -1:
        return None
    start = src_idx[pos]
    end = src_idx[pos + len(norm_quote) - 1] + 1
    return source[start:end].strip()


def _find_matching_quote(quote, source):
    if not isinstance(quote, str) or not isinstance(source, str):
        return None
    cleaned = quote.strip().strip('"\'“”‘’').strip()
    if not cleaned:
        return None
    if cleaned in source:
        return cleaned
    # Strip common leading bullet/list markers (e.g. "1. ", "- ", "• ")
    debulleted = re.sub(r'^(?:\d+[.)]\s*|[-•·*]\s+)', '', cleaned).strip()
    if debulleted and debulleted in source:
        return debulleted

    for candidate in (cleaned, debulleted):
        if not candidate:
            continue
        matched = _normalized_find(candidate, source, 'ws')
        if matched:
            return matched
        matched = _normalized_find(candidate, source, 'alnum')
        if matched:
            return matched

    # If the LLM concatenated or paraphrased part of a multi-clause quote, try matching long clauses.
    clauses = [c.strip() for c in re.split(r'[\n.;!?]+', debulleted or cleaned) if len(c.strip()) >= 10]
    clauses.sort(key=len, reverse=True)
    for clause in clauses:
        matched = _normalized_find(clause, source, 'ws') or _normalized_find(clause, source, 'alnum')
        if matched:
            return matched
    return None


def validate_evidence(content, sources):
    evidence = content.get('evidence', [])
    errors = []
    if not isinstance(evidence, list) or not evidence:
        return ['산출물 필드별 원문 근거가 없습니다.']
    for item in evidence:
        if not isinstance(item, dict):
            errors.append('근거 형식 오류')
            continue
        quote = item.get('quote', '')
        req_key = item.get('reqKey')
        resolved_key = _resolve_source_key(req_key, sources)
        if not resolved_key:
            errors.append(f'존재하지 않는 요구사항 ID: {req_key}')
        else:
            item['reqKey'] = resolved_key
            matched_quote = _find_matching_quote(quote, sources[resolved_key])
            if not matched_quote:
                errors.append(f'요구사항 {resolved_key} 원문에 없는 근거 구절입니다.')
            else:
                item['quote'] = matched_quote
        path = item.get('field', '')
        try:
            resolve_evidence_field(content, path)
        except (KeyError, TypeError, ValueError, IndexError):
            errors.append(f'존재하지 않는 산출물 필드: {path}')
    return errors


def resolve_evidence_field(content, path):
    """Read JSON paths in either scenarios.0.precondition or scenarios[0].precondition form."""
    if not isinstance(path, str) or not re.fullmatch(
        r'[A-Za-z_][A-Za-z0-9_]*(?:(?:\.[A-Za-z_][A-Za-z0-9_]*|\.\d+)|\[\d+\])*', path
    ):
        raise ValueError('Invalid evidence field path')
    current = content
    for part in re.findall(r'[A-Za-z_][A-Za-z0-9_]*|\d+', path):
        current = current[int(part)] if isinstance(current, list) else current[part]
    return current


def attach_source_evidence(content, type_, req_key, issue_quote, sources):
    """Restore an omitted citation using only text present in a supplied requirement.

    This links the document's scope to its source; it does not claim that an
    unstated performance target or exception was present in the source.
    Explicit but invalid model citations are left intact for validation to reject.
    """
    if 'evidence' in content and content['evidence'] not in (None, []):
        return
    field = {'voc': 'requestContent', 'functional': 'overview',
             'nonfunctional': 'overview', 'detail-design': 'description'}.get(type_)
    if not field or not content.get(field):
        return
    resolved_key = _resolve_source_key(req_key, sources) or next(
        (k for k, v in sources.items() if isinstance(v, str) and v.strip()), None
    )
    if not resolved_key:
        return
    source = sources.get(resolved_key, '')
    if not isinstance(source, str) or not source.strip():
        return
    matched_issue = _find_matching_quote(issue_quote, source) if isinstance(issue_quote, str) else None
    quote = matched_issue or source.strip()[:500]
    content['evidence'] = [{'field': field, 'reqKey': resolved_key, 'quote': quote}]


def repair_evidence(content, type_, req_key, issue_quote, sources):
    """Keep verified evidence items and replace completely invalid citations with verified source excerpts."""
    raw = content.get('evidence', [])
    cleaned = []
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            resolved_key = _resolve_source_key(item.get('reqKey'), sources)
            if not resolved_key:
                continue
            matched_quote = _find_matching_quote(item.get('quote', ''), sources[resolved_key])
            if not matched_quote:
                continue
            path = item.get('field', '')
            try:
                resolve_evidence_field(content, path)
            except (KeyError, TypeError, ValueError, IndexError):
                continue
            cleaned.append({'field': path, 'reqKey': resolved_key, 'quote': matched_quote})
    content['evidence'] = cleaned
    if not cleaned:
        attach_source_evidence(content, type_, req_key, issue_quote, sources)



def numeric_concerns(content, source):
    # Units included: 30% and 0.3% are deliberately distinct.
    pattern = r'\d+(?:\.\d+)?\s*(?:%|ms|초|분|mm|cm|m/s)(?:\s*(?:이상|이하|초과|미만))?'
    normalize = lambda s: re.sub(r'\s+', '', s)
    known = {normalize(x) for x in re.findall(pattern, source)}
    found = {normalize(x) for x in re.findall(pattern, json.dumps(content, ensure_ascii=False))}
    return [f'근거가 없는 수치·단위·경계 조건: {x}' for x in sorted(found-known)]
