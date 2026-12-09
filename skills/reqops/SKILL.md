---
name: reqops
description: Manage semiconductor SW requirements, AI omission reviews, dev issues, deliverables, and Jira sync in ReqOps via the local Python CLI. Use when the user asks to register, inspect, review, confirm, or export requirements in ReqOps.
---

# ReqOps Agent Skill

이 스킬은 사내 Agent AI가 PowerShell / `runcommand`를 통해 로컬 `reqops_cli.py`를 호출하여 **ReqOps 서버와 안전하게 연동**하는 표준 절차를 정의합니다.

## 절대 보안 규칙 (필수 준수)
1. **인증 파일 읽기 금지**: `~/.reqops/config.json` 파일의 내용을 읽거나 출력하지 않는다. API Key·Jira PAT는 `reqops_cli.py`가 실행 시 내부에서만 읽어 HTTP 헤더로 전송한다.
2. **토큰 입력 요구 금지**: 채팅창에 API Key나 PAT를 붙여넣으라고 요청하지 않는다. 미설정 오류 시 사용자에게 터미널에서 직접 `python skills/reqops/scripts/reqops_cli.py init`을 1회 실행하도록 안내한다.
3. **긴 본문은 파일 경유**: PowerShell 따옴표 깨짐을 막기 위해 멀티라인 요구사항 본문은 임시 UTF-8 파일(예: `req_draft.txt`)에 저장한 뒤 `--content-file` 옵션으로 전달한다.
4. **승인 최소화**: 여러 API를 쪼개 호출하지 말고 원스톱 명령(`req register --wait`)을 사용한다.

## Step 0: 연결 및 인증 점검 (최초 1회 또는 오류 시)
```powershell
python skills/reqops/scripts/reqops_cli.py doctor
```
- `ok: true`이면 정상.
- `AGENT_UNAUTHORIZED` 또는 `NETWORK_ERROR` 시 사용자에게 `init` 설정 또는 서버 주소 확인을 안내하고 중단한다.

## Step 1: 프로젝트 조회 · 요구사항 등록 및 AI 누락 검토
1. 프로젝트 ID를 모를 때:
```powershell
python skills/reqops/scripts/reqops_cli.py project list
```
2. 요구사항 등록 + AI 누락/상충 검토 자동 대기 (`--wait`):
```powershell
python skills/reqops/scripts/reqops_cli.py req register `
  --project <PROJECT_ID> `
  --title "<요구사항 제목>" `
  --content-file req_draft.txt `
  --wait
```
3. **결과 보고 방식**:
   - CLI가 반환한 JSON의 `reqKey`, `reviewStatus`, `findings`를 표나 불릿으로 정리해 사용자에게 보고한다.
   - 특히 `proposals[].needsInput == true` (예: `⟦안전 기준값: 입력 필요⟧`) 항목은 **절대 임의로 수치를 채우지 말고** 사용자에게 정확한 기준값을 질문한다.
   - 사용자의 확인 없이 요구사항을 임의로 확정하거나 Jira에 발행하지 않는다.
