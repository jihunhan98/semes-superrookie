import test from "node:test";
import assert from "node:assert/strict";
import { pickDefaultIssueType } from "../../app/lib/jiraIssueTypeMatch.mjs";

const SEMES_TYPES = [
  { id: "10001", name: "개발이슈", subtask: false },
  { id: "10002", name: "Sub-task", subtask: true },
  { id: "10003", name: "Function Requirement", subtask: false },
  { id: "10004", name: "Non-Functional Requirement", subtask: false },
  { id: "10005", name: "Detail Design", subtask: false },
  { id: "10006", name: "SWVOC", subtask: false },
];

test("each artifact tab selects its matching Jira issue type by default", () => {
  assert.equal(pickDefaultIssueType("issue", SEMES_TYPES, "10001", null).option?.name, "개발이슈");
  assert.equal(pickDefaultIssueType("functional", SEMES_TYPES, "10001", "VCS-10").option?.name, "Function Requirement");
  assert.equal(pickDefaultIssueType("nonfunctional", SEMES_TYPES, "10001", "VCS-10").option?.name, "Non-Functional Requirement");
  assert.equal(pickDefaultIssueType("detail-design", SEMES_TYPES, "10001", "VCS-10").option?.name, "Detail Design");
  assert.equal(pickDefaultIssueType("voc", SEMES_TYPES, "10001", "VCS-10").option?.name, "SWVOC");
});

test("nonfunctional variants (Non-Func, Non-Function Requirement) never collide with functional", () => {
  const types = [
    { id: "1", name: "Non-Func Requirement", subtask: false },
    { id: "2", name: "Function Requirement", subtask: false },
  ];
  assert.equal(pickDefaultIssueType("functional", types, "1", null).option?.id, "2");
  assert.equal(pickDefaultIssueType("nonfunctional", types, "2", null).option?.id, "1");
});

test("SWVOC falls back gracefully when project does not define SWVOC issue type", () => {
  const noVocTypes = SEMES_TYPES.filter((t) => t.name !== "SWVOC");
  const withoutParent = pickDefaultIssueType("voc", noVocTypes, "10001", null);
  assert.equal(withoutParent.matchedByName, false);
  assert.equal(withoutParent.option?.id, "10001");

  const withParent = pickDefaultIssueType("voc", noVocTypes, "10001", "VCS-10");
  assert.equal(withParent.matchedByName, false);
  assert.equal(withParent.option?.name, "Sub-task");
});

test("prefers subtask variant when parentIssueKey exists and standard variant when absent", () => {
  const mixed = [
    { id: "10", name: "Detail Design", subtask: false },
    { id: "11", name: "Detail Design", subtask: true },
  ];
  assert.equal(pickDefaultIssueType("detail-design", mixed, "10", null).option?.id, "10");
  assert.equal(pickDefaultIssueType("detail-design", mixed, "10", "VCS-10").option?.id, "11");
});
