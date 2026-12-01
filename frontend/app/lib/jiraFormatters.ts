import {
  designDiagrams,
  documentScenarios,
  documentValue,
} from "./artifacts/document.mjs";

export type ComposerDocType = "issue" | "voc" | "functional" | "nonfunctional" | "detail-design";

export type ComparisonRow = {
  item: string;
  before: string;
  after: string;
};

export type ScenarioRow = {
  type: string;
  label: string;
  precondition: string;
  scenario: string;
  postcondition: string;
};

export type EditableDocModel = {
  type: ComposerDocType;
  summary: string;
  // Issue (SEMES 6-item corporate template + comparison table)
  symptom: string;
  improvementReq: string;
  changeScope: string;
  constraintsNote: string;
  beforeState: string;
  afterState: string;
  includeTable: boolean;
  changeTable: ComparisonRow[];
  // SWVOC
  requester: string;
  requestContent: string;
  specialNotes: string;
  // FR / NFR
  overview: string;
  scenarios: ScenarioRow[];
  // Detail Design
  designDescription: string;
  classDiagram: string;
  seqAsIs: string;
  seqToBe: string;
};

function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => toText(item))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${toText(v)}`)
      .filter((s) => !s.endsWith(": "))
      .join("\n");
  }
  return String(value);
}

export function splitBullets(text: string): string[] {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim().replace(/^[-*•]\s+/, ""))
    .filter(Boolean);
}

export function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function prefixFor(type: ComposerDocType): string {
  switch (type) {
    case "voc":
      return "[SWVOC] ";
    case "functional":
      return "[FR] ";
    case "nonfunctional":
      return "[NFR] ";
    case "detail-design":
      return "[상세설계] ";
    default:
      return "";
  }
}

export function buildEditableModel(
  type: ComposerDocType,
  issueTitle: string,
  content: Record<string, unknown>
): EditableDocModel {
  const beforeState = toText(documentValue(content, "beforeState"));
  const afterState = toText(documentValue(content, "afterState"));
  const scenariosRaw = documentScenarios(content) as Array<{
    type: string;
    label: string;
    precondition?: unknown;
    scenario?: unknown;
    postcondition?: unknown;
  }>;
  const diagrams = designDiagrams(content);

  const defaultRows: ComparisonRow[] =
    beforeState || afterState
      ? [
          {
            item: "핵심 동작",
            before: splitBullets(beforeState)[0] || beforeState || "기존 동작",
            after: splitBullets(afterState)[0] || afterState || "개선 동작",
          },
        ]
      : [];

  const prefix = prefixFor(type);
  const rawTitle = issueTitle.trim() || "개발 산출물";
  const summary = prefix && !rawTitle.startsWith("[") ? `${prefix}${rawTitle}` : rawTitle;

  return {
    type,
    summary,
    symptom: toText(documentValue(content, "symptom")),
    improvementReq: toText(documentValue(content, "improvementReq")),
    changeScope: toText(documentValue(content, "changeScope")),
    constraintsNote: toText(documentValue(content, "constraintsNote")),
    beforeState,
    afterState,
    includeTable: defaultRows.length > 0,
    changeTable: defaultRows,
    requester: toText(documentValue(content, "requester")),
    requestContent: toText(documentValue(content, "requestContent")),
    specialNotes: toText(documentValue(content, "specialNotes")),
    overview: toText(documentValue(content, "overview")),
    scenarios: scenariosRaw.map((row) => ({
      type: row.type,
      label: row.label,
      precondition: toText(row.precondition),
      scenario: toText(row.scenario),
      postcondition: toText(row.postcondition),
    })),
    designDescription: toText(documentValue(content, "description")),
    classDiagram: diagrams.classes || "",
    seqAsIs: diagrams.before || "",
    seqToBe: diagrams.after || "",
  };
}

function wikiBullets(text: string): string {
  const items = splitBullets(text);
  return items.length ? items.map((i) => `* ${i}`).join("\n") : "* -";
}

function safeCell(text: string): string {
  const cleaned = String(text || "-")
    .replace(/\r\n/g, "\n")
    .replace(/\|/g, "/")
    .replace(/\n+/g, " / ")
    .trim();
  return cleaned || "-";
}

export function buildJiraWikiFromModel(m: EditableDocModel): string {
  if (m.type === "issue") {
    const tableBlock =
      m.includeTable && m.changeTable.length
        ? [
            "",
            "||항목||변경 전 (AS-IS)||변경 후 (TO-BE)||",
            ...m.changeTable.map((r) => `|${safeCell(r.item)}|${safeCell(r.before)}|${safeCell(r.after)}|`),
          ].join("\n")
        : "";

    return [
      "*<요구사항 접수>*",
      "*1. 현상기록*",
      wikiBullets(m.symptom),
      "",
      "*2. 개선 요청사항*",
      wikiBullets(m.improvementReq),
      "",
      "----",
      "*<요구사항 개발>*",
      "*1. 변경 범위 입력*",
      wikiBullets(m.changeScope),
      "",
      "*2. 제약 사항 정의*",
      wikiBullets(m.constraintsNote),
      "",
      "----",
      "*<변경점 설계>*",
      "*1. 변경 전*",
      wikiBullets(m.beforeState),
      "",
      "*2. 변경 후*",
      wikiBullets(m.afterState),
      tableBlock,
    ]
      .join("\n")
      .trim();
  }

  if (m.type === "voc") {
    return [
      "*<SWVOC · 고객 요청 명세>*",
      "",
      "||항목||내용||",
      `|요청자|${safeCell(m.requester)}|`,
      "",
      "*1. 고객 요청 내용*",
      wikiBullets(m.requestContent),
      "",
      "*2. 특이 사항*",
      wikiBullets(m.specialNotes),
    ].join("\n");
  }

  if (m.type === "functional" || m.type === "nonfunctional") {
    const title = m.type === "functional" ? "기능 요구사항 (FR)" : "비기능 요구사항 (NFR)";
    const scenarioRows = m.scenarios.map(
      (s) => `|${safeCell(s.label)}|${safeCell(s.precondition)}|${safeCell(s.scenario)}|${safeCell(s.postcondition)}|`
    );
    return [
      `*<${title}>*`,
      "*1. 요구사항 개요*",
      wikiBullets(m.overview),
      "",
      "*2. 제약 조건*",
      wikiBullets(m.constraintsNote),
      "",
      "----",
      "*3. 동작 시나리오*",
      "||구분||선행 조건||수행 시나리오||후행 조건||",
      ...scenarioRows,
    ].join("\n");
  }

  // detail-design
  const blocks: string[] = [
    "*<상세 설계 (Detail Design)>*",
    "*1. 설계 개요*",
    wikiBullets(m.designDescription),
  ];
  if (m.classDiagram.trim()) {
    blocks.push("", "----", "*2. 클래스 다이어그램*", "{code:title=Class Diagram}", m.classDiagram.trim(), "{code}");
  }
  if (m.seqAsIs.trim()) {
    blocks.push("", "*3. 변경 전 시퀀스 (AS-IS)*", "{code:title=AS-IS Sequence}", m.seqAsIs.trim(), "{code}");
  }
  if (m.seqToBe.trim()) {
    blocks.push("", "*4. 변경 후 시퀀스 (TO-BE)*", "{code:title=TO-BE Sequence}", m.seqToBe.trim(), "{code}");
  }
  return blocks.join("\n").trim();
}

function htmlBullets(text: string): string {
  const items = splitBullets(text);
  if (!items.length) return `<p style="color:#94a3b8;margin:4px 0 12px;">-</p>`;
  return `<ul style="margin:6px 0 14px;padding-left:22px;line-height:1.7;">${items
    .map((i) => `<li style="margin:3px 0;">${escapeHtml(i)}</li>`)
    .join("")}</ul>`;
}

export function buildRichHtmlFromModel(m: EditableDocModel): string {
  if (m.type === "issue") {
    const tableHtml =
      m.includeTable && m.changeTable.length
        ? `<table style="border-collapse:collapse;width:100%;margin-top:12px;font-size:13.5px;">
            <thead>
              <tr>
                <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:24%;">항목</th>
                <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:38%;">변경 전 (AS-IS)</th>
                <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:9px 12px;text-align:left;width:38%;">변경 후 (TO-BE)</th>
              </tr>
            </thead>
            <tbody>
              ${m.changeTable
                .map(
                  (r) => `<tr>
                    <td style="border:1px solid #cbd5e1;padding:9px 12px;font-weight:700;background:#f8fafc;">${escapeHtml(r.item)}</td>
                    <td style="border:1px solid #cbd5e1;padding:9px 12px;">${escapeHtml(r.before)}</td>
                    <td style="border:1px solid #cbd5e1;padding:9px 12px;">${escapeHtml(r.after)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`
        : "";

    return [
      `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;요구사항 접수&gt;</strong></p>`,
      `<p style="margin:6px 0 2px;"><strong>1. 현상기록</strong></p>`,
      htmlBullets(m.symptom),
      `<p style="margin:6px 0 2px;"><strong>2. 개선 요청사항</strong></p>`,
      htmlBullets(m.improvementReq),
      `<hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />`,
      `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;요구사항 개발&gt;</strong></p>`,
      `<p style="margin:6px 0 2px;"><strong>1. 변경 범위 입력</strong></p>`,
      htmlBullets(m.changeScope),
      `<p style="margin:6px 0 2px;"><strong>2. 제약 사항 정의</strong></p>`,
      htmlBullets(m.constraintsNote),
      `<hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />`,
      `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;변경점 설계&gt;</strong></p>`,
      `<p style="margin:6px 0 2px;"><strong>1. 변경 전</strong></p>`,
      htmlBullets(m.beforeState),
      `<p style="margin:6px 0 2px;"><strong>2. 변경 후</strong></p>`,
      htmlBullets(m.afterState),
      tableHtml,
    ].join("");
  }

  if (m.type === "voc") {
    return [
      `<p style="font-size:15px;color:#0052cc;margin:0 0 10px;"><strong>&lt;SWVOC · 고객 요청 명세&gt;</strong></p>`,
      `<table style="border-collapse:collapse;width:100%;margin-bottom:16px;font-size:13.5px;"><tbody><tr><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:8px 12px;text-align:left;width:180px;">요청자</th><td style="border:1px solid #cbd5e1;padding:8px 12px;">${escapeHtml(m.requester || "-")}</td></tr></tbody></table>`,
      `<p style="margin:6px 0 2px;"><strong>1. 고객 요청 내용</strong></p>`,
      htmlBullets(m.requestContent),
      `<p style="margin:6px 0 2px;"><strong>2. 특이 사항</strong></p>`,
      htmlBullets(m.specialNotes),
    ].join("");
  }

  if (m.type === "functional" || m.type === "nonfunctional") {
    const title = m.type === "functional" ? "기능 요구사항 (FR)" : "비기능 요구사항 (NFR)";
    const rowsHtml = m.scenarios
      .map(
        (s) => `<tr>
          <td style="border:1px solid #cbd5e1;padding:9px 11px;font-weight:700;background:#f8fafc;white-space:nowrap;">${escapeHtml(s.label)}</td>
          <td style="border:1px solid #cbd5e1;padding:9px 11px;white-space:pre-wrap;">${escapeHtml(s.precondition || "-")}</td>
          <td style="border:1px solid #cbd5e1;padding:9px 11px;white-space:pre-wrap;">${escapeHtml(s.scenario || "-")}</td>
          <td style="border:1px solid #cbd5e1;padding:9px 11px;white-space:pre-wrap;">${escapeHtml(s.postcondition || "-")}</td>
        </tr>`
      )
      .join("");
    return [
      `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;${title}&gt;</strong></p>`,
      `<p style="margin:6px 0 2px;"><strong>1. 요구사항 개요</strong></p>`,
      htmlBullets(m.overview),
      `<p style="margin:6px 0 2px;"><strong>2. 제약 조건</strong></p>`,
      htmlBullets(m.constraintsNote),
      `<hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />`,
      `<p style="margin:6px 0 8px;"><strong>3. 동작 시나리오</strong></p>`,
      `<table style="border-collapse:collapse;width:100%;font-size:13px;"><thead><tr><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:8px 11px;text-align:left;width:110px;">구분</th><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:8px 11px;text-align:left;width:24%;">선행 조건</th><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:8px 11px;text-align:left;width:40%;">수행 시나리오</th><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:8px 11px;text-align:left;">후행 조건</th></tr></thead><tbody>${rowsHtml}</tbody></table>`,
    ].join("");
  }

  // detail-design
  const codeBlock = (title: string, code: string) =>
    code.trim()
      ? `<p style="margin:14px 0 6px;"><strong>${escapeHtml(title)}</strong></p><pre style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;font-family:Consolas,Menlo,monospace;font-size:12.5px;white-space:pre-wrap;overflow-x:auto;">${escapeHtml(code.trim())}</pre>`
      : "";

  return [
    `<p style="font-size:15px;color:#0052cc;margin:0 0 8px;"><strong>&lt;상세 설계 (Detail Design)&gt;</strong></p>`,
    `<p style="margin:6px 0 2px;"><strong>1. 설계 개요</strong></p>`,
    htmlBullets(m.designDescription),
    codeBlock("2. 클래스 다이어그램 (Mermaid)", m.classDiagram),
    codeBlock("3. 변경 전 시퀀스 (AS-IS)", m.seqAsIs),
    codeBlock("4. 변경 후 시퀀스 (TO-BE)", m.seqToBe),
  ].join("");
}

export function buildCleanPlainFromModel(m: EditableDocModel): string {
  return buildJiraWikiFromModel(m)
    .replace(/\*<([^>]+)>\*/g, "<$1>")
    .replace(/^\*([^*]+)\*$/gm, "$1")
    .replace(/^\*\s+/gm, "  • ")
    .replace(/^----$/gm, "")
    .replace(/\{code(?::[^}]*)?\}/gi, "----------------------------------------");
}
