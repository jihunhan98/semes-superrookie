import io
import json
import logging
import time
import unittest
import urllib.error
from unittest.mock import patch

import monitoring
from providers.base import ProviderError
from providers.internal import InternalProvider, _extract_choice_content, http_error


class FakeResp:
    def __init__(self, payload: dict):
        self._raw = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return self._raw


class AbnormalResilienceTest(unittest.TestCase):
    def test_internal_provider_retries_transient_503_and_recovers(self):
        slept = []
        provider = InternalProvider("http://llm.local/v1", "qwen-test", "EMPTY", 10, max_retries=2, sleep_fn=slept.append)
        err503 = urllib.error.HTTPError("http://llm.local/v1/chat/completions", 503, "Service Unavailable", {}, io.BytesIO(b'{"error":{"message":"overloaded"}}'))
        ok = FakeResp({"choices": [{"message": {"content": '{"findings":[]}'}}]})

        with patch("urllib.request.urlopen", side_effect=[err503, ok]) as call:
            out = provider.generate("sys", "usr")

        self.assertEqual(out, '{"findings":[]}')
        self.assertEqual(call.call_count, 2)
        self.assertEqual(slept, [1.0])

    def test_internal_provider_does_not_retry_non_retryable_400(self):
        slept = []
        provider = InternalProvider("http://llm.local/v1", "qwen-test", "EMPTY", 10, max_retries=2, sleep_fn=slept.append)
        err400 = urllib.error.HTTPError(
            "http://llm.local/v1/chat/completions",
            400,
            "Bad Request",
            {},
            io.BytesIO(b'{"error":{"message":"maximum context length is 8192 tokens","param":"messages"}}'),
        )
        with patch("urllib.request.urlopen", side_effect=[err400]) as call:
            with self.assertRaises(ProviderError) as ctx:
                provider.generate("sys", "usr")
        self.assertEqual(call.call_count, 1)
        self.assertEqual(slept, [])
        self.assertEqual(ctx.exception.code, "HTTP_400")
        self.assertEqual(ctx.exception.upstream_status, 400)
        self.assertIn("maximum context length", str(ctx.exception))

    def test_internal_provider_invalidates_model_cache_on_404(self):
        provider = InternalProvider("http://llm.local/v1", "auto", "EMPTY", 10, max_retries=1, sleep_fn=lambda _: None)
        models_v1 = FakeResp({"data": [{"id": "model-v1"}]})
        err404 = urllib.error.HTTPError("http://llm.local/v1/chat/completions", 404, "Not Found", {}, io.BytesIO(b'{"error":{"message":"model not found"}}'))
        models_v2 = FakeResp({"data": [{"id": "model-v2"}]})
        ok = FakeResp({"choices": [{"message": {"content": '{"ok":true}'}}]})

        with patch("urllib.request.urlopen", side_effect=[models_v1, err404, models_v2, ok]):
            out = provider.generate("sys", "usr")
        self.assertEqual(out, '{"ok":true}')
        self.assertEqual(provider._resolved_model, "model-v2")

    def test_reasoning_content_fallback_extracts_fenced_json(self):
        body = {
            "choices": [
                {
                    "message": {
                        "content": "",
                        "reasoning_content": '분석 결과:\n```json\n{"findings":[]}\n```',
                    }
                }
            ]
        }
        self.assertEqual(_extract_choice_content(body), '{"findings":[]}')

    def test_http_error_redacts_secrets_in_snippet(self):
        err = urllib.error.HTTPError(
            "http://llm.local/v1/chat/completions",
            401,
            "Unauthorized",
            {},
            io.BytesIO(b'{"error":{"message":"Invalid key Bearer secret-token-12345"}}'),
        )
        pe = http_error(err, "generation")
        self.assertNotIn("secret-token-12345", str(pe))
        self.assertIn("[REDACTED]", str(pe))

    def test_monitoring_binary_splits_batch_on_http_400_and_recovers_other_target(self):
        source = "VCS는 IDLE 상태이고 SOC 30% 이상인 AMR을 배정한다."
        t1 = {"reqKey": "REQ-01", "content": "VCS는 SOC 50% 이상인 AMR만 배정한다.", "state": "CONFIRMED", "version": "1.0.0"}
        t2 = {"reqKey": "REQ-02", "content": "로그 보관 주기는 30일이다.", "state": "CONFIRMED", "version": "1.0.0"}

        class SplitProvider:
            enabled = True
            def __init__(self):
                self.calls = []
            def generate(self, system, user):
                payload = json.loads(user)
                keys = [x["reqKey"] for x in payload["existingRequirements"]]
                self.calls.append(keys)
                if len(keys) > 1:
                    raise ProviderError("HTTP_400", False, "context length exceeded", upstream_status=400)
                if keys == ["REQ-01"]:
                    return json.dumps({
                        "comparisons": [{
                            "reqKey": "REQ-01",
                            "relation": "CONFLICT",
                            "sourceQuote": "SOC 30% 이상",
                            "targetQuote": "SOC 50% 이상",
                            "sameCondition": "AMR 배정 SOC 기준",
                            "reason": "기준 임계치가 30%와 50%로 상충합니다.",
                            "reviewQuestion": "기준치를 통일해주세요.",
                        }]
                    })
                return json.dumps({"comparisons": [{"reqKey": "REQ-02", "relation": "NONE", "reason": "별도 기능입니다."}]})

        p = SplitProvider()
        with self.assertLogs("monitoring", level=logging.WARNING) as logs:
            rows, status = monitoring.compare(source, [t1, t2], p, json.loads)

        self.assertEqual(status, "COMPLETE")
        self.assertEqual(p.calls, [["REQ-01", "REQ-02"], ["REQ-01"], ["REQ-02"]])
        self.assertEqual([(r["reqKey"], r["relation"]) for r in rows], [("REQ-01", "CONFLICT"), ("REQ-02", "NONE")])
        self.assertTrue(any("code=HTTP_400" in line and "upstreamStatus=400" in line for line in logs.output))

    def test_monitoring_snaps_whitespace_drifted_quotes_but_rejects_hallucinations(self):
        source = "VCS는 IDLE 상태이고\nSOC 30% 이상인 AMR을 배정한다."
        target = {"reqKey": "REQ-01", "content": "VCS는  SOC 50%  이상인 AMR만 배정한다.", "state": "CONFIRMED", "version": "1.0.0"}
        drifted = {
            "reqKey": "REQ-01",
            "relation": "CONFLICT",
            "sourceQuote": "IDLE 상태이고 SOC 30% 이상인",
            "targetQuote": "SOC 50% 이상인",
            "sameCondition": "AMR 배정",
            "reason": "기준 상충",
            "reviewQuestion": "기준 확인",
        }
        rows = monitoring.validate([drifted], source, [target])
        self.assertEqual(rows[0]["relation"], "CONFLICT")
        self.assertIn(rows[0]["sourceQuote"], source)
        self.assertIn(rows[0]["targetQuote"], target["content"])

        hallucinated = dict(drifted, targetQuote="SOC 99% 이상인")
        self.assertEqual(monitoring.validate([hallucinated], source, [target])[0]["relation"], "UNREVIEWED")

    def test_monitoring_respects_expired_deadline(self):
        source = "요구사항 본문"
        target = {"reqKey": "REQ-01", "content": "기존 본문", "state": "CONFIRMED", "version": "1.0.0"}

        class NeverCalled:
            enabled = True
            def generate(self, *_):
                raise AssertionError("should not call provider after deadline")

        rows, status = monitoring.compare(source, [target], NeverCalled(), json.loads, deadline=time.monotonic() - 1.0)
        self.assertEqual(status, "FAILED")
        self.assertEqual(rows[0]["relation"], "UNREVIEWED")


if __name__ == "__main__":
    unittest.main()
