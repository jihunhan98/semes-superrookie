(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function log(text) {
    chrome.runtime.sendMessage({ type: "JIRA_LOG", text }).catch(() => {});
  }

  function reportError(message) {
    chrome.runtime.sendMessage({ type: "JIRA_ERROR", message }).catch(() => {});
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatInlineHtml(str) {
    let html = escapeHtml(str);
    html = html.replace(
      /\{\{([^}]+)\}\}/g,
      '<code style="background:#f1f5f9;border:1px solid #e2e8f0;border-radius:3px;padding:1px 4px;font-family:Consolas,Menlo,monospace;font-size:12px;">$1</code>'
    );
    html = html.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<strong>$2</strong>");
    return html;
  }

  function stripInline(str) {
    return String(str || "")
      .replace(/\{\{([^}]+)\}\}/g, "$1")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1$2");
  }

  /**
   * Build ALL 3 representations (Rich HTML with real <table>, Jira Wiki, Clean Plain Text)
   * strictly following SEMES Jira's official 3-section, 6-item description template:
   *   <요구사항 접수>  1. 현상기록 / 2. 개선 요청사항
   *   <요구사항 개발>  1. 변경 범위 입력 / 2. 제약 사항 정의
   *   <변경점 설계>    1. 변경 전 / 2. 변경 후
   */
  function buildSemesTemplateFormats(payload) {
    const t = payload.semesTemplate;
    if (!t) {
      // Fallback if custom raw description was provided
      const raw = String(payload.description || "");
      return {
        html: raw
          .split("\n")
          .map((l) => (l.trim() ? `<p>${escapeHtml(l)}</p>` : "<p><br></p>"))
          .join(""),
        wikiText: raw,
        plainText: raw
      };
    }

    const renderBlockHtml = (text) => {
      const lines = String(text || "")
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) return "<p style='margin:2px 0 8px 14px;color:#64748b;'>-</p>";
      const items = lines.map((l) => l.replace(/^[-*•]\s+/, ""));
      return `<ul style="margin:4px 0 10px 0;padding-left:26px;line-height:1.6;">${items
        .map((item) => `<li style="margin:2px 0;">${formatInlineHtml(item)}</li>`)
        .join("")}</ul>`;
    };

    const renderBlockWiki = (text) => {
      const lines = String(text || "")
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) return "* -";
      return lines.map((l) => `* ${l.replace(/^[-*•]\s+/, "")}`).join("\n");
    };

    const renderBlockPlain = (text) => {
      const lines = String(text || "")
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) return "   -";
      return lines.map((l) => `   • ${stripInline(l.replace(/^[-*•]\s+/, ""))}`).join("\n");
    };

    const tableRows = Array.isArray(t.changeTable) ? t.changeTable : [];

    const tableHtml = tableRows.length
      ? `<table style="border-collapse:collapse;width:100%;margin:8px 0 14px;font-size:13px;">
          <thead>
            <tr>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;width:22%;">항목</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;width:39%;">변경 전 (AS-IS)</th>
              <th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:6px 10px;text-align:left;width:39%;">변경 후 (TO-BE)</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows
              .map(
                (r) => `<tr>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;font-weight:700;background:#f8fafc;">${formatInlineHtml(
                    r.item
                  )}</td>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;">${formatInlineHtml(r.before)}</td>
                  <td style="border:1px solid #cbd5e1;padding:6px 10px;">${formatInlineHtml(r.after)}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`
      : "";

    const tableWiki = tableRows.length
      ? [
          "||항목||변경 전 (AS-IS)||변경 후 (TO-BE)||",
          ...tableRows.map((r) => `|${r.item}|${r.before}|${r.after}|`)
        ].join("\n")
      : "";

    const tablePlain = tableRows.length
      ? [
          "   [변경 전/후 비교 요약]",
          ...tableRows.map(
            (r, i) =>
              `   ${i + 1}) ${stripInline(r.item)}\n      - 변경 전: ${stripInline(r.before)}\n      - 변경 후: ${stripInline(
                r.after
              )}`
          )
        ].join("\n")
      : "";

    const html = [
      `<p style="margin:6px 0 6px;font-size:14.5px;"><strong>&lt;요구사항 접수&gt;</strong></p>`,
      `<p style="margin:4px 0 2px;"><strong>1. 현상기록</strong></p>`,
      renderBlockHtml(t.symptom),
      `<p style="margin:6px 0 2px;"><strong>2. 개선 요청사항</strong></p>`,
      renderBlockHtml(t.improvementReq),
      `<hr style="border:none;border-top:1px solid #e2e8f0;margin:12px 0;" />`,
      `<p style="margin:8px 0 6px;font-size:14.5px;"><strong>&lt;요구사항 개발&gt;</strong></p>`,
      `<p style="margin:4px 0 2px;"><strong>1. 변경 범위 입력</strong></p>`,
      renderBlockHtml(t.changeScope),
      `<p style="margin:6px 0 2px;"><strong>2. 제약 사항 정의</strong></p>`,
      renderBlockHtml(t.constraintsNote),
      `<hr style="border:none;border-top:1px solid #e2e8f0;margin:12px 0;" />`,
      `<p style="margin:8px 0 6px;font-size:14.5px;"><strong>&lt;변경점 설계&gt;</strong></p>`,
      `<p style="margin:4px 0 2px;"><strong>1. 변경 전</strong></p>`,
      renderBlockHtml(t.beforeState),
      `<p style="margin:6px 0 2px;"><strong>2. 변경 후</strong></p>`,
      renderBlockHtml(t.afterState),
      tableHtml
    ].join("");

    const wikiText = [
      "*<요구사항 접수>*",
      "1. 현상기록",
      renderBlockWiki(t.symptom),
      "",
      "2. 개선 요청사항",
      renderBlockWiki(t.improvementReq),
      "",
      "----",
      "*<요구사항 개발>*",
      "1. 변경 범위 입력",
      renderBlockWiki(t.changeScope),
      "",
      "2. 제약 사항 정의",
      renderBlockWiki(t.constraintsNote),
      "",
      "----",
      "*<변경점 설계>*",
      "1. 변경 전",
      renderBlockWiki(t.beforeState),
      "",
      "2. 변경 후",
      renderBlockWiki(t.afterState),
      tableWiki ? `\n${tableWiki}` : ""
    ].join("\n");

    const plainText = [
      "<요구사항 접수>",
      "1. 현상기록",
      renderBlockPlain(t.symptom),
      "",
      "2. 개선 요청사항",
      renderBlockPlain(t.improvementReq),
      "",
      "<요구사항 개발>",
      "1. 변경 범위 입력",
      renderBlockPlain(t.changeScope),
      "",
      "2. 제약 사항 정의",
      renderBlockPlain(t.constraintsNote),
      "",
      "<변경점 설계>",
      "1. 변경 전",
      renderBlockPlain(t.beforeState),
      "",
      "2. 변경 후",
      renderBlockPlain(t.afterState),
      tablePlain ? `\n${tablePlain}` : ""
    ].join("\n");

    return { html, wikiText, plainText };
  }

  /** Stretch the real Jira #create-issue-dialog AND all AUI form controls to 100% width. */
  function applyPopupModalOnlyStyle() {
    const styleId = "reqops-jira-popup-modal-style";
    let style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      document.head.appendChild(style);
    }

    style.textContent = `
      html, body {
        width: 100% !important;
        height: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        background: #ffffff !important;
      }
      #header, #announcement-banner, #footer,
      #page > *:not(#create-issue-dialog):not(.jira-dialog) {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      .aui-blanket {
        background: #ffffff !important;
        opacity: 1 !important;
      }
      #create-issue-dialog,
      .jira-dialog.jira-dialog-open,
      .jira-dialog-open.jira-dialog-core {
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        margin: 0 !important;
        margin-left: 0 !important;
        margin-top: 0 !important;
        transform: none !important;
        width: 100vw !important;
        min-width: 100vw !important;
        max-width: 100vw !important;
        height: 100vh !important;
        max-height: 100vh !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        border: none !important;
        box-sizing: border-box !important;
        display: flex !important;
        flex-direction: column !important;
      }
      #create-issue-dialog .jira-dialog-heading,
      #create-issue-dialog .jira-dialog-content,
      #create-issue-dialog .qf-container,
      #create-issue-dialog .qf-form,
      #create-issue-dialog .form-body,
      #create-issue-dialog .form-body > div,
      #create-issue-dialog .content,
      #create-issue-dialog .buttons-container,
      #create-issue-dialog .aui-tabs,
      #create-issue-dialog .tabs-pane {
        width: 100% !important;
        max-width: 100% !important;
        box-sizing: border-box !important;
      }
      #create-issue-dialog .jira-dialog-content {
        flex: 1 1 auto !important;
        display: flex !important;
        flex-direction: column !important;
        overflow: hidden !important;
        height: auto !important;
        max-height: none !important;
      }
      #create-issue-dialog .qf-container,
      #create-issue-dialog form.aui {
        flex: 1 1 auto !important;
        display: flex !important;
        flex-direction: column !important;
        min-height: 0 !important;
      }
      #create-issue-dialog .form-body {
        flex: 1 1 auto !important;
        max-height: calc(100vh - 116px) !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        padding: 16px 24px !important;
      }
      #create-issue-dialog form.aui .field-group,
      #create-issue-dialog form.aui .qf-field {
        width: 100% !important;
        max-width: 100% !important;
        padding-left: 132px !important;
        padding-right: 4px !important;
        box-sizing: border-box !important;
      }
      #create-issue-dialog form.aui .field-group > label {
        width: 120px !important;
        margin-left: -132px !important;
      }
      #create-issue-dialog form.aui .text,
      #create-issue-dialog form.aui .long-field,
      #create-issue-dialog form.aui .medium-long-field,
      #create-issue-dialog form.aui .textarea,
      #create-issue-dialog form.aui .select,
      #create-issue-dialog form.aui .aui-ss,
      #create-issue-dialog form.aui .aui-ss-field,
      #create-issue-dialog form.aui .wiki-edit,
      #create-issue-dialog form.aui .wiki-edit-content,
      #create-issue-dialog form.aui #description-wiki-edit,
      #create-issue-dialog form.aui .jira-wikifield,
      #create-issue-dialog form.aui .tox,
      #create-issue-dialog form.aui .tox-tinymce,
      #create-issue-dialog form.aui .mce-panel,
      #create-issue-dialog form.aui .mce-tinymce,
      #create-issue-dialog form.aui .mce-container,
      #create-issue-dialog form.aui .mce-container-body,
      #create-issue-dialog form.aui .mce-edit-area,
      #create-issue-dialog form.aui textarea#description,
      #create-issue-dialog form.aui input#summary {
        width: 100% !important;
        max-width: 100% !important;
        box-sizing: border-box !important;
      }
      #create-issue-dialog .jira-dialog-content iframe {
        width: 100% !important;
        max-width: 100% !important;
        min-height: 400px !important;
      }
      #create-issue-dialog textarea#description {
        min-height: 380px !important;
      }
    `;

    function pinDialogFullWidth() {
      const dlg = document.querySelector("#create-issue-dialog") || document.querySelector(".jira-dialog-open");
      if (!dlg) return;
      dlg.style.setProperty("position", "fixed", "important");
      dlg.style.setProperty("top", "0px", "important");
      dlg.style.setProperty("left", "0px", "important");
      dlg.style.setProperty("margin", "0px", "important");
      dlg.style.setProperty("width", "100vw", "important");
      dlg.style.setProperty("height", "100vh", "important");
      dlg.style.setProperty("max-width", "100vw", "important");
      dlg.style.setProperty("max-height", "100vh", "important");
    }

    pinDialogFullWidth();
    window.addEventListener("resize", pinDialogFullWidth);
    const dlg = document.querySelector("#create-issue-dialog");
    if (dlg && !dlg.__reqopsPinObserver) {
      dlg.__reqopsPinObserver = true;
      const obs = new MutationObserver(() => pinDialogFullWidth());
      obs.observe(dlg, { attributes: true, attributeFilter: ["style"] });
    }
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
      "bottom:14px",
      "left:20px",
      "z-index:2147483647",
      `background:${c.bg}`,
      `border:1px solid ${c.border}`,
      "color:#ffffff",
      "padding:9px 14px",
      "border-radius:9px",
      "font-family:-apple-system,BlinkMacSystemFont,'Malgun Gothic',sans-serif",
      "font-size:12.5px",
      "font-weight:600",
      "line-height:1.4",
      "box-shadow:0 8px 24px rgba(15,23,42,0.22)",
      "display:flex",
      "align-items:center",
      "gap:10px",
      "max-width:520px"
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

    if (!matched || selectEl.value === matched.value) return false;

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

  function injectDescriptionViaMainWorld(formats, preferVisual) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: "INJECT_DESCRIPTION_MAIN",
          data: {
            html: formats.html,
            wikiText: formats.wikiText,
            plainText: formats.plainText,
            preferVisual
          }
        },
        (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve({ ok: false, mode: "bridge-error", diag: chrome.runtime.lastError?.message || "" });
            return;
          }
          resolve(res);
        }
      );
    });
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
            showJiraBanner(`✓ ${found.issueKey} 생성 완료! 잠시 후 창이 닫히고 ReqOps로 돌아갑니다.`, "ok");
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

    const isLoginScreen =
      Boolean(document.querySelector('input[name="os_password"], form#login-form, #login-form-password')) ||
      /\/login\.jsp/i.test(location.pathname);
    if (isLoginScreen) {
      showJiraBanner("사내 Jira에 먼저 로그인해 주세요. 로그인 완료 후 ReqOps에서 버튼을 다시 누르면 바로 채워집니다.", "warn");
      reportError("Jira 로그인 화면이 감지되었습니다. 로그인 완료 후 다시 눌러주세요.");
      return;
    }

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

    if (payload.popupMode !== false) {
      applyPopupModalOnlyStyle();
      log("전용 팝업 100% 풀폭 레이아웃 적용 완료");
    }

    await trySelectAuiOption("#project", "#project-field", payload.projectKey);
    await trySelectAuiOption("#issuetype", "#issuetype-field", payload.issueType);

    summaryEl = await waitFor(() => {
      const el = findSummaryInput();
      return el && isVisible(el) ? el : null;
    }, 6000);

    if (summaryEl && payload.summary) {
      summaryEl.focus();
      setNativeValue(summaryEl, payload.summary);
      log("이슈 제목(Summary) 입력 완료");
    }

    // Build exact SEMES 3-section, 6-item corporate template + comparison table
    const formats = buildSemesTemplateFormats(payload);
    let descRes = await injectDescriptionViaMainWorld(formats, payload.visualFormat !== false);
    log(`사내 템플릿 채우기 1차 결과: ${descRes.mode} (${descRes.diag || ""})`);

    // Safety guard: if Jira's own default-template plugin overwrote our content right after modal open,
    // re-apply once after 700ms so the user's content always wins.
    await sleep(700);
    const taCheck = document.querySelector("#create-issue-dialog textarea#description");
    const ifrCheck = Array.from(document.querySelectorAll("#create-issue-dialog iframe")).find((f) => {
      try {
        return f.contentDocument?.body?.isContentEditable;
      } catch (_) {
        return false;
      }
    });
    const currentText = (ifrCheck?.contentDocument?.body?.textContent || taCheck?.value || "").trim();
    const expectedSnippet = String(payload.semesTemplate?.symptom || "").trim().slice(0, 10);
    if (expectedSnippet && !currentText.includes(expectedSnippet)) {
      log("사내 기본 템플릿 지연 로드 감지 — 내용 재적용 중...");
      descRes = await injectDescriptionViaMainWorld(formats, payload.visualFormat !== false);
      log(`재적용 완료: ${descRes.mode}`);
    }

    if (payload.labels && payload.labels.trim()) {
      try {
        await fillLabels(payload.labels);
        log("라벨 입력 완료");
      } catch (_) {}
    }

    watchCreatedIssueKey(payload.jiraBaseUrl || location.origin, payload.popupMode !== false);

    showJiraBanner("사내 템플릿(<요구사항 접수/개발/변경점 설계> + 표) 채우기 완료! 확인 후 [만들기]를 눌러주세요.", "info");

    chrome.runtime
      .sendMessage({
        type: "JIRA_DONE",
        data: {
          summaryFilled: Boolean(summaryEl),
          descriptionFilled: descRes.ok,
          descriptionMode: descRes.mode
        }
      })
      .catch(() => {});
  } catch (err) {
    reportError(err?.message || String(err));
  }
})();
