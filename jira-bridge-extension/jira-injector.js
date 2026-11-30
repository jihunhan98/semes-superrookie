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

  function stripInlineMarkup(str) {
    return String(str || "")
      .replace(/\{\{([^}]+)\}\}/g, "$1")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1$2");
  }

  function formatInlineHtml(str) {
    let html = escapeHtml(str);
    html = html.replace(
      /\{\{([^}]+)\}\}/g,
      '<code style="background:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;padding:1px 5px;font-family:Consolas,Menlo,monospace;font-size:12px;">$1</code>'
    );
    html = html.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<strong>$2</strong>");
    return html;
  }

  /**
   * Convert Jira Wiki spec into rich HTML (headings, bordered tables, panels,
   * ordered/unordered lists, titled code blocks) for TinyMCE / Visual editors.
   */
  function wikiToHtml(raw) {
    const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let listTag = null;
    let inCode = false;
    let codeTitle = "";
    let codeBuf = [];
    let inPanel = false;
    let panelTitle = "";
    let panelBuf = [];
    let tableRows = [];

    function flushList() {
      if (listTag) {
        out.push(`</${listTag}>`);
        listTag = null;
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
                  `<th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:7px 10px;text-align:left;font-weight:700;">${formatInlineHtml(
                    c
                  )}</th>`
              )
              .join("") +
            "</tr>"
          );
        }
        return (
          "<tr>" +
          row.cells
            .map((c) => `<td style="border:1px solid #cbd5e1;padding:7px 10px;vertical-align:top;">${formatInlineHtml(c)}</td>`)
            .join("") +
          "</tr>"
        );
      });
      out.push(`<table style="border-collapse:collapse;width:100%;margin:8px 0 14px;"><tbody>${htmlRows.join("")}</tbody></table>`);
      tableRows = [];
    }

    function flushPanel() {
      if (!inPanel) return;
      const bodyHtml = panelBuf
        .filter((l) => l.trim().length > 0)
        .map((l) => `<p style="margin:4px 0;">${formatInlineHtml(l.trim())}</p>`)
        .join("");
      const titleHtml = panelTitle
        ? `<p style="margin:0 0 4px;"><strong>${escapeHtml(panelTitle)}</strong></p>`
        : "";
      out.push(
        `<div class="panel" style="background:#f4f8ff;border:1px solid #bfd9ff;border-left:4px solid #0052cc;border-radius:6px;padding:10px 14px;margin:6px 0 14px;">${titleHtml}${bodyHtml}</div>`
      );
      inPanel = false;
      panelTitle = "";
      panelBuf = [];
    }

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();

      const panelOpen = trimmed.match(/^\{panel(?::([^}]*))?\}$/i);
      if (panelOpen) {
        flushList();
        flushTable();
        if (!inPanel) {
          inPanel = true;
          const params = panelOpen[1] || "";
          const tMatch = params.match(/title=([^|]+)/i);
          panelTitle = tMatch ? tMatch[1].trim() : "";
          panelBuf = [];
        } else {
          flushPanel();
        }
        continue;
      }
      if (inPanel) {
        panelBuf.push(rawLine);
        continue;
      }

      const codeOpen = trimmed.match(/^\{code(?::([^}]*))?\}$/i);
      if (codeOpen) {
        flushList();
        flushTable();
        if (!inCode) {
          inCode = true;
          const params = codeOpen[1] || "";
          const tMatch = params.match(/title=([^|]+)/i);
          codeTitle = tMatch ? tMatch[1].trim() : "";
          codeBuf = [];
        } else {
          const titleHtml = codeTitle ? `<p style="margin:8px 0 4px;"><strong>${escapeHtml(codeTitle)}</strong></p>` : "";
          out.push(
            `${titleHtml}<pre style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px;font-family:Consolas,Menlo,monospace;font-size:12px;"><code>${escapeHtml(
              codeBuf.join("\n")
            )}</code></pre>`
          );
          inCode = false;
          codeTitle = "";
          codeBuf = [];
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(rawLine);
        continue;
      }

      if (/^\|\|.+\|\|$/.test(trimmed)) {
        flushList();
        tableRows.push({
          header: true,
          cells: trimmed
            .slice(2, -2)
            .split("||")
            .map((s) => s.trim())
        });
        continue;
      }

      if (/^\|.+\|$/.test(trimmed)) {
        flushList();
        tableRows.push({
          header: false,
          cells: trimmed
            .slice(1, -1)
            .split("|")
            .map((s) => s.trim())
        });
        continue;
      }

      flushTable();

      if (/^-{4,}$/.test(trimmed)) {
        flushList();
        out.push("<hr />");
        continue;
      }

      const hMatch = line.match(/^h([1-4])\.\s+(.+)$/);
      if (hMatch) {
        flushList();
        const level = hMatch[1];
        out.push(`<h${level}>${formatInlineHtml(hMatch[2])}</h${level}>`);
        continue;
      }

      const ulMatch = line.match(/^[-*]\s+(.+)$/);
      if (ulMatch && !trimmed.startsWith("|")) {
        if (listTag !== "ul") {
          flushList();
          out.push("<ul>");
          listTag = "ul";
        }
        out.push(`<li>${formatInlineHtml(ulMatch[1])}</li>`);
        continue;
      }

      const olMatch = line.match(/^#\s+(.+)$/);
      if (olMatch) {
        if (listTag !== "ol") {
          flushList();
          out.push("<ol>");
          listTag = "ol";
        }
        out.push(`<li>${formatInlineHtml(olMatch[1])}</li>`);
        continue;
      }

      flushList();
      if (!trimmed) continue;
      out.push(`<p>${formatInlineHtml(line)}</p>`);
    }

    flushPanel();
    flushList();
    flushTable();
    return out.join("");
  }

  /**
   * Convert Jira Wiki spec into ultra-clean, zero-markup structured plain text
   * (zero "||", zero "h3.", zero "{panel}", zero "{{}}") for plain-text Jira renderers!
   */
  function wikiToCleanPlain(raw) {
    const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inPanel = false;
    let panelTitle = "";
    let panelBuf = [];
    let inCode = false;
    let codeTitle = "";
    let codeBuf = [];
    let tableHeaders = [];
    let tableRows = [];
    let olIndex = 0;

    function flushTable() {
      if (!tableHeaders.length && !tableRows.length) return;
      // 2-column Key-Value table -> crisp aligned "· Key : Value" list
      if (tableHeaders.length === 2 || (tableRows[0] && tableRows[0].length === 2)) {
        for (const row of tableRows) {
          out.push(`  · ${stripInlineMarkup(row[0])} : ${stripInlineMarkup(row[1] || "")}`);
        }
      } else {
        // Multi-column table -> clean structured card blocks per row (zero ugly pipe clutter!)
        tableRows.forEach((row, idx) => {
          const title = stripInlineMarkup(row[0] || `항목 ${idx + 1}`);
          out.push(`  [${idx + 1}] ${title}`);
          for (let c = 1; c < row.length; c++) {
            const label = stripInlineMarkup(tableHeaders[c] || `항목${c}`);
            const val = stripInlineMarkup(row[c] || "");
            out.push(`      - ${label}: ${val}`);
          }
        });
      }
      out.push("");
      tableHeaders = [];
      tableRows = [];
    }

    function flushPanel() {
      if (!inPanel) return;
      out.push("============================================================");
      if (panelTitle) out.push(`[${panelTitle}]`);
      for (const l of panelBuf) {
        if (l.trim()) out.push(stripInlineMarkup(l.trim()));
      }
      out.push("============================================================");
      out.push("");
      inPanel = false;
      panelTitle = "";
      panelBuf = [];
    }

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();

      const panelOpen = trimmed.match(/^\{panel(?::([^}]*))?\}$/i);
      if (panelOpen) {
        flushTable();
        olIndex = 0;
        if (!inPanel) {
          inPanel = true;
          const tMatch = (panelOpen[1] || "").match(/title=([^|]+)/i);
          panelTitle = tMatch ? tMatch[1].trim() : "요약";
          panelBuf = [];
        } else {
          flushPanel();
        }
        continue;
      }
      if (inPanel) {
        panelBuf.push(rawLine);
        continue;
      }

      const codeOpen = trimmed.match(/^\{code(?::([^}]*))?\}$/i);
      if (codeOpen) {
        flushTable();
        olIndex = 0;
        if (!inCode) {
          inCode = true;
          const tMatch = (codeOpen[1] || "").match(/title=([^|]+)/i);
          codeTitle = tMatch ? tMatch[1].trim() : "";
          codeBuf = [];
        } else {
          if (codeTitle) out.push(`  [${codeTitle}]`);
          out.push("  ----------------------------------------------------------");
          for (const cl of codeBuf) out.push(`  ${cl}`);
          out.push("  ----------------------------------------------------------");
          out.push("");
          inCode = false;
          codeTitle = "";
          codeBuf = [];
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(rawLine);
        continue;
      }

      if (/^\|\|.+\|\|$/.test(trimmed)) {
        olIndex = 0;
        tableHeaders = trimmed
          .slice(2, -2)
          .split("||")
          .map((s) => s.trim());
        continue;
      }

      if (/^\|.+\|$/.test(trimmed)) {
        olIndex = 0;
        tableRows.push(
          trimmed
            .slice(1, -1)
            .split("|")
            .map((s) => s.trim())
        );
        continue;
      }

      flushTable();

      if (/^-{4,}$/.test(trimmed)) {
        olIndex = 0;
        continue;
      }

      const hMatch = rawLine.match(/^h([1-4])\.\s+(.+)$/);
      if (hMatch) {
        olIndex = 0;
        if (out.length && out[out.length - 1] !== "") out.push("");
        out.push(`■ ${stripInlineMarkup(hMatch[2])}`);
        continue;
      }

      const ulMatch = rawLine.match(/^[-*]\s+(.+)$/);
      if (ulMatch && !trimmed.startsWith("|")) {
        olIndex = 0;
        out.push(`  • ${stripInlineMarkup(ulMatch[1])}`);
        continue;
      }

      const olMatch = rawLine.match(/^#\s+(.+)$/);
      if (olMatch) {
        olIndex += 1;
        out.push(`  ${olIndex}) ${stripInlineMarkup(olMatch[1])}`);
        continue;
      }

      olIndex = 0;
      if (!trimmed) {
        if (out.length && out[out.length - 1] !== "") out.push("");
      } else {
        out.push(stripInlineMarkup(rawLine));
      }
    }

    flushPanel();
    flushTable();
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /**
   * Stretch the real Jira #create-issue-dialog AND all AUI form controls to 100% width.
   */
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
        min-height: 360px !important;
      }
      #create-issue-dialog textarea#description {
        min-height: 340px !important;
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

  function injectDescriptionViaMainWorld(wikiText, preferVisual) {
    const html = wikiToHtml(wikiText);
    const plainText = wikiToCleanPlain(wikiText);
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        {
          type: "INJECT_DESCRIPTION_MAIN",
          data: { html, wikiText, plainText, preferVisual }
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

    // Inject Description via MAIN world (TinyMCE API -> Rich HTML -> Zero-markup Clean Plain Text!)
    const descRes = await injectDescriptionViaMainWorld(payload.description || "", payload.visualFormat !== false);
    log(
      descRes.ok
        ? `본문 서식 입력 완료 (방식: ${descRes.mode} | ${descRes.diag || ""})`
        : `본문 입력 실패 (${descRes.mode} | ${descRes.diag || ""})`
    );

    if (payload.labels && payload.labels.trim()) {
      try {
        await fillLabels(payload.labels);
        log("라벨 입력 완료");
      } catch (_) {}
    }

    const customFields = detectCustomFields(findDialogRoot());
    if (customFields.length) {
      log(`감지된 사내 커스텀 필드: ${customFields.join(", ")}`);
    }

    watchCreatedIssueKey(payload.jiraBaseUrl || location.origin, payload.popupMode !== false);

    showJiraBanner("ReqOps 서식 입력 완료 — 확인 후 오른쪽 [만들기]를 누르면 자동 닫힙니다.", "info");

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
