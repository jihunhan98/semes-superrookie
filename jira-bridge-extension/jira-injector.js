(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function log(text) {
    chrome.runtime.sendMessage({ type: "JIRA_LOG", text }).catch(() => {});
  }

  function reportError(message) {
    chrome.runtime.sendMessage({ type: "JIRA_ERROR", message }).catch(() => {});
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * Convert Jira Wiki markup (h2., bullets, ||tables||, {code}) into clean rich HTML
   * so visual/WYSIWYG editors render proper headings, tables, lists, and code blocks
   * instead of literal "h2." strings.
   */
  function wikiToHtml(raw) {
    const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inList = false;
    let inCode = false;
    let codeBuf = [];
    let tableRows = [];

    function flushList() {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
    }

    function flushTable() {
      if (!tableRows.length) return;
      const htmlRows = tableRows.map((row) => {
        if (row.header) {
          return (
            "<tr>" +
            row.cells
              .map(
                (c) =>
                  `<th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 8px;text-align:left;">${escapeHtml(c)}</th>`
              )
              .join("") +
            "</tr>"
          );
        }
        return (
          "<tr>" +
          row.cells
            .map((c) => `<td style="border:1px solid #cbd5e1;padding:6px 8px;">${escapeHtml(c)}</td>`)
            .join("") +
          "</tr>"
        );
      });
      out.push(
        `<table style="border-collapse:collapse;width:100%;margin:8px 0;"><tbody>${htmlRows.join("")}</tbody></table>`
      );
      tableRows = [];
    }

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();

      if (/^\{code(?::[^}]*)?\}$/i.test(line.trim())) {
        flushList();
        flushTable();
        if (!inCode) {
          inCode = true;
          codeBuf = [];
        } else {
          out.push(
            `<pre style="background:#f4f5f7;border:1px solid #dfe1e6;border-radius:4px;padding:8px 10px;"><code>${escapeHtml(
              codeBuf.join("\n")
            )}</code></pre>`
          );
          inCode = false;
          codeBuf = [];
        }
        continue;
      }

      if (inCode) {
        codeBuf.push(rawLine);
        continue;
      }

      // Table header: ||col1||col2||
      if (/^\|\|.+\|\|$/.test(line.trim())) {
        flushList();
        const cells = line
          .trim()
          .slice(2, -2)
          .split("||")
          .map((s) => s.trim());
        tableRows.push({ header: true, cells });
        continue;
      }

      // Table body: |val1|val2|
      if (/^\|.+\|$/.test(line.trim())) {
        flushList();
        const cells = line
          .trim()
          .slice(1, -1)
          .split("|")
          .map((s) => s.trim());
        tableRows.push({ header: false, cells });
        continue;
      }

      flushTable();

      // Heading: h1. ~ h4.
      const hMatch = line.match(/^h([1-4])\.\s+(.+)$/);
      if (hMatch) {
        flushList();
        const level = hMatch[1];
        out.push(`<h${level}>${escapeHtml(hMatch[2])}</h${level}>`);
        continue;
      }

      // Bullet list: - item or * item
      const liMatch = line.match(/^[-*]\s+(.+)$/);
      if (liMatch) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${escapeHtml(liMatch[1])}</li>`);
        continue;
      }

      flushList();

      if (!line.trim()) {
        out.push("<p><br></p>");
      } else {
        out.push(`<p>${escapeHtml(line)}</p>`);
      }
    }

    flushList();
    flushTable();
    if (inCode && codeBuf.length) {
      out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
    }
    return out.join("");
  }

  /**
   * In dedicated popup mode, hide Jira's background chrome (header/sidebar/dashboard)
   * and stretch the real #create-issue-dialog to fill the entire popup cleanly,
   * making it feel like an in-app modal popped out of ReqOps!
   */
  function applyPopupModalOnlyStyle() {
    const styleId = "reqops-jira-popup-modal-style";
    if (document.getElementById(styleId)) return;
    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      html, body {
        overflow: hidden !important;
        background: #ffffff !important;
      }
      #header, #announcement-banner, #footer, #page > *:not(#create-issue-dialog) {
        opacity: 0.04 !important;
        pointer-events: none !important;
      }
      .aui-blanket {
        background: #ffffff !important;
        opacity: 1 !important;
      }
      #create-issue-dialog,
      .jira-dialog-open.jira-dialog-core {
        position: fixed !important;
        inset: 0 !important;
        top: 0 !important;
        left: 0 !important;
        margin: 0 !important;
        width: 100vw !important;
        max-width: 100vw !important;
        height: 100vh !important;
        max-height: 100vh !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        border: none !important;
      }
      #create-issue-dialog .jira-dialog-content,
      #create-issue-dialog .form-body {
        max-height: calc(100vh - 118px) !important;
      }
    `;
    document.head.appendChild(style);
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
      "top:10px",
      "right:14px",
      "z-index:2147483647",
      `background:${c.bg}`,
      `border:1px solid ${c.border}`,
      "color:#ffffff",
      "padding:10px 14px",
      "border-radius:10px",
      "font-family:-apple-system,BlinkMacSystemFont,'Malgun Gothic',sans-serif",
      "font-size:12.5px",
      "font-weight:600",
      "line-height:1.45",
      "box-shadow:0 8px 24px rgba(15,23,42,0.25)",
      "display:flex",
      "align-items:center",
      "gap:10px",
      "max-width:420px"
    ].join(";");

    const span = document.createElement("span");
    span.textContent = text;
    bar.appendChild(span);

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×";
    closeBtn.style.cssText =
      "background:rgba(255,255,255,0.2);border:none;color:#fff;width:22px;height:22px;border-radius:6px;cursor:pointer;font-size:15px;line-height:1;flex-shrink:0;";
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

  function findEditorTab(root, mode) {
    // mode: 'source' (텍스트/Text) or 'wysiwyg' (비주얼/Visual)
    const byAttr =
      root.querySelector(`#description-wiki-edit li[data-mode="${mode}"] a`) ||
      root.querySelector(`#description-wiki-edit button[data-mode="${mode}"]`) ||
      root.querySelector(`.wiki-edit-operation-tabs li[data-mode="${mode}"] a`) ||
      root.querySelector(`.wiki-edit-operation-tabs button[data-mode="${mode}"]`);
    if (byAttr) return byAttr;

    const keywords = mode === "source" ? ["텍스트", "text"] : ["비주얼", "visual"];
    return Array.from(root.querySelectorAll(".wiki-edit a, .wiki-edit button, .aui-nav a, .aui-tabs a")).find(
      (el) => {
        const t = (el.textContent || "").trim().toLowerCase();
        return keywords.includes(t);
      }
    );
  }

  function findRichBody(root) {
    const iframe =
      root.querySelector("#description-wiki-edit iframe") ||
      root.querySelector(".tox-edit-area iframe") ||
      root.querySelector('iframe[id*="mce"]');
    if (iframe && iframe.contentDocument && iframe.contentDocument.body) {
      return { kind: "iframe", el: iframe.contentDocument.body, doc: iframe.contentDocument };
    }
    const editable =
      root.querySelector('[data-testid*="description"] [contenteditable="true"]') ||
      root.querySelector('.ak-editor-content-area [contenteditable="true"]') ||
      root.querySelector('[contenteditable="true"]');
    if (editable && isVisible(editable)) {
      return { kind: "editable", el: editable, doc: document };
    }
    return null;
  }

  function injectRichHtml(richTarget, html, plainFallback) {
    const { el } = richTarget;
    el.focus();

    // Try rich HTML paste first (best for ProseMirror / Jira Cloud / CKEditor)
    try {
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", plainFallback);
      const pasteEvent = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      });
      el.innerHTML = "";
      const handled = !el.dispatchEvent(pasteEvent);
      if (handled && el.textContent && el.textContent.trim().length > 0) {
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      }
    } catch (_) {}

    // Direct HTML insertion (works cleanly in TinyMCE iframe and standard contenteditable)
    el.innerHTML = html;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    return true;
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

    if (selectEl.value === matched.value) return false;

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

  async function fillDescriptionFormatted(wikiText, preferVisual = true) {
    if (!wikiText) return { ok: false, mode: "none" };
    const root = findDialogRoot();
    const html = wikiToHtml(wikiText);

    const textTab = findEditorTab(root, "source");
    const visualTab = findEditorTab(root, "wysiwyg");

    // Path A: Jira Data Center with Text + Visual tabs
    if (textTab && visualTab) {
      textTab.click();
      await sleep(220);

      const textarea =
        root.querySelector("textarea#description") ||
        root.querySelector('textarea[name="description"]');

      if (textarea) {
        textarea.focus();
        setNativeValue(textarea, wikiText);
      }

      if (preferVisual) {
        visualTab.click();
        await sleep(500);

        // Verify Jira actually rendered the Wiki markup instead of showing literal "h2."
        const rich = findRichBody(root);
        if (rich) {
          const renderedText = (rich.el.textContent || "").trim();
          if (renderedText.includes("h2.") || renderedText.includes("||")) {
            injectRichHtml(rich, html, wikiText);
            return { ok: true, mode: "visual-html-injected" };
          }
          return { ok: true, mode: "visual-wiki-rendered" };
        }
      }
      return { ok: Boolean(textarea), mode: "wiki-text" };
    }

    // Path B: Pure Rich Text / TinyMCE / ProseMirror editor (no Text/Visual tabs)
    const rich = findRichBody(root);
    if (rich) {
      injectRichHtml(rich, html, wikiText);
      return { ok: true, mode: "rich-html" };
    }

    // Path C: Plain textarea fallback (strip ugly h2./{code} syntax if no wiki parser tabs exist)
    const textarea =
      root.querySelector("textarea#description") ||
      root.querySelector('textarea[name="description"]');
    if (textarea) {
      const cleanPlain = wikiText
        .replace(/^h[1-4]\.\s+/gm, "■ ")
        .replace(/\{code(?::[^}]*)?\}/gi, "────────────");
      textarea.focus();
      setNativeValue(textarea, cleanPlain);
      return { ok: true, mode: "plain-clean" };
    }

    return { ok: false, mode: "not-found" };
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

  function detectCustomFields(root) {
    const fields = [];
    root.querySelectorAll("label[for]").forEach((lbl) => {
      const id = lbl.getAttribute("for") || "";
      if (id.startsWith("customfield_")) {
        const name = (lbl.textContent || "").replace(/\s+/g, " ").trim();
        if (name) fields.push(`${name}(${id})`);
      }
    });
    return fields.slice(0, 8);
  }

  function watchCreatedIssueKey(baseUrl, autoClosePopup) {
    if (window.__reqopsJiraWatchActive) return;
    window.__reqopsJiraWatchActive = true;

    const keyRegex = /\b([A-Z][A-Z0-9_]{1,15}-\d+)\b/;
    const startedAt = Date.now();

    function scanNode(node) {
      if (!(node instanceof Element)) return null;
      const link = node.matches?.("a.issue-created-key, .aui-flag a[href*='/browse/']")
        ? node
        : node.querySelector?.(
            "a.issue-created-key, .aui-flag a[href*='/browse/'], [data-testid*='flag'] a[href*='/browse/']"
          );
      if (!link) return null;
      const href = link.getAttribute("href") || "";
      const match = href.match(/\/browse\/([A-Z][A-Z0-9_]+-\d+)/) || (link.textContent || "").match(keyRegex);
      if (!match) return null;
      const issueKey = match[1];
      const fullUrl = href.startsWith("http") ? href : `${location.origin}${href.startsWith("/") ? "" : "/"}${href}`;
      return { issueKey, issueUrl: fullUrl || `${baseUrl}/browse/${issueKey}`, autoClosePopup };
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
            showJiraBanner(
              `✓ ${found.issueKey} 생성 완료! 잠시 후 창이 닫히고 ReqOps로 돌아갑니다.`,
              "ok"
            );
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
      reportError("Jira 로그인 화면이 감지되었습니다. 로그인 완료 후 다시 눌러주세요.");
      return;
    }

    // 2. Open the REAL Jira Create Issue modal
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
        createBtn.click();
      } else {
        document.body.dispatchEvent(
          new KeyboardEvent("keypress", { key: "c", code: "KeyC", keyCode: 99, charCode: 99, bubbles: true })
        );
      }

      summaryEl = await waitFor(() => {
        const el = findSummaryInput();
        return el && isVisible(el) ? el : null;
      }, 10000);
    }

    if (!summaryEl) {
      showJiraBanner("Jira [만들기] 창을 자동으로 열지 못했습니다. 상단 [만들기] 버튼을 직접 누른 뒤 다시 시도해 주세요.", "warn");
      reportError("Jira [만들기] 모달(#summary)을 찾지 못했습니다.");
      return;
    }

    // 3. In dedicated popup mode, stretch ONLY the Create Issue modal to fill the popup window!
    if (payload.popupMode !== false) {
      applyPopupModalOnlyStyle();
      log("전용 팝업 모드 적용 — 배경 Jira 페이지를 숨기고 만들기 창만 표시했습니다.");
    }

    // 4. Optional Project & Issue Type selection
    await trySelectAuiOption("#project", "#project-field", payload.projectKey);
    await trySelectAuiOption("#issuetype", "#issuetype-field", payload.issueType);

    summaryEl = await waitFor(() => {
      const el = findSummaryInput();
      return el && isVisible(el) ? el : null;
    }, 6000);

    // 5. Fill Summary
    if (summaryEl && payload.summary) {
      summaryEl.focus();
      setNativeValue(summaryEl, payload.summary);
      log("이슈 제목(Summary) 입력 완료");
    }

    // 6. Fill Formatted Description (Visual rendered / HTML / clean plain)
    const descRes = await fillDescriptionFormatted(payload.description || "", payload.visualFormat !== false);
    log(
      descRes.ok
        ? `이슈 본문(Description) 서식 입력 완료 (방식: ${descRes.mode})`
        : "본문 입력칸을 찾지 못해 제목만 채웠습니다."
    );

    // 7. Fill Labels (optional)
    if (payload.labels && payload.labels.trim()) {
      try {
        await fillLabels(payload.labels);
        log("라벨 입력 완료");
      } catch (_) {}
    }

    // 8. Report any corporate custom fields detected so we can map them later
    const customFields = detectCustomFields(findDialogRoot());
    if (customFields.length) {
      log(`감지된 사내 커스텀 필드: ${customFields.join(", ")}`);
    }

    // 9. Watch for user clicking Jira's real [Create] button
    watchCreatedIssueKey(payload.jiraBaseUrl || location.origin, payload.popupMode !== false);

    showJiraBanner(
      "ReqOps가 서식에 맞게 입력칸을 채웠습니다! 확인 후 아래 [만들기]를 누르면 자동 닫힘 후 ReqOps로 돌아갑니다.",
      "info"
    );

    chrome.runtime
      .sendMessage({
        type: "JIRA_DONE",
        data: {
          summaryFilled: Boolean(summaryEl),
          descriptionFilled: descRes.ok,
          descriptionMode: descRes.mode,
          customFields
        }
      })
      .catch(() => {});
  } catch (err) {
    reportError(err?.message || String(err));
  }
})();
