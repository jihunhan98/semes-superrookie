"""Comprehensive tests for Part 1 prompt upgrade + 4-layer guardrail system + attachment cross-check."""
import json
import unittest
from unittest.mock import patch

import main
import review
import rules


TEXT = '가용한 AMR 중 우선순위가 높은 AMR을 선택하여 작업을 할당한다.\n서버는 응답이 없으면 재시도한다.'
LINE1 = '가용한 AMR 중 우선순위가 높은 AMR을 선택하여 작업을 할당한다.'
LINE2 = '서버는 응답이 없으면 재시도한다.'


def _input_json(user_msg: str) -> dict:
    return json.JSONDecoder().raw_decode(user_msg.split('\n', 1)[1])[0]


def _base_row(target_id=None, **overrides):
    row = {
        'findingType': rules.T_QUANT,
        'reason': '응답 대기시간 기준이 정해지지 않았습니다.',
        'suggestion': '대기시간과 재시도 상한을 확인해주세요.',
        'interpretations': '개발자 A는 3초 대기로 구현하고 개발자 B는 30초 대기로 구현할 수 있습니다.',
        'proposals': [
            {
                'label': '대기시간 추가',
                'operation': 'REPLACE',
                'after': '서버는 5초 이내 응답이 없으면 최대 3회 재시도한다.',
            }
        ],
    }
    if target_id is not None:
        row['targetId'] = target_id
    row.update(overrides)
    return row


class PromptContractTests(unittest.TestCase):
    def test_system_prompt_contains_8_axis_checklist_cot_fewshot_and_contract(self):
        prompt = main._SYSTEM_PROMPT
        start = prompt.index('{"findings":[{')
        example = json.JSONDecoder().raw_decode(prompt[start:])[0]
        row = example['findings'][0]
        self.assertIn(row['findingType'], rules.ALL_TYPES)
        self.assertIn(row['proposals'][0]['operation'], ('REPLACE', 'INSERT_BEFORE', 'INSERT_AFTER', 'DELETE'))
        self.assertIn('targetId', row)
        self.assertNotIn('targetSpan', row)
        self.assertIn('findings에 객체를 두 개', prompt)
        for category in rules.ALL_TYPES:
            self.assertIn(category, prompt)
        # Part 1 upgraded elements
        self.assertIn('gapChecklist', prompt)
        for axis in ('boundary', 'tieBreaker', 'recovery', 'timeout', 'actorMode', 'persistence', 'testability', 'crossCheck'):
            self.assertIn(axis, prompt)
        self.assertIn('T0000', prompt)
        self.assertIn('attachmentName', prompt)
        self.assertIn('attachmentQuote', prompt)
        self.assertIn('잡아야 할 예 1', prompt)
        self.assertIn('잡아야 할 예 2', prompt)
        self.assertIn('잡지 말아야 할 예', prompt)

    def test_review_user_msg_includes_document_gap_anchor_and_attachments(self):
        targets = review.source_targets(TEXT)
        attachments = [{'fileName': 'spec.pdf', 'text': '배터리 SOC 20% 이하 시 자동 충전 복귀한다.'}]
        user_msg = main._review_user_msg(TEXT, '신규 작성', [], targets, None, attachments)
        payload = _input_json(user_msg)
        self.assertEqual(payload['documentGapAnchor'], 'T0000')
        self.assertEqual(payload['attachments'], attachments)
        self.assertEqual(payload['targetSpans'], targets)
        # source_targets itself must remain strictly exact slices of TEXT (no synthetic T0000)
        self.assertTrue(all(t['text'] in TEXT for t in targets))


class Guardrail1GroundednessTests(unittest.TestCase):
    def test_t0000_document_gap_binds_to_last_span_with_forced_insert_after(self):
        targets = review.source_targets(TEXT)
        raw = {
            'findings': [
                _base_row(
                    'T0000',
                    findingType=rules.T_BOUNDARY,
                    reason='전체 요구사항에서 비정상 종료 및 비상정지(EMO) 복구 절차가 누락되었습니다.',
                    interpretations='개발자 A는 즉시 작업을 폐기하고 개발자 B는 일시정지 후 재개할 수 있습니다.',
                    proposals=[
                        {
                            'label': 'EMO 복구 정책 추가',
                            'operation': 'REPLACE',  # Must be forced to INSERT_AFTER!
                            'after': '비상정지(EMO) 해제 후 운영자 승인 시에만 작업을 재개한다.',
                        }
                    ],
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, TEXT, [])
        self.assertEqual(prepared['findings'][0]['targetSpan'], LINE2)
        self.assertTrue(prepared['findings'][0]['_docGap'])
        review.validate_findings(prepared, TEXT, [])
        findings = review.model_findings(prepared, TEXT, [])
        self.assertEqual(len(findings), 1)
        f = findings[0]
        self.assertEqual(f.target_span, LINE2)
        self.assertTrue(f.reason.startswith(review.DOC_GAP_PREFIX))
        self.assertEqual(f.proposals[0]['operation'], 'INSERT_AFTER')
        self.assertTrue(f.proposals[0]['after'].startswith('\n'))
        self.assertIn('비상정지(EMO)', f.proposals[0]['after'])

    def test_valid_attachment_crosscheck_passes_and_annotates_reason(self):
        targets = review.source_targets(TEXT)
        t1 = next(t for t in targets if t['text'] == LINE1)
        attachments = [{'fileName': 'AMR_Spec.pdf', 'text': '배터리 잔량 20% 이하 AMR은 매칭 후보에서 제외한다.'}]
        raw = {
            'findings': [
                _base_row(
                    t1['targetId'],
                    findingType=rules.T_WHEN,
                    reason='첨부 스펙에 명시된 배터리 제외 조건이 본문에 누락되었습니다.',
                    attachmentName='AMR_Spec.pdf',
                    attachmentQuote='배터리 잔량 20% 이하 AMR은 매칭 후보에서 제외한다.',
                    proposals=[
                        {
                            'label': '배터리 제외 조건 반영',
                            'operation': 'REPLACE',
                            'after': '배터리 잔량 20% 초과인 가용 AMR 중 우선순위가 높은 AMR을 선택하여 작업을 할당한다.',
                        }
                    ],
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, TEXT, [], attachments)
        review.validate_findings(prepared, TEXT, [], attachments)
        findings = review.model_findings(prepared, TEXT, [], attachments)
        self.assertEqual(len(findings), 1)
        self.assertIn("[첨부 'AMR_Spec.pdf' 대조]", findings[0].reason)
        # Number 20% comes from attachmentQuote so it must NOT be treated as an invented safety number!
        self.assertIn('20%', findings[0].proposals[0]['after'])
        self.assertNotIn('안전 기준값: 입력 필요', findings[0].proposals[0]['after'])

    def test_hallucinated_attachment_name_or_quote_is_rejected(self):
        targets = review.source_targets(TEXT)
        t1 = next(t for t in targets if t['text'] == LINE1)
        attachments = [{'fileName': 'AMR_Spec.pdf', 'text': '배터리 잔량 20% 이하 제외'}]

        # Case A: unknown fileName
        bad_name = {'findings': [_base_row(t1['targetId'], attachmentName='Ghost.pdf', attachmentQuote='배터리 잔량')]}
        prepared = review.bind_source_targets(bad_name, targets, TEXT, [], attachments)
        with self.assertRaises(review.FindingValidationError) as ctx:
            review.validate_findings(prepared, TEXT, [], attachments)
        self.assertIn('ATTACHMENT_NOT_FOUND', [i['code'] for i in ctx.exception.issues])

        # Case B: quote not found in attachment text
        bad_quote = {'findings': [_base_row(t1['targetId'], attachmentName='AMR_Spec.pdf', attachmentQuote='없는 규정 99%')]}
        prepared2 = review.bind_source_targets(bad_quote, targets, TEXT, [], attachments)
        with self.assertRaises(review.FindingValidationError) as ctx2:
            review.validate_findings(prepared2, TEXT, [], attachments)
        self.assertIn('ATTACHMENT_QUOTE_NOT_FOUND', [i['code'] for i in ctx2.exception.issues])


class Guardrail2StyleNitAndNoOpTests(unittest.TestCase):
    def test_pure_style_nitpick_is_dropped_without_raising_invalid_finding(self):
        targets = review.source_targets(TEXT)
        t1 = next(t for t in targets if t['text'] == LINE1)
        raw = {
            'findings': [
                _base_row(
                    t1['targetId'],
                    findingType=rules.T_WHEN,
                    reason='문체가 어색하고 가독성이 떨어지므로 문장 표현을 다듬어야 합니다.',
                    interpretations='표현이 부드럽지 않아 어색할 수 있습니다.',
                    proposals=[{'label': '표현 개선', 'operation': 'REPLACE', 'after': '가용 AMR 중 우선순위가 높은 AMR을 선택한다.'}],
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, TEXT, [])
        review.validate_findings(prepared, TEXT, [])
        findings = review.model_findings(prepared, TEXT, [])
        self.assertEqual(findings, [])

    def test_technical_finding_mentioning_expression_survives(self):
        targets = review.source_targets(TEXT)
        t1 = next(t for t in targets if t['text'] == LINE1)
        raw = {
            'findings': [
                _base_row(
                    t1['targetId'],
                    findingType=rules.T_WHEN,
                    reason='우선순위 표현이 모호하여 동점 조건 및 예외 처리 기준이 누락되었습니다.',
                    interpretations='개발자마다 거리 기준인지 작업 대기시간 기준인지 다르게 구현합니다.',
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, TEXT, [])
        findings = review.model_findings(prepared, TEXT, [])
        self.assertEqual(len(findings), 1)

    def test_noop_replace_proposal_is_dropped(self):
        targets = review.source_targets(TEXT)
        t2 = next(t for t in targets if t['text'] == LINE2)
        raw = {
            'findings': [
                _base_row(
                    t2['targetId'],
                    proposals=[{'label': '변경 없음', 'operation': 'REPLACE', 'after': '  서버는 응답이 없으면 재시도한다.  '}],
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, TEXT, [])
        with self.assertRaises(review.FindingValidationError) as ctx:
            review.validate_findings(prepared, TEXT, [])
        self.assertEqual(ctx.exception.issues[0]['code'], 'NO_VALID_PROPOSALS')
        self.assertEqual(ctx.exception.issues[0]['proposals'][0]['code'], 'PROPOSAL_FILTERED')


class Guardrail3SafetyNumericGuardTests(unittest.TestCase):
    def test_safety_context_invented_number_is_masked_with_placeholder(self):
        safety_text = '배터리 부족 시 AMR은 충전 스테이션으로 이동한다.'
        targets = review.source_targets(safety_text)
        raw = {
            'findings': [
                _base_row(
                    targets[0]['targetId'],
                    findingType=rules.T_QUANT,
                    reason='배터리 SOC 부족 임계값이 명시되지 않았습니다.',
                    interpretations='개발자 A는 15% 이하, 개발자 B는 25% 이하로 구현할 수 있습니다.',
                    proposals=[
                        {
                            'label': '배터리 임계값 제안',
                            'operation': 'REPLACE',
                            'after': '배터리 SOC 20% 이하 시 AMR은 충전 스테이션으로 이동한다.',
                        }
                    ],
                )
            ]
        }
        prepared = review.bind_source_targets(raw, targets, safety_text, [])
        findings = review.model_findings(prepared, safety_text, [])
        self.assertEqual(len(findings), 1)
        proposal = findings[0].proposals[0]
        self.assertTrue(proposal['needsInput'])
        self.assertIn('⟦안전 기준값: 입력 필요⟧', proposal['after'])
        self.assertNotIn('20%', proposal['after'])
        self.assertIn('안전 기준 입력 필요', proposal['label'])

    def test_non_safety_invented_number_keeps_ai_candidate_label(self):
        targets = review.source_targets(TEXT)
        t2 = next(t for t in targets if t['text'] == LINE2)
        raw = {'findings': [_base_row(t2['targetId'])]}
        prepared = review.bind_source_targets(raw, targets, TEXT, [])
        findings = review.model_findings(prepared, TEXT, [])
        self.assertEqual(len(findings), 1)
        proposal = findings[0].proposals[0]
        self.assertFalse(proposal['needsInput'])
        self.assertIn('5초', proposal['after'])
        self.assertTrue(proposal['label'].startswith('AI 제안값 · 사용자 확인:'))
        self.assertIn('AI 제안값은 원문에서 확인된 수치가 아니므로', findings[0].interpretations)


class Guardrail4SemanticDedupeAndCapTests(unittest.TestCase):
    def _mk_finding(self, ftype, reason, span=LINE2, span_start=40, severity='ADVISORY', conflict_key=None):
        return review.Finding(
            finding_type=ftype,
            target_span=span,
            reason=reason,
            suggestion='보완 필요',
            conflict_req_key=conflict_key,
            severity=severity,
            span_start=span_start,
            span_end=span_start + len(span),
        )

    def test_semantic_dedupe_merges_near_duplicate_reasons_on_same_span_and_type(self):
        f1 = self._mk_finding(rules.T_BOUNDARY, '응답 실패 시 재시도 횟수 상한과 알람 처리가 누락되었습니다.')
        f2 = self._mk_finding(rules.T_BOUNDARY, '응답 실패 시 재시도 횟수 상한과 알람 처리가 누락되어 있습니다.')
        f3 = self._mk_finding(rules.T_QUANT, '응답 대기시간 기준이 누락되었습니다.')
        deduped = review.dedupe([f1, f2, f3])
        self.assertEqual(len(deduped), 2)
        self.assertEqual({f.finding_type for f in deduped}, {rules.T_BOUNDARY, rules.T_QUANT})

    def test_prioritize_and_cap_ranks_blocking_and_caps_doc_gaps_and_total(self):
        items = [
            self._mk_finding(rules.T_SUBJECT, f'주체 누락 {i}', span_start=i) for i in range(5)
        ] + [
            self._mk_finding(rules.T_BOUNDARY, f'{review.DOC_GAP_PREFIX}문서 누락 {i}', span_start=100 + i)
            for i in range(4)
        ] + [
            self._mk_finding(rules.T_CONFLICT, 'REQ-01과 정면 상충', severity='BLOCKING', conflict_key='REQ-01', span_start=50),
            self._mk_finding(rules.T_BOUNDARY, '예외 처리 누락 핵심', severity='ADVISORY', span_start=60),
            self._mk_finding(rules.T_WHEN, '동작 조건 불명확 핵심', severity='ADVISORY', span_start=70),
        ]
        capped = review.prioritize_and_cap(items, max_total=8, max_doc_gaps=2)
        self.assertEqual(len(capped), 8)
        self.assertEqual(capped[0].severity, 'BLOCKING')
        self.assertEqual(capped[0].finding_type, rules.T_CONFLICT)
        doc_gaps = [f for f in capped if f.reason.startswith(review.DOC_GAP_PREFIX)]
        self.assertLessEqual(len(doc_gaps), 2)


class EndToEndAnalyzeGuardrailTests(unittest.TestCase):
    def test_analyze_endpoint_with_attachments_cot_t0000_style_nit_and_safety_guard(self):
        safety_text = '배터리 부족 시 가용 AMR은 충전 스테이션으로 이동한다.\n서버는 응답이 없으면 재시도한다.'
        attachments = [{'fileName': 'VCS_Spec.pdf', 'text': '비상정지(EMO) 발생 시 모든 이동 명령을 즉시 중단한다.'}]

        class MockProvider:
            enabled = True
            name = 'mock-llm'

            def generate(self, system, user):
                if '핵심 도메인 용어만' in system:
                    return '{"terms":[]}'
                data = _input_json(user)
                self.last_payload = data
                t1 = data['targetSpans'][0]['targetId']
                t2 = data['targetSpans'][1]['targetId']
                return json.dumps({
                    'gapChecklist': {
                        'boundary': 'GAP: 배터리 SOC 임계값 누락',
                        'tieBreaker': 'OK',
                        'recovery': 'GAP: EMO 복구 절차 누락',
                        'timeout': 'GAP: 재시도 대기시간 및 최대 횟수 누락',
                        'actorMode': 'OK',
                        'persistence': 'OK',
                        'testability': 'OK',
                        'crossCheck': 'GAP: 첨부 VCS_Spec.pdf EMO 중단 조건 미반영',
                    },
                    'findings': [
                        # 1. Safety invented number -> must be masked
                        _base_row(
                            t1,
                            findingType=rules.T_QUANT,
                            reason='배터리 SOC 임계값 수치가 누락되었습니다.',
                            proposals=[{
                                'label': '임계값 제안',
                                'operation': 'REPLACE',
                                'after': '배터리 SOC 15% 이하 시 가용 AMR은 충전 스테이션으로 이동한다.',
                            }],
                        ),
                        # 2. Pure style nitpick -> must be silently dropped
                        _base_row(
                            t2,
                            findingType=rules.T_WHEN,
                            reason='문체가 어색하고 가독성이 떨어집니다.',
                            proposals=[{'label': '다듬기', 'operation': 'REPLACE', 'after': '서버는 응답 없을 시 재시도한다.'}],
                        ),
                        # 3. Document-level omission T0000 + valid attachment cross-check -> must survive as INSERT_AFTER
                        _base_row(
                            'T0000',
                            findingType=rules.T_BOUNDARY,
                            reason='첨부 스펙의 비상정지(EMO) 중단·복구 정책이 문서 전체에서 누락되었습니다.',
                            attachmentName='VCS_Spec.pdf',
                            attachmentQuote='비상정지(EMO) 발생 시 모든 이동 명령을 즉시 중단한다.',
                            proposals=[{
                                'label': 'EMO 정책 추가',
                                'operation': 'INSERT_AFTER',
                                'after': '비상정지(EMO) 발생 시 모든 이동 명령을 즉시 중단하고 운영자 확인 후 재개한다.',
                            }],
                        ),
                    ],
                })

        provider = MockProvider()
        with patch.object(main, 'PROVIDER', provider):
            res = main.analyze(main.AnalyzeRequest(
                content=safety_text,
                existing=[],
                attachments=[main.AttachmentRef(**a) for a in attachments],
            ))
            body = res.model_dump()

        self.assertEqual(body['reviewStatus'], 'COMPLETE')
        self.assertEqual(body['reviewWarnings'], [])
        # Style nitpick dropped -> 2 findings survive
        self.assertEqual(len(body['findings']), 2)

        # Check safety numeric masking on finding 1
        quant = next(f for f in body['findings'] if f['findingType'] == rules.T_QUANT)
        self.assertIn('⟦안전 기준값: 입력 필요⟧', quant['proposals'][0]['after'])
        self.assertTrue(quant['proposals'][0]['needsInput'])

        # Check T0000 + attachment cross-check on finding 2
        doc_gap = next(f for f in body['findings'] if f['findingType'] == rules.T_BOUNDARY)
        self.assertTrue(doc_gap['reason'].startswith(review.DOC_GAP_PREFIX))
        self.assertIn("[첨부 'VCS_Spec.pdf' 대조]", doc_gap['reason'])
        self.assertEqual(doc_gap['proposals'][0]['operation'], 'INSERT_AFTER')
        self.assertTrue(doc_gap['proposals'][0]['after'].startswith('\n'))


if __name__ == '__main__':
    unittest.main()
