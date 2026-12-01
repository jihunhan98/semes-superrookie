import json
import unittest
from unittest.mock import patch

from fastapi import HTTPException

import artifact_validation as validation
import main


SOURCE = '외부 이벤트 메시지를 수신하여 태스크를 생성한다.'


def document(evidence):
    return {
        'overview': '외부 이벤트 기반 태스크 생성',
        'constraintsNote': '별도 품질 수치는 제공된 요구사항에 명시되지 않음',
        'scenarios': [
            {'type': kind, 'precondition': SOURCE, 'scenario': SOURCE, 'postcondition': SOURCE}
            for kind in ('BASIC', 'VARIANT', 'EXCEPTION')
        ],
        'legacyExtras': {},
        'evidence': evidence,
    }


class Provider:
    enabled = True
    name = 'test'

    def __init__(self, documents):
        self.documents = documents
        self.calls = []

    def generate(self, system, user):
        self.calls.append((system, user))
        return json.dumps(self.documents[min(len(self.calls) - 1, len(self.documents) - 1)], ensure_ascii=False)


class ArtifactEvidenceRecoveryTests(unittest.TestCase):
    def test_bracket_and_dot_paths_resolve_to_the_same_field(self):
        for field in ('scenarios[0].precondition', 'scenarios.0.precondition'):
            with self.subTest(field=field):
                content = document([{'field': field, 'reqKey': 'REQ-1', 'quote': SOURCE}])
                self.assertEqual(validation.resolve_evidence_field(content, field), SOURCE)
                self.assertEqual(validation.validate_evidence(content, {'REQ-1': SOURCE}), [])
        self.assertIn('존재하지 않는 산출물 필드', str(validation.validate_evidence(
            document([{'field': 'scenarios[3].precondition', 'reqKey': 'REQ-1', 'quote': SOURCE}]),
            {'REQ-1': SOURCE})))

    def test_wrong_source_id_and_quote_are_retried_once(self):
        corrected = document([{'field': 'scenarios[0].precondition', 'reqKey': 'REQ-1', 'quote': SOURCE}])
        for req_key, quote in (('없는-ID', SOURCE), ('REQ-1', '원문을 바꿔 쓴 구절')):
            with self.subTest(req_key=req_key, quote=quote):
                invalid = document([{'field': 'scenarios[0].precondition', 'reqKey': req_key, 'quote': quote}])
                provider = Provider([invalid, corrected])
                with patch.object(main, 'PROVIDER', provider):
                    result = main.generate_artifact(main.ArtifactGenerateRequest(
                        type='nonfunctional', reqKey='REQ-1', requirementContent=SOURCE,
                        issueTitle='외부 이벤트 기반 생성', issueQuote=SOURCE))
                self.assertEqual(result.content['evidence'], corrected['evidence'])
                self.assertEqual(len(provider.calls), 2)
                self.assertIn('evidence만 수정하세요', provider.calls[1][1])
                self.assertIn('REQ-1', provider.calls[0][1])

    def test_valid_bracket_citation_does_not_trigger_retry(self):
        correct = document([{'field': 'scenarios[0].precondition', 'reqKey': 'REQ-1', 'quote': SOURCE}])
        provider = Provider([correct])
        with patch.object(main, 'PROVIDER', provider):
            result = main.generate_artifact(main.ArtifactGenerateRequest(
                type='nonfunctional', reqKey='REQ-1', requirementContent=SOURCE,
                issueTitle='외부 이벤트 기반 생성', issueQuote=SOURCE))
        self.assertEqual(result.content['evidence'], correct['evidence'])
        self.assertEqual(len(provider.calls), 1)

    def test_normalized_quote_and_case_insensitive_req_key_snap_without_retry(self):
        source_multiline = '1. 외부 이벤트 메시지를\n   수신하여 태스크를 생성한다.'
        drifted = document([{'field': 'overview', 'reqKey': 'req-04', 'quote': '외부 이벤트 메시지를 수신하여 태스크를 생성한다'}])
        provider = Provider([drifted])
        with patch.object(main, 'PROVIDER', provider):
            result = main.generate_artifact(main.ArtifactGenerateRequest(
                type='nonfunctional', reqKey='REQ-04', requirementContent=source_multiline,
                issueTitle='외부 이벤트 기반 생성', issueQuote=source_multiline))
        self.assertEqual(len(provider.calls), 1)
        self.assertEqual(result.content['evidence'][0]['reqKey'], 'REQ-04')
        self.assertIn(result.content['evidence'][0]['quote'], source_multiline)
        self.assertEqual(result.content['legacyExtras']['quality']['status'], 'GROUNDED')

    def test_persistent_unmatched_quote_recovers_with_partial_grounded_warning(self):
        invalid = document([{'field': 'overview', 'reqKey': 'REQ-1', 'quote': '원문에 없는 값'}])
        provider = Provider([invalid])
        with patch.object(main, 'PROVIDER', provider):
            result = main.generate_artifact(main.ArtifactGenerateRequest(
                type='nonfunctional', reqKey='REQ-1', requirementContent=SOURCE,
                issueTitle='외부 이벤트 기반 생성', issueQuote=SOURCE))
        self.assertEqual(len(provider.calls), 2)
        self.assertEqual(result.content['evidence'], [{'field': 'overview', 'reqKey': 'REQ-1', 'quote': SOURCE}])
        quality = result.content['legacyExtras']['quality']
        self.assertEqual(quality['status'], 'PARTIAL_GROUNDED')
        self.assertTrue(any('원문에 없는 근거 구절' in c for c in quality['concerns']))

    def test_numeric_concern_is_non_blocking_warning(self):
        doc = document([{'field': 'overview', 'reqKey': 'REQ-1', 'quote': SOURCE}])
        doc['constraintsNote'] = '응답 시간은 500ms 이하를 권장한다.'
        provider = Provider([doc])
        with patch.object(main, 'PROVIDER', provider):
            result = main.generate_artifact(main.ArtifactGenerateRequest(
                type='nonfunctional', reqKey='REQ-1', requirementContent=SOURCE,
                issueTitle='외부 이벤트 기반 생성', issueQuote=SOURCE))
        self.assertEqual(len(provider.calls), 1)
        quality = result.content['legacyExtras']['quality']
        self.assertEqual(quality['status'], 'PARTIAL_GROUNDED')
        self.assertTrue(any('500ms' in c for c in quality['concerns']))



if __name__ == '__main__':
    unittest.main()
