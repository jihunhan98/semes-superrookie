import test from "node:test";
import assert from "node:assert/strict";
import { analysisNotice } from "../../app/lib/review/analysis.mjs";

test("analysisNotice translates upstream ProviderError codes into actionable Korean messages", () => {
  const msg400 = analysisNotice({
    aiEngine: "rule",
    reviewContext: { status: "PARTIAL", comparedCount: 1, totalCount: 3, reviewWarnings: ["HTTP_400"] },
  });
  assert.match(msg400, /컨텍스트 길이 초과/);
  assert.match(msg400, /1\/3건 완료/);

  const msg429 = analysisNotice({
    aiEngine: "rule",
    reviewContext: { status: "FAILED", comparedCount: 0, totalCount: 2, reviewWarnings: ["HTTP_429"] },
  });
  assert.match(msg429, /요청량이 일시적으로 많습니다/);

  const msg503 = analysisNotice({
    aiEngine: "rule",
    reviewContext: { status: "PARTIAL", comparedCount: 0, totalCount: 1, reviewWarnings: ["HTTP_503"] },
  });
  assert.match(msg503, /과부하 또는 점검 중/);
});
