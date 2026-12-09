#!/usr/bin/env python3
"""ReqOps Headless CLI for Internal Agent AI (PowerShell & Linux/macOS compatible).

Zero third-party dependencies (Python 3.9+ stdlib only).
Reads credentials strictly from environment variables or local user config (~/.reqops/config.json)
and NEVER prints API keys or PATs to stdout/stderr.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# Force UTF-8 output on Windows PowerShell consoles so Korean JSON never garbles.
if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

DEFAULT_CONFIG_PATH = Path.home() / ".reqops" / "config.json"


def _emit(payload: dict, *, exit_code: int = 0) -> int:
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return exit_code


def _load_config(config_path: Path) -> dict:
    file_cfg: dict = {}
    if config_path.exists():
        try:
            raw = json.loads(config_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                file_cfg = raw
        except Exception:
            file_cfg = {}

    base_url = (os.getenv("REQOPS_BASE_URL") or file_cfg.get("baseUrl") or "http://localhost:8080").rstrip("/")
    user_id_raw = os.getenv("REQOPS_USER_ID") or file_cfg.get("userId")
    user_id = int(user_id_raw) if user_id_raw is not None and str(user_id_raw).strip() else None
    api_key = (os.getenv("REQOPS_API_KEY") or file_cfg.get("apiKey") or "").strip()
    timeout = float(os.getenv("REQOPS_TIMEOUT_SEC") or file_cfg.get("timeoutSec") or 30.0)
    return {
        "baseUrl": base_url,
        "userId": user_id,
        "apiKey": api_key,
        "timeoutSec": timeout,
        "configPath": str(config_path),
    }


def _http_json(
    cfg: dict,
    method: str,
    path: str,
    *,
    body: dict | None = None,
    query: dict | None = None,
    timeout: float | None = None,
) -> tuple[int, dict | list | None]:
    url = cfg["baseUrl"] + path
    if query:
        filtered = {k: v for k, v in query.items() if v is not None}
        if filtered:
            url += "?" + urllib.parse.urlencode(filtered)
    headers = {
        "Accept": "application/json",
        "X-ReqOps-Actor": "agent",
    }
    if cfg.get("apiKey"):
        headers["Authorization"] = f"Bearer {cfg['apiKey']}"
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout or cfg["timeoutSec"]) as res:
            raw = res.read().decode("utf-8", errors="replace")
            return res.status, json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace") if err.fp else ""
        try:
            parsed = json.loads(raw) if raw.strip() else {"message": err.reason}
        except Exception:
            parsed = {"message": raw[:300] or str(err.reason)}
        return err.code, parsed
    except urllib.error.URLError as err:
        return 0, {"code": "NETWORK_ERROR", "message": f"ReqOps 서버({cfg['baseUrl']})에 연결할 수 없습니다: {err.reason}"}
    except TimeoutError:
        return 0, {"code": "TIMEOUT", "message": f"ReqOps 서버({cfg['baseUrl']}) 응답 시간이 초과되었습니다."}


def _require_user_id(cfg: dict, cli_user_id: int | None) -> int:
    uid = cli_user_id if cli_user_id is not None else cfg.get("userId")
    if uid is None:
        raise ValueError("userId가 설정되지 않았습니다. `reqops_cli.py init`을 실행하거나 --user-id / REQOPS_USER_ID를 지정하세요.")
    return int(uid)


def _summarize_findings(detail: dict) -> list[dict]:
    items = []
    for idx, f in enumerate(detail.get("findings") or [], 1):
        proposals = [
            {
                "label": p.get("label"),
                "operation": p.get("operation"),
                "after": p.get("after"),
                "needsInput": bool(p.get("needsInput")),
            }
            for p in (f.get("proposals") or [])
        ]
        items.append({
            "index": idx,
            "id": f.get("id"),
            "findingType": f.get("findingType"),
            "severity": f.get("severity"),
            "targetSpan": f.get("targetSpan"),
            "reason": f.get("reason"),
            "interpretations": f.get("interpretations"),
            "conflictReqKey": f.get("conflictReqKey"),
            "proposals": proposals,
        })
    return items


# ── Subcommand handlers ───────────────────────────────────────────────────────

def cmd_init(args: argparse.Namespace, config_path: Path) -> int:
    existing = {}
    if config_path.exists():
        try:
            existing = json.loads(config_path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    if args.non_interactive:
        base_url = (args.base_url or existing.get("baseUrl") or "http://localhost:8080").rstrip("/")
        user_id = args.user_id if args.user_id is not None else existing.get("userId")
        api_key = args.api_key if args.api_key is not None else existing.get("apiKey", "")
    else:
        default_url = existing.get("baseUrl") or "http://localhost:8080"
        base_url = (input(f"ReqOps Backend URL [{default_url}]: ").strip() or default_url).rstrip("/")
        default_uid = str(existing.get("userId") or "")
        uid_in = input(f"ReqOps User ID [{default_uid}]: ").strip() or default_uid
        user_id = int(uid_in) if uid_in else None
        api_key_in = getpass.getpass("Agent API Key (없으면 Enter): ").strip()
        api_key = api_key_in if api_key_in else existing.get("apiKey", "")

    saved = {
        "baseUrl": base_url,
        "userId": user_id,
        "apiKey": api_key,
    }
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(saved, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(config_path, 0o600)
    except Exception:
        pass
    return _emit({
        "ok": True,
        "configPath": str(config_path),
        "baseUrl": base_url,
        "userId": user_id,
        "apiKeyConfigured": bool(api_key),
    })


def cmd_doctor(args: argparse.Namespace, cfg: dict) -> int:
    status, health = _http_json(cfg, "GET", "/api/health")
    checks = {
        "backendReachable": status == 200,
        "httpStatus": status,
        "health": health if status == 200 else None,
        "authConfiguredLocally": bool(cfg.get("apiKey")),
        "userIdConfigured": cfg.get("userId") is not None,
    }
    if status != 200:
        return _emit({
            "ok": False,
            "baseUrl": cfg["baseUrl"],
            "checks": checks,
            "error": health,
        }, exit_code=1)

    # Also verify authenticated project list call if userId is configured.
    if cfg.get("userId") is not None:
        p_status, p_body = _http_json(cfg, "GET", "/api/projects", query={"userId": cfg["userId"]})
        checks["projectsCheckHttpStatus"] = p_status
        checks["projectCount"] = len(p_body) if p_status == 200 and isinstance(p_body, list) else None
        if p_status != 200:
            return _emit({
                "ok": False,
                "baseUrl": cfg["baseUrl"],
                "checks": checks,
                "error": p_body,
            }, exit_code=1)

    return _emit({
        "ok": True,
        "baseUrl": cfg["baseUrl"],
        "checks": checks,
    })


def cmd_project_list(args: argparse.Namespace, cfg: dict) -> int:
    uid = _require_user_id(cfg, args.user_id)
    status, data = _http_json(cfg, "GET", "/api/projects", query={"userId": uid})
    if status != 200:
        return _emit({"ok": False, "httpStatus": status, "error": data}, exit_code=1)
    return _emit({"ok": True, "projects": data})


def cmd_project_create(args: argparse.Namespace, cfg: dict) -> int:
    uid = _require_user_id(cfg, args.user_id)
    payload = {
        "userId": uid,
        "name": args.name,
        "customer": args.customer or "",
        "description": args.description or "",
    }
    status, data = _http_json(cfg, "POST", "/api/projects", body=payload)
    if status not in (200, 201):
        return _emit({"ok": False, "httpStatus": status, "error": data}, exit_code=1)
    return _emit({"ok": True, "project": data})


def cmd_req_list(args: argparse.Namespace, cfg: dict) -> int:
    uid = _require_user_id(cfg, args.user_id)
    status, data = _http_json(cfg, "GET", f"/api/projects/{args.project}/requirements", query={"userId": uid})
    if status != 200:
        return _emit({"ok": False, "httpStatus": status, "error": data}, exit_code=1)
    return _emit({"ok": True, "projectId": args.project, "requirements": data})


def cmd_req_get(args: argparse.Namespace, cfg: dict) -> int:
    uid = _require_user_id(cfg, args.user_id)
    status, data = _http_json(cfg, "GET", f"/api/projects/{args.project}/requirements/{args.req}", query={"userId": uid})
    if status != 200 or not isinstance(data, dict):
        return _emit({"ok": False, "httpStatus": status, "error": data}, exit_code=1)
    return _emit({
        "ok": True,
        "requirement": {
            "id": data.get("id"),
            "projectId": data.get("projectId"),
            "reqKey": data.get("reqKey"),
            "title": data.get("title"),
            "state": data.get("state"),
            "version": data.get("version"),
            "content": data.get("content"),
            "aiEngine": data.get("aiEngine"),
            "reviewContext": data.get("reviewContext"),
            "findings": _summarize_findings(data),
        },
    })


def cmd_req_register(args: argparse.Namespace, cfg: dict) -> int:
    uid = _require_user_id(cfg, args.user_id)
    if args.content_file:
        content = Path(args.content_file).read_text(encoding="utf-8").strip()
    elif args.content:
        content = args.content.strip()
    else:
        raise ValueError("--content 또는 --content-file 중 하나를 반드시 지정해야 합니다.")
    if not content:
        raise ValueError("요구사항 본문이 비어 있습니다.")

    body = {
        "userId": uid,
        "reqKey": args.req_key or None,
        "title": args.title.strip(),
        "content": content,
        "requesterDept": args.requester_dept or None,
        "requesterName": args.requester_name or None,
    }
    status, created = _http_json(cfg, "POST", f"/api/projects/{args.project}/requirements", body=body)
    if status not in (200, 201) or not isinstance(created, dict):
        return _emit({"ok": False, "httpStatus": status, "error": created}, exit_code=1)

    req_id = created.get("id")
    detail = created
    waited_sec = 0.0
    timed_out = False

    if args.wait and req_id is not None:
        deadline = time.monotonic() + float(args.wait_timeout)
        started = time.monotonic()
        while detail.get("reviewContext") is None:
            if time.monotonic() >= deadline:
                timed_out = True
                break
            time.sleep(float(args.poll_interval))
            p_status, polled = _http_json(
                cfg,
                "GET",
                f"/api/projects/{args.project}/requirements/{req_id}",
                query={"userId": uid},
            )
            if p_status == 200 and isinstance(polled, dict):
                detail = polled
        waited_sec = round(time.monotonic() - started, 2)

    findings = _summarize_findings(detail)
    review_ctx = detail.get("reviewContext") or {}
    return _emit({
        "ok": not timed_out,
        "id": detail.get("id"),
        "projectId": detail.get("projectId"),
        "reqKey": detail.get("reqKey"),
        "title": detail.get("title"),
        "state": detail.get("state"),
        "aiEngine": detail.get("aiEngine"),
        "reviewStatus": review_ctx.get("status") if review_ctx else ("TIMEOUT" if timed_out else "PENDING"),
        "reviewWarnings": review_ctx.get("reviewWarnings") or [],
        "waitedSec": waited_sec,
        "findingCount": len(findings),
        "findings": findings,
        "nextStep": (
            "검출된 누락·모호성 항목을 사용자에게 요약 보고하고, 수정 방향 확인 후 확정 단계로 진행하세요."
            if findings
            else "AI 검토에서 추가 누락이 발견되지 않았습니다. 사용자 확인 후 확정 및 이슈 분할을 진행하세요."
        ),
    }, exit_code=1 if timed_out else 0)


# ── Argument parser ───────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="reqops_cli.py", description="ReqOps CLI for Internal Agent AI")
    p.add_argument("--config", default=str(DEFAULT_CONFIG_PATH), help="Local config file path")
    sub = p.add_subparsers(dest="command", required=True)

    # init
    p_init = sub.add_parser("init", help="Save ReqOps URL, userId, API Key to local config (~/.reqops/config.json)")
    p_init.add_argument("--non-interactive", action="store_true")
    p_init.add_argument("--base-url")
    p_init.add_argument("--user-id", type=int)
    p_init.add_argument("--api-key")

    # doctor
    sub.add_parser("doctor", help="Check ReqOps server connectivity, DB/AI health, and authentication")

    # project
    p_proj = sub.add_parser("project", help="Project commands")
    sp_proj = p_proj.add_subparsers(dest="subcommand", required=True)
    p_pl = sp_proj.add_parser("list", help="List accessible projects")
    p_pl.add_argument("--user-id", type=int)
    p_pc = sp_proj.add_parser("create", help="Create a new project")
    p_pc.add_argument("--name", required=True)
    p_pc.add_argument("--customer", default="")
    p_pc.add_argument("--description", default="")
    p_pc.add_argument("--user-id", type=int)

    # req
    p_req = sub.add_parser("req", help="Requirement commands")
    sp_req = p_req.add_subparsers(dest="subcommand", required=True)

    p_rl = sp_req.add_parser("list", help="List requirements in a project")
    p_rl.add_argument("--project", type=int, required=True)
    p_rl.add_argument("--user-id", type=int)

    p_rg = sp_req.add_parser("get", help="Get requirement detail and AI findings")
    p_rg.add_argument("--project", type=int, required=True)
    p_rg.add_argument("--req", type=int, required=True)
    p_rg.add_argument("--user-id", type=int)

    p_rr = sp_req.add_parser("register", help="Register a requirement and optionally wait for AI review")
    p_rr.add_argument("--project", type=int, required=True)
    p_rr.add_argument("--title", required=True)
    p_rr.add_argument("--content")
    p_rr.add_argument("--content-file")
    p_rr.add_argument("--req-key")
    p_rr.add_argument("--requester-dept")
    p_rr.add_argument("--requester-name")
    p_rr.add_argument("--wait", action="store_true", help="Poll until AI analysis finishes")
    p_rr.add_argument("--wait-timeout", type=float, default=180.0)
    p_rr.add_argument("--poll-interval", type=float, default=1.0)
    p_rr.add_argument("--user-id", type=int)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    config_path = Path(args.config)
    try:
        if args.command == "init":
            return cmd_init(args, config_path)
        cfg = _load_config(config_path)
        if args.command == "doctor":
            return cmd_doctor(args, cfg)
        if args.command == "project":
            if args.subcommand == "list":
                return cmd_project_list(args, cfg)
            if args.subcommand == "create":
                return cmd_project_create(args, cfg)
        if args.command == "req":
            if args.subcommand == "list":
                return cmd_req_list(args, cfg)
            if args.subcommand == "get":
                return cmd_req_get(args, cfg)
            if args.subcommand == "register":
                return cmd_req_register(args, cfg)
        return _emit({"ok": False, "error": "Unsupported command"}, exit_code=2)
    except Exception as exc:
        return _emit({"ok": False, "error": {"code": "CLI_ERROR", "message": str(exc)}}, exit_code=1)


if __name__ == "__main__":
    raise SystemExit(main())
