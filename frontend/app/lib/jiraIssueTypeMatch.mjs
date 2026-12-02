/**
 * Match Jira issue types to ReqOps deliverable tabs by name with safe tie-breaking.
 *
 * Supported docType values:
 * - "issue"         -> Project default (or 개발이슈 / Dev Issue / Story / Task)
 * - "voc"           -> SWVOC / SW VOC / VOC / 고객 요청
 * - "functional"    -> Function Requirement / Functional Requirement / 기능 요구사항 / FR
 * - "nonfunctional" -> Non-Functional Requirement / Non-Func* / 비기능 요구사항 / NFR
 * - "detail-design" -> Detail Design / Detailed Design / 상세 설계 / DD
 */

function normalize(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");
}

function compact(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function isNonFunctionalName(name) {
  const n = normalize(name);
  const c = compact(name);
  return (
    c.includes("nonfunc") ||
    c.includes("비기능") ||
    /\bnfr\b/.test(n) ||
    /\bnon\s*func/.test(n)
  );
}

function scoreTypeForDoc(docType, option) {
  const n = normalize(option?.name);
  const c = compact(option?.name);
  if (!n) return 0;

  if (docType === "nonfunctional") {
    if (c === "nonfunctionalrequirement" || c === "nonfunctionrequirement" || c === "nonfuncrequirement") return 100;
    if (c.includes("nonfunctional") || c.includes("nonfunction")) return 90;
    if (c.includes("nonfunc")) return 85;
    if (c.includes("비기능요구사항")) return 80;
    if (c.includes("비기능")) return 75;
    if (/\bnfr\b/.test(n)) return 70;
    return 0;
  }

  if (docType === "functional") {
    if (isNonFunctionalName(option?.name)) return 0;
    if (c === "functionrequirement" || c === "functionalrequirement") return 100;
    if (c.includes("functionrequirement") || c.includes("functionalrequirement")) return 95;
    if (c.includes("functionreq") || c.includes("functionalreq") || c.includes("funcreq")) return 88;
    if (c.includes("기능요구사항")) return 85;
    if (/\bfunctional\b/.test(n) || /\bfunction\b/.test(n)) return 75;
    if (/\bfr\b/.test(n)) return 65;
    return 0;
  }

  if (docType === "detail-design") {
    if (c === "detaildesign" || c === "detaileddesign") return 100;
    if (c.includes("detaildesign") || c.includes("detaileddesign")) return 92;
    if (c.includes("상세설계")) return 85;
    if (/\bdd\b/.test(n)) return 65;
    return 0;
  }

  if (docType === "voc") {
    if (c === "swvoc") return 100;
    if (c.includes("swvoc")) return 95;
    if (c === "voc" || /\bvoc\b/.test(n)) return 85;
    if (c.includes("고객요청")) return 75;
    return 0;
  }

  if (docType === "issue") {
    if (c === "개발이슈" || c === "devissue") return 90;
    if (c.includes("개발이슈") || c.includes("devissue")) return 85;
    if (c === "story" || c === "task" || c === "작업") return 60;
    return 0;
  }

  return 0;
}

/**
 * Pick the best default Jira issue type for a deliverable tab.
 * Returns { option, matchedByName } so callers know whether an explicit match was found.
 */
export function pickDefaultIssueType(docType, availableTypes, defaultIssueTypeId, parentIssueKey) {
  const list = Array.isArray(availableTypes) ? availableTypes : [];
  if (!list.length) return { option: null, matchedByName: false };

  // For Dev Issue, respect the project's saved default issue type first.
  if (docType === "issue") {
    const saved = list.find((t) => t.id === defaultIssueTypeId);
    if (saved) return { option: saved, matchedByName: true };
  }

  // Score all available types against the deliverable tab's expected Jira issue type names.
  const hasParent = Boolean(parentIssueKey);
  let best = null;
  let bestScore = 0;

  for (const option of list) {
    const baseScore = scoreTypeForDoc(docType, option);
    if (baseScore <= 0) continue;
    // Tie-breaker: prefer sub-task if parent Dev Issue is already in Jira; prefer standard otherwise.
    const subtaskBonus = hasParent ? (option.subtask ? 2 : 0) : option.subtask ? 0 : 2;
    const total = baseScore * 10 + subtaskBonus;
    if (total > bestScore) {
      bestScore = total;
      best = option;
    }
  }

  if (best) {
    return { option: best, matchedByName: true };
  }

  // Fallback when the project does not define a dedicated issue type for this tab (e.g., no SWVOC type).
  if (docType !== "issue" && hasParent) {
    const sub = list.find((t) => t.subtask);
    if (sub) return { option: sub, matchedByName: false };
  }

  const fallback = list.find((t) => t.id === defaultIssueTypeId) ?? list[0];
  return { option: fallback ?? null, matchedByName: false };
}
