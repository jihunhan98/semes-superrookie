(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function log(text) {
    chrome.runtime.sendMessage({ type: "JIRA_LOG", text }).catch(() => {});
  }

  function reportError(message) {
    chrome.runtime.sendMessage({ type: "JIRA_ERROR", message }).catch(() => {});
  }

  function showJiraBanner(text, tone = "info") {
    const id = "reqops-jira-bridge-banner";
    const old = document.getElementById(id);
    if (old) old.remove();

    const colors = {
      info: { bg: "#0052cc", border: "#0747a6" },
      ok: { bg: "#059669", border: "#047857" },
      warn: { bg: "#d97706", border: "#b45309" }
    };
    const c = colors[tone] || colors.info;

    const bar = document.createElement("div");
    bar.id = id;
    bar.style.cssText = [
      "position:fixed",
      "top:14px",
      "right:18px",
      "z-index:2147483647",
      `background:${c.bg}`,
      `border:1px solid ${c.border}`,
      "color:#ffffff",
      "padding:12px 16px",
      "border-radius:10px",
      "font-family:-apple-system,BlinkMacSystemFont,'Malgun Gothic',sans-serif",
      "font-size:13px",
      "font-weight:600",
      "line-height:1.45",
      "box-shadow:0 10px 28px rgba(15,23,42,0.28)",
      "display:flex",
      "align-items:center",
      "gap:12px",
      "max-width:440px"
    ].join(";");

    const span = document.createElement("span");
    span.textContent = text;
    bar.appendChild(span);

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×";
    closeBtn.style.cssText =
      "background:rgba(255,255,255,0.2);border:none;color:#fff;width:24px;height:24px;border-radius:6px;cursor:pointer;font-size:16px;line-height:1;flex-shrink:0;";
    closeBtn.onclick = () => bar.remove();
    bar.appendChild(closeBtn);

    document.body.appendChild(bar);
  }

  async function waitFor(fn, timeoutMs = 10000, intervalMs = 150) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = fn();
      if (val) return val;
      await sleep(intervalMs);
    }
    return null;
  }

  function setNativeValue(el, value) {
    if (!el) return;
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  }

  function findDialogRoot() {
    return (
      document.querySelector("#create-issue-dialog") ||
      document.querySelector('[data-testid="issue-create.ui.modal.modal-body"]') ||
      document.querySelector(".jira-dialog-open") ||
      document.querySelector('[role="dialog"]') ||
      document
    );
  }

  function findSummaryInput() {
    const root = findDialogRoot();
    return (
      root.querySelector("#summary") ||
      root.querySelector('input[name="summary"]') ||
      root.querySelector('[data-testid="issue-create-commons.ui.summary-field"] input')
    );
  }

  async function trySelectAuiOption(selectSelector, fieldSelector, targetText) {
    if (!targetText || !targetText.trim()) return false;
    const query = targetText.trim().toLowerCase();
    const root = findDialogRoot();
    const selectEl = root.querySelector(selectSelector);
    if (!selectEl) return false;

    const options = Array.from(selectEl.options || []);
    const matched =
      options.find((o) => o.value.toLowerCase() === query) ||
      options.find((o) => o.text.toLowerCase().includes(`(${query})`)) ||
      options.find((o) => o.text.toLowerCase() === query) ||
      options.find((o) => o.text.toLowerCase().includes(query));

    if (!matched) {
      log(`'${targetText}' 항목을 드롭다운에서 찾지 못해 기본값을 유지합니다.`);
      return false;
    }

    if (selectEl.value === matched.value) {
      return false;
    }

    const inputEl = root.querySelector(fieldSelector);
    if (inputEl && isVisible(inputEl)) {
      inputEl.focus();
      setNativeValue(inputEl, matched.text);
      inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    }

    selectEl.value = matched.value;
    selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    log(`항목 변경: ${matched.text} (폼 갱신 대기 중...)`);
    await sleep(900);
    await waitFor(() => findSummaryInput() && !findSummaryInput().disabled, 6000);
    return true;
  }

  async function fillDescription(text) {
    if (!text) return false;
    const root = findDialogRoot();

    // Jira Data Center 9/10 has Visual (TinyMCE) vs Text (source) tabs.
    // Switching to Text mode ensures Jira Wiki markup is preserved and reliably submitted.
    const textTab =
      root.querySelector('#description-wiki-edit li[data-mode="source"] a') ||
      root.querySelector('#description-wiki-edit button[data-mode="source"]') ||
      root.querySelector('.wiki-edit-operation-tabs li[data-mode="source"] a') ||
      Array.from(root.querySelectorAll(".wiki-edit a, .wiki-edit button, .aui-nav a")).find((el) => {
        const t = (el.textContent || "").trim();
        return t === "텍스트" || t === "Text";
      });

    if (textTab) {
      textTab.click();
      await sleep(220);
    }

    const textarea =
      root.querySelector("textarea#description") ||
      root.querySelector('textarea[name="description"]');

    if (textarea && isVisible(textarea)) {
      textarea.focus();
      setNativeValue(textarea, text);
      return true;
    }

    // Fallback 1: TinyMCE iframe (Jira DC Visual mode if Text tab was hidden)
    const iframe =
      root.querySelector("#description-wiki-edit iframe") ||
      root.querySelector(".tox-edit-area iframe") ||
      root.querySelector('iframe[id*="mce"]');
    if (iframe && iframe.contentDocument && iframe.contentDocument.body) {
      const body = iframe.contentDocument.body;
      body.focus();
      body.innerHTML = text
        .split("\n")
        .map((line) => `<p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") || "<br>"}</p>`)
        .join("");
      body.dispatchEvent(new Event("input", { bubbles: true }));
      if (textarea) setNativeValue(textarea, text);
      return true;
    }

    // Fallback 2: ProseMirror / contenteditable (Jira Cloud or rich editor)
    const editable =
      root.querySelector('[data-testid*="description"] [contenteditable="true"]') ||
      root.querySelector('.ak-editor-content-area [contenteditable="true"]') ||
      root.querySelector('[contenteditable="true"]');
    if (editable && isVisible(editable)) {
      editable.focus();
      editable.innerHTML = text
        .split("\n")
        .map((line) => `<p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") || "<br>"}</p>`)
        .join("");
      editable.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }

    // Fallback 3: hidden textarea even if not visible
    if (textarea) {
      setNativeValue(textarea, text);
      return true;
    }

    return false;
  }

  async function fillLabels(rawLabels) {
    if (!rawLabels || !rawLabels.trim()) return;
    const tags = rawLabels
      .split(",")
      .map((s) => s.trim().replace(/\s+/g, "-"))
      .filter(Boolean);
    if (!tags.length) return;

    const root = findDialogRoot();
    const labelInput = root.querySelector("#labels-textarea") || root.querySelector('input[id*="labels"]');
    if (!labelInput || !isVisible(labelInput)) return;

    for (const tag of tags) {
      labelInput.focus();
      setNativeValue(labelInput, tag);
      await sleep(80);
      labelInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      labelInput.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      await sleep(80);
    }
  }

  function watchCreatedIssueKey(baseUrl) {
    if (window.__reqopsJiraWatchActive) return;
    window.__reqopsJiraWatchActive = true;

    const keyRegex = /\b([A-Z][A-Z0-9_]{1,15}-\d+)\b/;
    const startedAt = Date.now();

    function scanNode(node) {
      if (!(node instanceof Element)) return null;
      const link =
        node.matches?.("a.issue-created-key, .aui-flag a[href*='/browse/']")
          ? node
          : node.querySelector?.("a.issue-created-key, .aui-flag a[href*='/browse/'], [data-testid*='flag'] a[href*='/browse/']");
      if (!link) return null;
      const href = link.getAttribute("href") || "";
      const match = href.match(/\/browse\/([A-Z][A-Z0-9_]+-\d+)/) || (link.textContent || "").match(keyRegex);
      if (!match) return null;
      const issueKey = match[1];
      const fullUrl = href.startsWith("http") ? href : `${location.origin}${href.startsWith("/") ? "" : "/"}${href}`;
      return { issueKey, issueUrl: fullUrl || `${baseUrl}/browse/${issueKey}` };
    }

    const observer = new MutationObserver((mutations) => {
      if (Date.now() - startedAt > 5 * 60 * 1000) {
        observer.disconnect();
        window.__reqopsJiraWatchActive = false;
        return;
      }
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          const found = scanNode(node);
          if (found) {
            log(`진짜 Jira 이슈 생성 감지: ${found.issueKey}`);
            showJiraBanner(`✓ ${found.issueKey} 이슈가 생성되었습니다! ReqOps 테스트 화면에도 자동 전달되었습니다.`, "ok");
            chrome.runtime.sendMessage({ type: "JIRA_ISSUE_CREATED", data: found }).catch(() => {});
            observer.disconnect();
            window.__reqopsJiraWatchActive = false;
            return;
          }
        }
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  try {
    const stored = await chrome.storage.local.get("reqops_latest_payload");
    const payload = stored?.reqops_latest_payload;
    if (!payload) {
      reportError("전달된 더미 데이터를 찾지 못했습니다. ReqOps 화면에서 다시 눌러주세요.");
      return;
    }

    // 1. Detect login / SSO screen
    const isLoginScreen =
      Boolean(document.querySelector('input[name="os_password"], form#login-form, #login-form-password')) ||
      /\/login\.jsp/i.test(location.pathname);
    if (isLoginScreen) {
      showJiraBanner("사내 Jira에 먼저 로그인해 주세요. 로그인 완료 후 ReqOps에서 버튼을 다시 누르면 바로 채워집니다.", "warn");
      reportError("Jira 로그인 화면이 감지되었습니다. 사내 Jira 로그인 후 다시 시도해 주세요.");
      return;
    }

    // 2. Open the REAL Jira Create Issue modal if not already open
    let summaryEl = findSummaryInput();
    if (!summaryEl || !isVisible(summaryEl)) {
      const createBtn =
        document.querySelector("#create_link") ||
        document.querySelector('a[href*="CreateIssue!default.jspa"]') ||
        document.querySelector('[data-testid="create-button"]') ||
        document.querySelector("#createGlobalItem") ||
        Array.from(document.querySelectorAll("a, button")).find((el) => {
          const txt = (el.textContent || "").trim();
          return isVisible(el) && (txt === "만들기" || txt === "Create");
        });

      if (createBtn) {
        log("Jira 상단 [만들기] 버튼 클릭");
        createBtn.click();
      } else {
        log("[만들기] 버튼을 직접 못 찾아 Jira 단축키(c)로 창 열기 시도");
        document.body.dispatchEvent(new KeyboardEvent("keypress", { key: "c", code: "KeyC", keyCode: 99, charCode: 99, bubbles: true }));
      }

      summaryEl = await waitFor(() => {
        const el = findSummaryInput();
        return el && isVisible(el) ? el : null;
      }, 10000);
    }

    if (!summaryEl) {
      showJiraBanner("Jira [만들기] 모달을 자동으로 열지 못했습니다. 상단 [만들기] 버튼을 직접 누른 뒤 ReqOps에서 다시 클릭해 주세요.", "warn");
      reportError("Jira [만들기] 모달(#summary)을 찾지 못했습니다. Jira에서 만들기 창을 직접 연 상태에서 다시 눌러도 바로 채워집니다.");
      return;
    }

    log("진짜 Jira 만들기 창 감지 완료!");

    // 3. Optional Project & Issue Type selection
    await trySelectAuiOption("#project", "#project-field", payload.projectKey);
    await trySelectAuiOption("#issuetype", "#issuetype-field", payload.issueType);

    // Re-query summary in case project/issuetype change re-rendered the modal form
    summaryEl = await waitFor(() => {
      const el = findSummaryInput();
      return el && isVisible(el) ? el : null;
    }, 6000);

    // 4. Fill Summary
    if (summaryEl && payload.summary) {
      summaryEl.focus();
      setNativeValue(summaryEl, payload.summary);
      log("이슈 제목(Summary) 입력 완료");
    }

    // 5. Fill Description
    const descOk = await fillDescription(payload.description || "");
    log(descOk ? "이슈 본문(Description) 입력 완료" : "본문 입력칸을 찾지 못해 제목만 채웠습니다.");

    // 6. Fill Labels (best effort)
    try {
      await fillLabels(payload.labels || "");
      if (payload.labels) log("라벨 입력 시도 완료");
    } catch (_) {}

    // 7. Watch for user clicking Jira's real [Create] button (we NEVER auto-submit)
    watchCreatedIssueKey(payload.jiraBaseUrl || location.origin);

    showJiraBanner(
      "ReqOps가 진짜 Jira 입력칸을 채웠습니다! 내용을 확인·수정하고 아래 [만들기] 버튼을 눌러 저장해 주세요.",
      "info"
    );

    chrome.runtime.sendMessage({
      type: "JIRA_DONE",
      data: {
        summaryFilled: Boolean(summaryEl),
        descriptionFilled: descOk
      }
    }).catch(() => {});
  } catch (err) {
    reportError(err?.message || String(err));
  }
})();
