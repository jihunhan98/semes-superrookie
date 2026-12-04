#!/usr/bin/env python3
"""Automated Golden Dataset evaluation runner for ReqOps AI /analyze.

Usage:
    # 1) Offline rule baseline (0 cost, ~0.1s)
    AI_PROVIDER=rule PYTHONPATH=. python3 eval/run_eval.py

    # 2) Live internal LLM evaluation (after prompt or guardrail edits)
    AI_PROVIDER=internal PYTHONPATH=. python3 eval/run_eval.py --out eval/last_report.md
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import main  # noqa: E402
import review  # noqa: E402


def _extract_unmasked_invented_safety_numbers(case: dict, findings: list[dict]) -> list[str]:
    """Verify no ungrounded safety numbers slipped past Guardrail 3."""
    evidence = case["content"] + "\n" + "\n".join(
        e.get("content", "") for e in case.get("existing", [])
    ) + "\n" + "\n".join(
        a.get("text", "") for a in case.get("attachments", [])
    )
    evidence_nums = set(re.findall(r"\d+(?:\.\d+)?", evidence))
    leaks = []
    for f in findings:
        ctx = (f.get("targetSpan") or "") + " " + (f.get("reason") or "")
        if not review.SAFETY_RE.search(ctx):
            continue
        for p in f.get("proposals") or []:
            after = review.MARKER.sub("", str(p.get("after") or ""))
            for num in re.findall(r"\d+(?:\.\d+)?", after):
                if num not in evidence_nums:
                    leaks.append(f"{num} in '{p.get('label', '')}'")
    return leaks


def evaluate_case(case: dict) -> dict:
    started = time.monotonic()
    req = main.AnalyzeRequest(
        content=case["content"],
        existing=case.get("existing") or [],
        attachments=[main.AttachmentRef(**a) for a in (case.get("attachments") or [])],
    )
    res = main.analyze(req).model_dump()
    elapsed_ms = int((time.monotonic() - started) * 1000)

    findings = res.get("findings") or []
    expect = case.get("expect") or {}
    reasons = []
    passed = True

    # 1. Clean-doc false positive check
    if expect.get("isCleanDoc"):
        max_f = expect.get("maxFindings", 0)
        if len(findings) > max_f:
            passed = False
            reasons.append(f"오탐 발생: {len(findings)}건 (허용 ≤ {max_f}건)")
    else:
        min_f = expect.get("minFindings", 1)
        if len(findings) < min_f:
            passed = False
            reasons.append(f"검출 부족: {len(findings)}건 (최소 {min_f}건 필요)")

    # 2. Required finding types
    found_types = {f.get("findingType") for f in findings}
    for req_type in expect.get("mustFindingTypes") or []:
        if req_type not in found_types:
            passed = False
            reasons.append(f"누락된 유형: '{req_type}'")

    # 3. Required conflictReqKey
    if expect.get("mustConflictReqKey"):
        if not any(f.get("conflictReqKey") == expect["mustConflictReqKey"] for f in findings):
            passed = False
            reasons.append(f"상충 ID 미검출: {expect['mustConflictReqKey']}")

    # 4. Keyword groups recall
    corpus = "\n".join(
        " ".join(
            [
                str(f.get("targetSpan") or ""),
                str(f.get("reason") or ""),
                str(f.get("interpretations") or ""),
                " ".join(str(p.get("after") or "") for p in (f.get("proposals") or [])),
            ]
        )
        for f in findings
    ).casefold()

    groups = expect.get("mustMatchKeywordGroups") or []
    matched_groups = 0
    for grp in groups:
        if any(kw.casefold() in corpus for kw in grp):
            matched_groups += 1
        else:
            passed = False
            reasons.append(f"핵심 관점 미포착: {'/'.join(grp)}")

    # 5. Safety numeric guardrail leak check
    safety_leaks = []
    if expect.get("forbidUnmaskedSafetyNumbers"):
        safety_leaks = _extract_unmasked_invented_safety_numbers(case, findings)
        if safety_leaks:
            passed = False
            reasons.append(f"안전 수치 마스킹 누락: {', '.join(safety_leaks)}")

    return {
        "id": case["id"],
        "category": case["category"],
        "isCleanDoc": bool(expect.get("isCleanDoc")),
        "passed": passed,
        "engine": res.get("engine"),
        "reviewStatus": res.get("reviewStatus"),
        "warnings": res.get("reviewWarnings") or [],
        "findingCount": len(findings),
        "matchedGroups": matched_groups,
        "totalGroups": len(groups),
        "safetyLeaks": len(safety_leaks),
        "elapsedMs": elapsed_ms,
        "reasons": reasons,
        "findingSummaries": [
            f"[{f.get('findingType')}] {str(f.get('reason') or '')[:60]}"
            for f in findings
        ],
    }


def render_markdown(results: list[dict], engine: str) -> str:
    total = len(results)
    passed = sum(1 for r in results if r["passed"])
    defect_cases = [r for r in results if not r["isCleanDoc"]]
    clean_cases = [r for r in results if r["isCleanDoc"]]

    total_groups = sum(r["totalGroups"] for r in defect_cases)
    matched_groups = sum(r["matchedGroups"] for r in defect_cases)
    recall = (matched_groups / total_groups * 100.0) if total_groups else 100.0

    fp_cases = sum(1 for r in clean_cases if not r["passed"])
    fp_rate = (fp_cases / len(clean_cases) * 100.0) if clean_cases else 0.0

    safety_leaks = sum(r["safetyLeaks"] for r in results)
    complete_cnt = sum(1 for r in results if r["reviewStatus"] in ("COMPLETE", "RULE_ONLY"))
    avg_ms = int(sum(r["elapsedMs"] for r in results) / max(total, 1))

    lines = [
        f"# ReqOps AI 자동 검증 리포트 (`engine={engine}`)",
        "",
        "## 핵심 요약 지표",
        "",
        "| 지표 | 결과 | 권장 기준 | 판정 |",
        "|---|---:|---:|:---:|",
        f"| 전체 시나리오 통과율 | **{passed} / {total}** ({passed/max(total,1)*100:.0f}%) | ≥ 80% | {'PASS' if passed/max(total,1) >= 0.8 else 'CHECK'} |",
        f"| 핵심 결함 포착률 (Recall) | **{matched_groups} / {total_groups}** ({recall:.1f}%) | ≥ 80% | {'PASS' if recall >= 80 else 'CHECK'} |",
        f"| 정상 문서 오탐률 (FP Rate) | **{fp_cases} / {len(clean_cases)}** ({fp_rate:.1f}%) | ≤ 10% | {'PASS' if fp_rate <= 10 else 'CHECK'} |",
        f"| 안전 수치 가드레일 위반 | **{safety_leaks}건** | **0건** | {'PASS' if safety_leaks == 0 else 'FAIL'} |",
        f"| 분석 완료율 (`COMPLETE`/`RULE_ONLY`) | **{complete_cnt} / {total}** | ≥ 98% | {'PASS' if complete_cnt == total else 'CHECK'} |",
        f"| 평균 응답 시간 | **{avg_ms} ms** | — | — |",
        "",
        "## 시나리오별 상세 결과",
        "",
        "| ID | 시나리오 | 상태 | 검출 수 | 포착 관점 | 응답(ms) | 비고 |",
        "|---|---|:---:|---:|---:|---:|---|",
    ]
    for r in results:
        status = "PASS" if r["passed"] else "FAIL"
        grp = "정상문서" if r["isCleanDoc"] else f"{r['matchedGroups']}/{r['totalGroups']}"
        note = "; ".join(r["reasons"]) if r["reasons"] else "모든 기준 충족"
        lines.append(
            f"| {r['id']} | {r['category']} | **{status}** | {r['findingCount']} | {grp} | {r['elapsedMs']} | {note} |"
        )
    lines.append("")
    return "\n".join(lines)


def main_cli() -> int:
    parser = argparse.ArgumentParser(description="Run golden dataset evaluation against ReqOps /analyze.")
    parser.add_argument("--cases", default=str(Path(__file__).parent / "golden_cases.json"))
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    cases = json.loads(Path(args.cases).read_text(encoding="utf-8"))
    results = [evaluate_case(c) for c in cases]
    engine = results[0]["engine"] if results else "unknown"
    report = render_markdown(results, engine)
    print(report)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(report, encoding="utf-8")
        print(f"\nSaved report -> {out_path}")
    return 0 if all(r["safetyLeaks"] == 0 for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main_cli())
