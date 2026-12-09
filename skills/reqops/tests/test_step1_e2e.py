"""Live Step 1 End-to-End Test:
Tests the exact flow the internal Agent AI runs via PowerShell/runcommand:
  1. skills/reqops/SKILL.md YAML frontmatter + zero-secret validation
  2. reqops_cli.py init -> writes local config.json (0600) without leaking API key
  3. reqops_cli.py doctor -> verifies Bearer API Key auth & rejects bad key (401)
  4. reqops_cli.py req register --wait -> POST /requirements (async) + poll GET /requirements/{id}
     backed by the REAL ai-model/main.py analyze() (8-axis prompt + 4-layer guardrails!)
"""
from __future__ import annotations

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

REPO_ROOT = Path(__file__).resolve().parents[3]
CLI_PATH = REPO_ROOT / "skills" / "reqops" / "scripts" / "reqops_cli.py"
SKILL_MD = REPO_ROOT / "skills" / "reqops" / "SKILL.md"
AI_MODEL_DIR = REPO_ROOT / "ai-model"

sys.path.insert(0, str(AI_MODEL_DIR))
import main as ai_main  # noqa: E402
import rules as ai_rules  # noqa: E402


TEST_API_KEY = "sk-reqops-super-secret-agent-key-9999"


class _MockReqOpsBackend:
    """Faithful in-process HTTP server matching Spring Boot RequirementController + AgentApiKeyFilter."""

    def __init__(self):
        self.projects = [
            {"id": 1, "name": "VCS-AMR", "customer": "SEMES", "description": "Vehicle Control System", "role": "OWNER", "memberCount": 3}
        ]
        self.requirements: dict[int, dict] = {}
        self.next_req_id = 1
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self):
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    def _run_real_ai_analysis_async(self, req_id: int, content: str):
        # Simulate Spring AiJobWorker running ~0.25s later using REAL ai-model main.analyze()!
        time.sleep(0.25)

        class _RealisticLLM:
            enabled = True
            name = "internal-mock-llm"

            def generate(self, system: str, user: str) -> str:
                if "핵심 도메인 용어만" in system:
                    return '{"terms":[]}'
                payload = json.JSONDecoder().raw_decode(user.split("\n", 1)[1])[0]
                t1 = payload["targetSpans"][0]["targetId"]
                t2 = payload["targetSpans"][-1]["targetId"]
                return json.dumps({
                    "gapChecklist": {
                        "boundary": "OK",
                        "tieBreaker": "OK",
                        "recovery": "GAP: SOC 20% 미만 시 기존 태스크 처리 누락",
                        "timeout": "GAP: MES 응답 대기시간 및 재시도 횟수 누락",
                        "actorMode": "OK",
                        "persistence": "OK",
                        "testability": "OK",
                        "crossCheck": "OK",
                    },
                    "findings": [
                        {
                            "findingType": ai_rules.T_BOUNDARY,
                            "targetId": t1,
                            "reason": "배터리 SOC 20% 이상일 때만 정의되어 있고 20% 미만일 때 기존 태스크 처리가 누락되었습니다.",
                            "suggestion": "SOC 20% 미만 시 취소/이관/대기 정책을 명시하세요.",
                            "interpretations": "개발자 A는 태스크를 취소하고 개발자 B는 다른 AMR로 이관하도록 구현할 수 있습니다.",
                            "proposals": [{
                                "label": "SOC 미만 처리 추가",
                                "operation": "REPLACE",
                                "after": "알람이 조치되면 배터리 SOC 15% 이상인 경우 태스크를 재할당하고 미만이면 취소한다.",
                            }],
                        },
                        {
                            "findingType": ai_rules.T_QUANT,
                            "targetId": t2,
                            "reason": "MES 응답 대기시간과 최대 재시도 횟수가 명시되지 않았습니다.",
                            "suggestion": "타임아웃과 재시도 상한을 지정하세요.",
                            "interpretations": "대기시간이 없으면 무한 대기하거나 즉시 실패 처리될 수 있습니다.",
                            "proposals": [{
                                "label": "타임아웃 제안",
                                "operation": "REPLACE",
                                "after": "서버는 MES 응답이 5초 이내 없으면 최대 3회 재시도한다.",
                            }],
                        },
                    ],
                }, ensure_ascii=False)

        with patch.object(ai_main, "PROVIDER", _RealisticLLM()):
            result = ai_main.analyze(ai_main.AnalyzeRequest(content=content, existing=[])).model_dump()

        rec = self.requirements[req_id]
        rec["aiEngine"] = result["engine"]
        rec["aiDraftContent"] = result["draftContent"]
        rec["reviewContext"] = {
            "status": result["reviewStatus"],
            "reviewWarnings": result["reviewWarnings"],
            "comparedCount": result["reviewedCount"],
            "totalCount": 0,
        }
        rec["findings"] = [
            dict(f, id=100 + idx, resolutionState="OPEN")
            for idx, f in enumerate(result["findings"], 1)
        ]

    def _make_handler(self):
        backend = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def _send(self, code: int, payload):
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _check_auth(self) -> bool:
                auth = self.headers.get("Authorization", "")
                if auth != f"Bearer {TEST_API_KEY}":
                    self._send(401, {"code": "AGENT_UNAUTHORIZED", "message": "유효하지 않은 Agent API Key입니다."})
                    return False
                return True

            def do_GET(self):
                if not self._check_auth():
                    return
                parsed = urlparse(self.path)
                if parsed.path == "/api/health":
                    return self._send(200, {"status": "UP", "db": "UP", "ai": "UP", "agentAuthConfigured": True})
                if parsed.path == "/api/projects":
                    return self._send(200, backend.projects)
                if parsed.path.startswith("/api/projects/1/requirements/"):
                    req_id = int(parsed.path.rsplit("/", 1)[1])
                    rec = backend.requirements.get(req_id)
                    if not rec:
                        return self._send(404, {"message": "not found"})
                    return self._send(200, rec)
                return self._send(404, {"message": f"unknown path {parsed.path}"})

            def do_POST(self):
                if not self._check_auth():
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                parsed = urlparse(self.path)
                if parsed.path == "/api/projects/1/requirements":
                    req_id = backend.next_req_id
                    backend.next_req_id += 1
                    req_key = body.get("reqKey") or f"REQ-{req_id:02d}"
                    rec = {
                        "id": req_id,
                        "projectId": 1,
                        "reqKey": req_key,
                        "title": body.get("title") or req_key,
                        "content": body["content"],
                        "state": "DRAFT",
                        "version": None,
                        "aiEngine": "unavailable",
                        "aiDraftContent": body["content"],
                        "reviewContext": None,
                        "findings": [],
                    }
                    backend.requirements[req_id] = rec
                    threading.Thread(
                        target=backend._run_real_ai_analysis_async,
                        args=(req_id, body["content"]),
                        daemon=True,
                    ).start()
                    return self._send(201, rec)
                return self._send(404, {"message": f"unknown path {parsed.path}"})

        return Handler


class Step1EndToEndTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend = _MockReqOpsBackend()
        cls.backend.start()

    @classmethod
    def tearDownClass(cls):
        cls.backend.stop()

    def _run_cli(self, *cli_args: str, env_override: dict | None = None) -> subprocess.CompletedProcess:
        env = {k: v for k, v in os.environ.items() if not k.startswith("REQOPS_")}
        if env_override:
            env.update(env_override)
        return subprocess.run(
            [sys.executable, str(CLI_PATH), *cli_args],
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
        )

    def test_skill_md_has_valid_yaml_frontmatter_and_no_secrets(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("---\n"))
        frontmatter = text.split("---\n", 2)[1]
        self.assertIn("name: reqops", frontmatter)
        self.assertIn("description:", frontmatter)
        self.assertNotIn("sk-", text)

    def test_step1_full_agent_cli_flow_with_real_ai_guardrails(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "config.json"
            draft_path = Path(tmp) / "req_draft.txt"
            draft_path.write_text(
                "알람이 조치되면 배터리 SOC 20% 이상인 경우 태스크를 재할당한다.\n서버는 MES 응답이 없으면 재시도한다.",
                encoding="utf-8",
            )

            # 1) init saves local config without ever printing the secret
            r_init = self._run_cli(
                "--config", str(cfg_path),
                "init", "--non-interactive",
                "--base-url", self.backend.base_url,
                "--user-id", "1",
                "--api-key", TEST_API_KEY,
            )
            self.assertEqual(r_init.returncode, 0, r_init.stderr)
            self.assertNotIn(TEST_API_KEY, r_init.stdout + r_init.stderr)
            init_json = json.loads(r_init.stdout)
            self.assertTrue(init_json["ok"] and init_json["apiKeyConfigured"])

            # 2) doctor succeeds with valid key & fails 401 with wrong key
            r_doc = self._run_cli("--config", str(cfg_path), "doctor")
            self.assertEqual(r_doc.returncode, 0, r_doc.stderr)
            self.assertNotIn(TEST_API_KEY, r_doc.stdout + r_doc.stderr)
            doc_json = json.loads(r_doc.stdout)
            self.assertTrue(doc_json["ok"])
            self.assertEqual(doc_json["checks"]["projectCount"], 1)

            r_bad = self._run_cli(
                "--config", str(cfg_path), "doctor",
                env_override={"REQOPS_API_KEY": "wrong-key"},
            )
            self.assertEqual(r_bad.returncode, 1)
            self.assertEqual(json.loads(r_bad.stdout)["checks"]["httpStatus"], 401)

            # 3) Step 1: req register --wait (registers REQ-01, polls async REAL ai-model, enforces Guardrail 3!)
            r_reg = self._run_cli(
                "--config", str(cfg_path),
                "req", "register",
                "--project", "1",
                "--title", "알람 해제 후 태스크 재할당",
                "--content-file", str(draft_path),
                "--wait",
                "--poll-interval", "0.1",
            )
            self.assertEqual(r_reg.returncode, 0, r_reg.stderr)
            self.assertNotIn(TEST_API_KEY, r_reg.stdout + r_reg.stderr)
            reg_json = json.loads(r_reg.stdout)

            self.assertTrue(reg_json["ok"])
            self.assertEqual(reg_json["reqKey"], "REQ-01")
            self.assertEqual(reg_json["title"], "알람 해제 후 태스크 재할당")
            self.assertEqual(reg_json["reviewStatus"], "COMPLETE")
            self.assertEqual(reg_json["findingCount"], 2)
            self.assertGreater(reg_json["waitedSec"], 0.1)

            # Verify REAL Guardrail 3 masked invented safety number '15' (not in source '20%')!
            boundary = next(f for f in reg_json["findings"] if f["findingType"] == ai_rules.T_BOUNDARY)
            self.assertIn("⟦안전 기준값: 입력 필요⟧", boundary["proposals"][0]["after"])
            self.assertTrue(boundary["proposals"][0]["needsInput"])

            # Verify non-safety timeout '5초' kept AI candidate label!
            quant = next(f for f in reg_json["findings"] if f["findingType"] == ai_rules.T_QUANT)
            self.assertTrue(quant["proposals"][0]["label"].startswith("AI 제안값 · 사용자 확인:"))


if __name__ == "__main__":
    unittest.main()
