import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveFieldMapping,
  buildMappedJiraPayload,
} from "../../app/lib/jiraFieldMapping.mjs";

const DD_JIRA_FIELDS = [
  { id: "summary", name: "요약", required: true, custom: false, schemaType: "string" },
  { id: "description", name: "설명", required: false, custom: false, schemaType: "string" },
  { id: "priority", name: "우선순위", required: false, custom: false, schemaType: "priority" },
  { id: "labels", name: "레이블", required: false, custom: false, schemaType: "array" },
  { id: "customfield_10401", name: "Class Diagram", required: false, custom: true, schemaType: "string" },
  { id: "customfield_10402", name: "Sequence Diagram", required: false, custom: true, schemaType: "string" },
];

test("Detail Design routes Class Diagram & Sequence Diagram to dedicated custom fields as PNG embeds, NOT raw Mermaid text in description", () => {
  const mapping = resolveFieldMapping("detail-design", DD_JIRA_FIELDS);
  assert.equal(mapping.dd_class_diagram, "customfield_10401");
  assert.equal(mapping.dd_seq_combined, "customfield_10402");

  const payload = buildMappedJiraPayload({
    model: {
      type: "detail-design",
      summary: "[상세설계] AMR 매칭",
      description: "AMR 매칭 모듈의 클래스 및 시퀀스 설계입니다.",
      classDiagram: "classDiagram\n  class AmrMatcher {\n    +match()\n  }",
      seqAsIs: "sequenceDiagram\n  A->>B: old",
      seqToBe: "sequenceDiagram\n  A->>B: new",
    },
    mapping,
    metadata: { priorityId: "3", labelsText: "reqops, amr" },
    attachedDiagrams: {
      dd_class_diagram: "class-diagram.png",
      dd_seq_asis: "sequence-as-is.png",
      dd_seq_tobe: "sequence-to-be.png",
    },
  });

  // Description contains ONLY the design text — zero raw Mermaid code!
  assert.ok(payload.description.includes("AMR 매칭 모듈의 클래스 및 시퀀스 설계입니다."));
  assert.equal(payload.description.includes("classDiagram"), false);
  assert.equal(payload.description.includes("sequenceDiagram"), false);

  // Diagrams go to their dedicated Jira custom fields as rendered PNG embeds
  assert.equal(payload.postAttachmentFields.customfield_10401, "!class-diagram.png|width=880!");
  assert.ok(String(payload.postAttachmentFields.customfield_10402).includes("!sequence-as-is.png|width=880!"));
  assert.ok(String(payload.postAttachmentFields.customfield_10402).includes("!sequence-to-be.png|width=880!"));

  // Priority & labels included
  assert.deepEqual(payload.extraFields.priority, { id: "3" });
  assert.deepEqual(payload.extraFields.labels, ["reqops", "amr"]);
});

test("FR/NFR routes constraints and scenarios to dedicated custom fields when defined in Jira", () => {
  const frFields = [
    { id: "description", name: "설명", required: false, custom: false, schemaType: "string" },
    { id: "customfield_20001", name: "제약 조건", required: false, custom: true, schemaType: "string" },
    { id: "customfield_20002", name: "기본 시나리오", required: false, custom: true, schemaType: "string" },
    { id: "customfield_20003", name: "예외 시나리오", required: false, custom: true, schemaType: "string" },
  ];
  const mapping = resolveFieldMapping("functional", frFields);
  assert.equal(mapping.req_constraints, "customfield_20001");
  assert.equal(mapping.req_basic, "customfield_20002");
  assert.equal(mapping.req_exception, "customfield_20003");

  const payload = buildMappedJiraPayload({
    model: {
      type: "functional",
      summary: "[FR] AMR 선택",
      overview: "가용 AMR 중 최단 거리 장비를 선택한다.",
      constraints: "SOC 30% 이상",
      scenarios: [
        { type: "BASIC", label: "기본 시나리오", precondition: "IDLE", scenario: "매칭", postcondition: "할당" },
        { type: "VARIANT", label: "변형 시나리오", precondition: "동거리", scenario: "SOC 우선", postcondition: "할당" },
        { type: "EXCEPTION", label: "예외 시나리오", precondition: "가용 없음", scenario: "대기", postcondition: "큐 유지" },
      ],
    },
    mapping,
  });

  assert.equal(payload.extraFields.customfield_20001, "SOC 30% 이상");
  assert.ok(String(payload.extraFields.customfield_20002).includes("매칭"));
  assert.ok(String(payload.extraFields.customfield_20003).includes("큐 유지"));
  // Unmapped VARIANT scenario stays safely in description so nothing is lost
  assert.ok(payload.description.includes("변형 시나리오"));
  // Mapped constraints are NOT duplicated in description
  assert.equal(payload.description.includes("제약 조건"), false);
});

test("SWVOC routes requester and special notes to dedicated custom fields when present", () => {
  const vocFields = [
    { id: "customfield_30001", name: "요청자", required: false, custom: true, schemaType: "string" },
    { id: "customfield_30002", name: "특이사항", required: false, custom: true, schemaType: "string" },
  ];
  const mapping = resolveFieldMapping("voc", vocFields);
  assert.equal(mapping.voc_requester, "customfield_30001");
  assert.equal(mapping.voc_notes, "customfield_30002");

  const payload = buildMappedJiraPayload({
    model: {
      type: "voc",
      summary: "[SWVOC] 고객 요청",
      requester: "반도체 생산기술팀",
      requestContent: "알람 복구 후 자동 재할당 요청",
      specialNotes: "야간 라인 적용 필수",
    },
    mapping,
  });

  assert.equal(payload.extraFields.customfield_30001, "반도체 생산기술팀");
  assert.equal(payload.extraFields.customfield_30002, "야간 라인 적용 필수");
  assert.ok(payload.description.includes("알람 복구 후 자동 재할당 요청"));
  assert.equal(payload.description.includes("요청자"), false);
});

test("Dev Issue keeps full 6-section SEMES template in description when Jira has no separate custom fields", () => {
  const mapping = resolveFieldMapping("issue", []);
  const payload = buildMappedJiraPayload({
    model: {
      type: "issue",
      summary: "AMR 할당 개선",
      symptom: "지연 발생",
      improvementReq: "우선순위 적용",
      changeScope: "스케줄러",
      constraintsNote: "SOC 20% 이상",
      beforeState: "FIFO",
      afterState: "우선순위 정렬",
      includeTable: true,
      changeTable: [{ item: "할당 순서", before: "FIFO", after: "우선순위" }],
    },
    mapping,
  });

  assert.deepEqual(payload.extraFields, {});
  assert.ok(payload.description.includes("<요구사항 접수>"));
  assert.ok(payload.description.includes("<요구사항 개발>"));
  assert.ok(payload.description.includes("<변경점 설계>"));
  assert.ok(payload.description.includes("||항목||변경 전||변경 후||"));
});
