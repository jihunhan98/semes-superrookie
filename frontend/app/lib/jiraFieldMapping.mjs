/**
 * Automatic Jira custom-field mapping & payload routing across all 5 ReqOps deliverables.
 *
 * Goals:
 * 1. Never dump everything blindly into Jira's `description` field when the Jira Issue Type
 *    defines dedicated custom fields (e.g. Class Diagram, Sequence Diagram, 제약조건, 시나리오,
 *    요청자, 특이사항, 현상기록, 변경 범위, etc.).
 * 2. Never send raw Mermaid syntax (`classDiagram class Foo { ... }`) to Jira as plain text;
 *    instead emit Jira native attachment image embeds (`!class-diagram.png|width=880!`) into
 *    the dedicated Class/Sequence Diagram custom field (or description fallback).
 * 3. Keep any unmapped sections cleanly formatted inside `description` so zero data is lost.
 */

function norm(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()[\]·•/:]+/g, " ");
}

function compact(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()[\]·•/:]+/g, "");
}

function isWritableTextOrGenericCustomField(field) {
  if (!field || !field.id) return false;
  if (!field.custom) return false;
  // Exclude read-only / non-text structural custom fields (sprint, rank, epic link, dev status)
  const badTypes = new Set(["user", "group", "date", "datetime", "number", "issuelink", "project", "issuetype", "priority", "resolution", "status", "securitylevel"]);
  if (badTypes.has(String(field.schemaType || "").toLowerCase())) return false;
  return true;
}

/**
 * Semantic slots per ReqOps deliverable type.
 * Each slot defines how to recognize a matching Jira custom field by its display name.
 */
export const DELIVERABLE_SLOTS = {
  "detail-design": [
    {
      slot: "dd_description",
      label: "설계 설명",
      kind: "text",
      defaultTarget: "description",
      matchers: [
        (c) => (c === "설계설명" || c === "상세설계설명" || c === "detaildesign" || c === "designoverview" || c === "설계개요") ? 90 : 0,
      ],
    },
    {
      slot: "dd_class_diagram",
      label: "Class Diagram",
      kind: "diagram",
      filename: "class-diagram.png",
      matchers: [
        (c) => (c === "classdiagram" || c === "클래스다이어그램") ? 100 : 0,
        (c) => (c.includes("classdiagram") || c.includes("클래스다이어그램")) ? 95 : 0,
        (c) => (c.includes("클래스도") || c.includes("클래스구조") || c === "class") ? 80 : 0,
      ],
    },
    {
      slot: "dd_seq_asis",
      label: "Sequence Diagram (AS-IS)",
      kind: "diagram",
      filename: "sequence-as-is.png",
      matchers: [
        (c) => ((c.includes("sequence") || c.includes("시퀀스")) && (c.includes("asis") || c.includes("변경전") || c.includes("기존"))) ? 100 : 0,
      ],
    },
    {
      slot: "dd_seq_tobe",
      label: "Sequence Diagram (TO-BE)",
      kind: "diagram",
      filename: "sequence-to-be.png",
      matchers: [
        (c) => ((c.includes("sequence") || c.includes("시퀀스")) && (c.includes("tobe") || c.includes("변경후") || c.includes("신규"))) ? 100 : 0,
      ],
    },
    {
      slot: "dd_seq_combined",
      label: "Sequence Diagram",
      kind: "diagram_combined",
      matchers: [
        (c) => (c === "sequencediagram" || c === "시퀀스다이어그램") ? 100 : 0,
        (c) => ((c.includes("sequencediagram") || c.includes("시퀀스다이어그램") || c.includes("시퀀스도")) && !c.includes("asis") && !c.includes("tobe") && !c.includes("변경전") && !c.includes("변경후")) ? 92 : 0,
      ],
    },
  ],
  functional: [
    {
      slot: "req_overview",
      label: "요구사항 개요",
      kind: "text",
      defaultTarget: "description",
      matchers: [
        (c) => (c === "요구사항개요" || c === "기능개요" || c === "overview" || c === "개요") ? 95 : 0,
        (c) => (c.includes("요구사항개요") || c.includes("기능개요")) ? 88 : 0,
      ],
    },
    {
      slot: "req_constraints",
      label: "제약 조건",
      kind: "text",
      matchers: [
        (c) => (c === "제약조건" || c === "제약사항" || c === "constraints" || c === "constraint") ? 100 : 0,
        (c) => (c.includes("제약조건") || c.includes("제약사항") || c.includes("constraint")) ? 90 : 0,
      ],
    },
    {
      slot: "req_basic",
      label: "기본 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("기본시나리오") || c.includes("기본동작") || c.includes("basicscenario") || c.includes("mainflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_variant",
      label: "변형 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("변형시나리오") || c.includes("변형동작") || c.includes("대안시나리오") || c.includes("variantscenario") || c.includes("alternativeflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_exception",
      label: "예외 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("예외시나리오") || c.includes("예외동작") || c.includes("exceptionscenario") || c.includes("exceptionflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_scenarios",
      label: "동작 시나리오 (전체)",
      kind: "text",
      matchers: [
        (c) => (c === "시나리오" || c === "동작정의" || c === "동작시나리오" || c === "scenarios" || c === "scenario") ? 95 : 0,
        (c) => ((c.includes("시나리오") || c.includes("scenario")) && !c.includes("기본") && !c.includes("변형") && !c.includes("예외") && !c.includes("basic") && !c.includes("variant") && !c.includes("exception")) ? 85 : 0,
      ],
    },
  ],
  nonfunctional: [
    {
      slot: "req_overview",
      label: "요구사항 개요",
      kind: "text",
      defaultTarget: "description",
      matchers: [
        (c) => (c === "요구사항개요" || c === "비기능개요" || c === "overview" || c === "개요") ? 95 : 0,
        (c) => (c.includes("요구사항개요") || c.includes("비기능개요")) ? 88 : 0,
      ],
    },
    {
      slot: "req_constraints",
      label: "제약 조건",
      kind: "text",
      matchers: [
        (c) => (c === "제약조건" || c === "제약사항" || c === "constraints" || c === "constraint") ? 100 : 0,
        (c) => (c.includes("제약조건") || c.includes("제약사항") || c.includes("constraint")) ? 90 : 0,
      ],
    },
    {
      slot: "req_basic",
      label: "기본 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("기본시나리오") || c.includes("기본동작") || c.includes("basicscenario") || c.includes("mainflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_variant",
      label: "변형 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("변형시나리오") || c.includes("변형동작") || c.includes("대안시나리오") || c.includes("variantscenario") || c.includes("alternativeflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_exception",
      label: "예외 시나리오",
      kind: "text",
      matchers: [
        (c) => (c.includes("예외시나리오") || c.includes("예외동작") || c.includes("exceptionscenario") || c.includes("exceptionflow")) ? 100 : 0,
      ],
    },
    {
      slot: "req_scenarios",
      label: "동작 시나리오 (전체)",
      kind: "text",
      matchers: [
        (c) => (c === "시나리오" || c === "동작정의" || c === "동작시나리오" || c === "scenarios" || c === "scenario") ? 95 : 0,
        (c) => ((c.includes("시나리오") || c.includes("scenario")) && !c.includes("기본") && !c.includes("변형") && !c.includes("예외") && !c.includes("basic") && !c.includes("variant") && !c.includes("exception")) ? 85 : 0,
      ],
    },
  ],
  voc: [
    {
      slot: "voc_requester",
      label: "요청자 / 고객사",
      kind: "text",
      matchers: [
        (c) => (c === "요청자" || c === "requester" || c === "고객사" || c === "customer" || c === "요청부서") ? 100 : 0,
        (c) => (c.includes("요청자") || c.includes("requester") || c.includes("고객사")) ? 90 : 0,
      ],
    },
    {
      slot: "voc_request",
      label: "고객 요청 내용",
      kind: "text",
      defaultTarget: "description",
      matchers: [
        (c) => (c === "고객요청내용" || c === "요청내용" || c === "requestcontent" || c === "voc내용" || c === "swvoc") ? 95 : 0,
      ],
    },
    {
      slot: "voc_notes",
      label: "특이 사항",
      kind: "text",
      matchers: [
        (c) => (c === "특이사항" || c === "비고" || c === "specialnotes" || c === "notes" || c === "note") ? 100 : 0,
        (c) => (c.includes("특이사항") || c.includes("specialnote")) ? 90 : 0,
      ],
    },
  ],
  issue: [
    {
      slot: "issue_symptom",
      label: "현상기록",
      kind: "text",
      matchers: [
        (c) => (c === "현상기록" || c === "현상" || c === "symptom") ? 100 : 0,
        (c) => (c.includes("현상기록") || c.includes("symptom")) ? 90 : 0,
      ],
    },
    {
      slot: "issue_improvement",
      label: "개선 요청사항",
      kind: "text",
      matchers: [
        (c) => (c === "개선요청사항" || c === "개선요청" || c === "improvement") ? 100 : 0,
        (c) => (c.includes("개선요청") || c.includes("improvement")) ? 90 : 0,
      ],
    },
    {
      slot: "issue_scope",
      label: "변경 범위",
      kind: "text",
      matchers: [
        (c) => (c === "변경범위" || c === "changescope") ? 100 : 0,
        (c) => (c.includes("변경범위") || c.includes("changescope")) ? 90 : 0,
      ],
    },
    {
      slot: "issue_constraints",
      label: "제약 사항",
      kind: "text",
      matchers: [
        (c) => (c === "제약사항" || c === "제약조건" || c === "constraints") ? 100 : 0,
        (c) => (c.includes("제약사항") || c.includes("제약조건") || c.includes("constraint")) ? 90 : 0,
      ],
    },
    {
      slot: "issue_before",
      label: "변경 전 (AS-IS)",
      kind: "text",
      matchers: [
        (c) => (c === "변경전" || c === "asis" || c === "before") ? 100 : 0,
        (c) => (c.includes("변경전") || c.includes("asis")) ? 90 : 0,
      ],
    },
    {
      slot: "issue_after",
      label: "변경 후 (TO-BE)",
      kind: "text",
      matchers: [
        (c) => (c === "변경후" || c === "tobe" || c === "after") ? 100 : 0,
        (c) => (c.includes("변경후") || c.includes("tobe")) ? 90 : 0,
      ],
    },
  ],
};

/**
 * Auto-detect Jira custom field IDs for each semantic slot of a deliverable type.
 * Returns { slot -> fieldId } for matched slots. User overrides take precedence.
 */
export function resolveFieldMapping(docType, jiraFields, overrides = {}) {
  const slots = DELIVERABLE_SLOTS[docType] ?? [];
  const fields = Array.isArray(jiraFields) ? jiraFields : [];
  const customCandidates = fields.filter(isWritableTextOrGenericCustomField);
  const validFieldIds = new Set(fields.map((f) => f.id));

  const resolved = {};
  const usedIds = new Set();

  // Apply explicit user overrides first
  for (const def of slots) {
    const ov = overrides?.[def.slot];
    if (ov === "__description__") {
      resolved[def.slot] = "__description__";
    } else if (typeof ov === "string" && ov && validFieldIds.has(ov)) {
      resolved[def.slot] = ov;
      usedIds.add(ov);
    }
  }

  // Auto-match remaining slots by field name score
  for (const def of slots) {
    if (resolved[def.slot]) continue;
    let bestField = null;
    let bestScore = 0;

    for (const field of customCandidates) {
      if (usedIds.has(field.id)) continue;
      const c = compact(field.name);
      const n = norm(field.name);
      let score = 0;
      for (const fn of def.matchers) {
        score = Math.max(score, fn(c, n));
      }
      if (score > bestScore) {
        bestScore = score;
        bestField = field;
      }
    }

    if (bestField && bestScore > 0) {
      resolved[def.slot] = bestField.id;
      usedIds.add(bestField.id);
    }
  }

  return resolved;
}

function toBullets(text, fallback = "없음") {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-•*]\s*/, ""))
    .filter(Boolean);
  if (!lines.length) return `* ${fallback}`;
  return lines.map((l) => `* ${l}`).join("\n");
}

function escapeCell(s) {
  return String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " \\\\ ")
    .trim() || "-";
}

function formatScenarioBlock(row) {
  return [
    `*선행조건*: ${row.precondition?.trim() || "-"}`,
    `*시나리오*: ${row.scenario?.trim() || "-"}`,
    `*후행조건*: ${row.postcondition?.trim() || "-"}`,
  ].join("\n");
}

function formatScenarioTable(rows) {
  const header = "||구분||선행조건||시나리오||후행조건||";
  const body = rows.map(
    (s) => `|${escapeCell(s.label)}|${escapeCell(s.precondition)}|${escapeCell(s.scenario)}|${escapeCell(s.postcondition)}|`
  );
  return [header, ...body].join("\n");
}

/**
 * Build the complete Jira API payload split cleanly across `description`, `extraFields`,
 * and `postAttachmentFields` (for rendered diagram PNG embeds).
 *
 * `attachedDiagrams` is a map like { dd_class_diagram: "class-diagram.png", dd_seq_asis: "sequence-as-is.png", dd_seq_tobe: "sequence-to-be.png" }.
 */
export function buildMappedJiraPayload({
  model,
  mapping,
  metadata = {},
  attachedDiagrams = {},
}) {
  const map = mapping || {};
  const extraFields = {};
  const postAttachmentFields = {};
  const descBlocks = [];

  const targetOf = (slot) => {
    const id = map[slot];
    return id && id !== "__description__" ? id : null;
  };

  if (model.type === "detail-design") {
    const descTarget = targetOf("dd_description");
    const descText = (model.designDescription ?? model.description ?? "").trim() || "설계 설명 없음";
    if (descTarget) {
      extraFields[descTarget] = descText;
    } else {
      descBlocks.push("*<상세 설계 (Detail Design)>*", "", descText);
    }

    // Class Diagram -> rendered PNG embed (NEVER raw Mermaid syntax!)
    const classFile = attachedDiagrams.dd_class_diagram;
    const classTarget = targetOf("dd_class_diagram");
    if (classFile) {
      const embed = `!${classFile}|width=880!`;
      if (classTarget) {
        postAttachmentFields[classTarget] = embed;
      } else {
        descBlocks.push("", "----", "*Class Diagram*", embed);
      }
    }

    // Sequence Diagrams (AS-IS & TO-BE) -> separate fields, combined Sequence field, or description
    const asIsFile = attachedDiagrams.dd_seq_asis;
    const toBeFile = attachedDiagrams.dd_seq_tobe;
    const asIsTarget = targetOf("dd_seq_asis");
    const toBeTarget = targetOf("dd_seq_tobe");
    const combinedTarget = targetOf("dd_seq_combined");

    if (asIsFile || toBeFile) {
      if (asIsTarget || toBeTarget) {
        if (asIsFile) {
          const embed = `!${asIsFile}|width=880!`;
          if (asIsTarget) postAttachmentFields[asIsTarget] = embed;
          else descBlocks.push("", "----", "*Sequence Diagram (변경 전 · AS-IS)*", embed);
        }
        if (toBeFile) {
          const embed = `!${toBeFile}|width=880!`;
          if (toBeTarget) postAttachmentFields[toBeTarget] = embed;
          else descBlocks.push("", "----", "*Sequence Diagram (변경 후 · TO-BE)*", embed);
        }
      } else if (combinedTarget) {
        const parts = [];
        if (asIsFile) parts.push("*변경 전 (AS-IS)*", `!${asIsFile}|width=880!`);
        if (toBeFile) parts.push("*변경 후 (TO-BE)*", `!${toBeFile}|width=880!`);
        postAttachmentFields[combinedTarget] = parts.join("\n\n");
      } else {
        if (asIsFile) descBlocks.push("", "----", "*Sequence Diagram (변경 전 · AS-IS)*", `!${asIsFile}|width=880!`);
        if (toBeFile) descBlocks.push("", "----", "*Sequence Diagram (변경 후 · TO-BE)*", `!${toBeFile}|width=880!`);
      }
    }
  } else if (model.type === "functional" || model.type === "nonfunctional") {
    const titleTag =
      model.type === "functional" ? "*<기능 요구사항 (FR)>*" : "*<비기능 요구사항 (NFR)>*";

    const overviewTarget = targetOf("req_overview");
    if (overviewTarget) {
      extraFields[overviewTarget] = model.overview?.trim() || "미기재";
    } else {
      descBlocks.push(titleTag, "", "*1. 요구사항 개요*", toBullets(model.overview, "개요 미기재"));
    }

    const constraintsText = (model.constraintsNote ?? model.constraints ?? "").trim();
    const constraintsTarget = targetOf("req_constraints");
    if (constraintsTarget) {
      extraFields[constraintsTarget] = constraintsText || "특이 제약 조건 없음";
    } else {
      if (!descBlocks.length) descBlocks.push(titleTag);
      descBlocks.push("", "*2. 제약 조건*", toBullets(constraintsText, "특이 제약 조건 없음"));
    }

    const scenarios = Array.isArray(model.scenarios) ? model.scenarios : [];
    const basic = scenarios.find((s) => s.type === "BASIC");
    const variant = scenarios.find((s) => s.type === "VARIANT");
    const exception = scenarios.find((s) => s.type === "EXCEPTION");

    const basicTarget = targetOf("req_basic");
    const variantTarget = targetOf("req_variant");
    const exceptionTarget = targetOf("req_exception");
    const combinedScenariosTarget = targetOf("req_scenarios");

    if (basicTarget || variantTarget || exceptionTarget) {
      const unmappedScenarios = [];
      if (basic) {
        if (basicTarget) extraFields[basicTarget] = formatScenarioBlock(basic);
        else unmappedScenarios.push(basic);
      }
      if (variant) {
        if (variantTarget) extraFields[variantTarget] = formatScenarioBlock(variant);
        else unmappedScenarios.push(variant);
      }
      if (exception) {
        if (exceptionTarget) extraFields[exceptionTarget] = formatScenarioBlock(exception);
        else unmappedScenarios.push(exception);
      }
      if (unmappedScenarios.length) {
        descBlocks.push("", "----", "*동작 정의 시나리오*", formatScenarioTable(unmappedScenarios));
      }
    } else if (combinedScenariosTarget) {
      extraFields[combinedScenariosTarget] = formatScenarioTable(scenarios);
    } else if (scenarios.length) {
      descBlocks.push("", "----", "*3. 동작 정의 시나리오*", formatScenarioTable(scenarios));
    }
  } else if (model.type === "voc") {
    const requesterTarget = targetOf("voc_requester");
    const requestTarget = targetOf("voc_request");
    const notesTarget = targetOf("voc_notes");

    if (requesterTarget) extraFields[requesterTarget] = model.requester?.trim() || "미기재";
    if (requestTarget) extraFields[requestTarget] = model.requestContent?.trim() || "미기재";
    if (notesTarget) extraFields[notesTarget] = model.specialNotes?.trim() || "특이 사항 없음";

    if (!requesterTarget || !requestTarget || !notesTarget) {
      descBlocks.push("*<SWVOC · 고객 요청 명세>*");
      if (!requesterTarget) descBlocks.push("", "*1. 요청자*", toBullets(model.requester, "요청자 미기재"));
      if (!requestTarget) descBlocks.push("", "*2. 고객 요청 내용*", toBullets(model.requestContent, "요청 내용 미기재"));
      if (!notesTarget) descBlocks.push("", "*3. 특이 사항*", toBullets(model.specialNotes, "특이 사항 없음"));
    }
  } else {
    // Dev Issue ("issue")
    const symptomTarget = targetOf("issue_symptom");
    const impTarget = targetOf("issue_improvement");
    const scopeTarget = targetOf("issue_scope");
    const consTarget = targetOf("issue_constraints");
    const beforeTarget = targetOf("issue_before");
    const afterTarget = targetOf("issue_after");

    if (symptomTarget) extraFields[symptomTarget] = model.symptom?.trim() || "없음";
    if (impTarget) extraFields[impTarget] = model.improvementReq?.trim() || "없음";
    if (scopeTarget) extraFields[scopeTarget] = model.changeScope?.trim() || "없음";
    if (consTarget) extraFields[consTarget] = model.constraintsNote?.trim() || "없음";
    if (beforeTarget) extraFields[beforeTarget] = model.beforeState?.trim() || "없음";
    if (afterTarget) extraFields[afterTarget] = model.afterState?.trim() || "없음";

    if (!symptomTarget || !impTarget) {
      descBlocks.push("*<요구사항 접수>*");
      if (!symptomTarget) descBlocks.push("*1. 현상기록*", toBullets(model.symptom, "현상기록 미기재"));
      if (!impTarget) descBlocks.push("", "*2. 개선 요청사항*", toBullets(model.improvementReq, "개선 요청사항 미기재"));
    }
    if (!scopeTarget || !consTarget) {
      if (descBlocks.length) descBlocks.push("", "----", "");
      descBlocks.push("*<요구사항 개발>*");
      if (!scopeTarget) descBlocks.push("*1. 변경 범위 입력*", toBullets(model.changeScope, "변경 범위 미기재"));
      if (!consTarget) descBlocks.push("", "*2. 제약 사항 정의*", toBullets(model.constraintsNote, "제약 사항 미기재"));
    }
    if (!beforeTarget || !afterTarget) {
      if (descBlocks.length) descBlocks.push("", "----", "");
      descBlocks.push("*<변경점 설계>*");
      if (!beforeTarget) descBlocks.push("*1. 변경 전*", toBullets(model.beforeState, "없음"));
      if (!afterTarget) descBlocks.push("", "*2. 변경 후*", toBullets(model.afterState, "변경 후 동작 미기재"));
    }
    if (model.includeTable && Array.isArray(model.changeTable) && model.changeTable.length > 0) {
      const header = "||항목||변경 전||변경 후||";
      const rows = model.changeTable.map(
        (r) => `|${escapeCell(r.item)}|${escapeCell(r.before)}|${escapeCell(r.after)}|`
      );
      descBlocks.push("", "*[변경점 비교표]*", header, ...rows);
    }
  }

  // Standard Jira metadata fields (priority, labels)
  if (metadata.priorityId) {
    extraFields.priority = { id: String(metadata.priorityId) };
  }
  if (typeof metadata.labelsText === "string" && metadata.labelsText.trim()) {
    const labels = metadata.labelsText
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (labels.length) {
      extraFields.labels = labels;
    }
  }

  // Optional custom required fields filled manually by user
  if (metadata.requiredValues && typeof metadata.requiredValues === "object") {
    for (const [fid, val] of Object.entries(metadata.requiredValues)) {
      if (val !== undefined && val !== null && val !== "" && !(fid in extraFields)) {
        extraFields[fid] = val;
      }
    }
  }

  return {
    description: descBlocks.join("\n").trim(),
    extraFields,
    postAttachmentFields,
  };
}
