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

  /** Format inline Jira Wiki tokens (*bold*, {{code}}) safely after HTML escaping. */
  function formatInline(str) {
    let html = escapeHtml(str);
    html = html.replace(
      /\{\{([^}]+)\}\}/g,
      '<code style="background:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;padding:1px 5px;font-family:Consolas,Menlo,monospace;font-size:12px;color:#0f172a;">$1</code>'
    );
    html = html.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<strong>$2</strong>");
    return html;
  }

  /**
   * Convert structured Jira Wiki markup (panels, headings, ordered/unordered lists,
   * tables, titled code blocks, dividers, inline bold/code) into crisp, readable HTML
   * with clean spacing and zero raw markup artifacts.
   */
  function wikiToHtml(raw) {
    const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let listTag = null; // "ul" | "ol" | null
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
                  `<th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:7px 10px;text-align:left;font-weight:700;color:#0f172a;">${formatInline(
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
            .map(
              (c) =>
                `<td style="border:1px solid #cbd5e1;padding:7px 10px;vertical-align:top;color:#1e293b;">${formatInline(
                  c
                )}</td>`
            )
            .join("") +
          "</tr>"
        );
      });
      out.push(
        `<table style="border-collapse:collapse;width:100%;margin:8px 0 14px;font-size:13px;"><tbody>${htmlRows.join(
          ""
        )}</tbody></table>`
      );
      tableRows = [];
    }

    function flushPanel() {
      if (!inPanel) return;
      const bodyHtml = panelBuf
        .filter((l) => l.trim().length > 0)
        .map((l) => `<p style="margin:4px 0;">${formatInline(l.trim())}</p>`)
        .join("");
      const titleHtml = panelTitle
        ? `<div style="font-weight:700;color:#0747a6;margin-bottom:4px;font-size:13px;">${escapeHtml(panelTitle)}</div>`
        : "";
      out.push(
        `<div style="background:#f4f8ff;border:1px solid #bfd9ff;border-left:4px solid #0052cc;border-radius:6px;padding:10px 14px;margin:6px 0 14px;">${titleHtml}${bodyHtml}</div>`
      );
      inPanel = false;
      panelTitle = "";
      panelBuf = [];
    }

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();

      // Panel block: {panel:title=...} ... {panel}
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

      // Code block: {code} or {code:title=...} ... {code}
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
          const titleBar = codeTitle
            ? `<div style="font-size:11.5px;font-weight:700;color:#475569;padding:5px 10px;background:#e2e8f0;border-bottom:1px solid #cbd5e1;">${escapeHtml(
                codeTitle
              )}</div>`
            : "";
          out.push(
            `<div style="border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;margin:8px 0 14px;">${titleBar}<pre style="margin:0;background:#f8fafc;padding:10px 12px;font-family:Consolas,Menlo,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;"><code>${escapeHtml(
              codeBuf.join("\n")
            )}</code></pre></div>`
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

      // Table header: ||col1||col2||
      if (/^\|\|.+\|\|$/.test(trimmed)) {
        flushList();
        const cells = trimmed
          .slice(2, -2)
          .split("||")
          .map((s) => s.trim());
        tableRows.push({ header: true, cells });
        continue;
      }

      // Table body: |val1|val2|
      if (/^\|.+\|$/.test(trimmed)) {
        flushList();
        const cells = trimmed
          .slice(1, -1)
          .split("|")
          .map((s) => s.trim());
        tableRows.push({ header: false, cells });
        continue;
      }

      flushTable();

      // Horizontal rule: ----
      if (/^-{4,}$/.test(trimmed)) {
        flushList();
        out.push('<hr style="border:none;border-top:1px solid #dfe1e6;margin:14px 0;" />');
        continue;
      }

      // Heading: h1. ~ h4.
      const hMatch = line.match(/^h([1-4])\.\s+(.+)$/);
      if (hMatch) {
        flushList();
        const level = Number(hMatch[1]);
        const size = level === 1 ? "18px" : level === 2 ? "16px" : "14.5px";
        out.push(
          `<h${level} style="margin:16px 0 6px;font-size:${size};font-weight:700;color:#0f172a;border-bottom:1px solid #e2e8f0;padding-bottom:4px;">${formatInline(
            hMatch[2]
          )}</h${level}>`
        );
        continue;
      }

      // Unordered bullet: * item or - item
      const ulMatch = line.match(/^[*|-]\s+(.+)$/) || line.match(/^[-*]\s+(.+)$/);
      if (ulMatch && !trimmed.startsWith("|")) {
        if (listTag !== "ul") {
          flushList();
          out.push('<ul style="margin:6px 0 12px;padding-left:20px;line-height:1.65;">');
          listTag = "ul";
        }
        out.push(`<li style="margin:3px 0;">${formatInline(ulMatch[1])}</li>`);
        continue;
      }

      // Ordered list: # item
      const olMatch = line.match(/^#\s+(.+)$/);
      if (olMatch) {
        if (listTag !== "ol") {
          flushList();
          out.push('<ol style="margin:6px 0 12px;padding-left:20px;line-height:1.65;">');
          listTag = "ol";
        }
        out.push(`<li style="margin:3px 0;">${formatInline(olMatch[1])}</li>`);
        continue;
      }

      flushList();

      // Skip bare blank lines (margins already provide clean vertical spacing)
      if (!trimmed) continue;

      out.push(`<p style="margin:6px 0;line-height:1.65;">${formatInline(line)}</p>`);
    }

    flushPanel();
    flushList();
    flushTable();
    if (inCode && codeBuf.length) {
      out.push(`<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
    }
    return out.join("");
  }

  /**
   * Stretch the real Jira #create-issue-dialog AND all AUI internal form controls
   * to 100% of the popup window width (eliminating AUI's 500px/60% cap & horizontal clipping!).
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
      /* Force the Jira dialog itself to fill 100% of the popup viewport with zero horizontal offset */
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
      #create-issue-dialog .content,
      #create-issue-dialog .buttons-container {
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
      /* Remove AUI's 500px (~60%) width cap on inputs, selects, and Wiki/TinyMCE editor */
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
      #create-issue-dialog form.aui .tox-tinymce,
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
        min-height: 320px !important;
      }
      #create-issue-dialog textarea#description {
        min-height: 300px !important;
      }
      /* Keep Jira Cloud modal also full-width if used */
      [data-testid="issue-create.ui.modal.modal-wrapper"],
      [data-testid="issue-create.ui.modal.modal-body"] {
        width: 100vw !important;
        max-width: 100vw !important;
      }
    `;

    // Clear inline JS-computed width / negative margin-left that Jira AUI injects on dialog open/resize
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

  function findEditorTab(root, mode) {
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
        await sleep(550);

        const rich = findRichBody(root);
        if (rich) {
          const renderedText = (rich.el.textContent || "").trim();
          if (
            renderedText.includes("h2.") ||
            renderedText.includes("h3.") ||
            renderedText.includes("{panel") ||
            renderedText.includes("||")
          ) {
            injectRichHtml(rich, html, wikiText);
            return { ok: true, mode: "visual-html-injected" };
          }
          return { ok: true, mode: "visual-wiki-rendered" };
        }
      }
      return { ok: Boolean(textarea), mode: "wiki-text" };
    }

    // Path B: Pure Rich Text / TinyMCE / ProseMirror editor
    const rich = findRichBody(root);
    if (rich) {
      injectRichHtml(rich, html, wikiText);
      return { ok: true, mode: "rich-html" };
    }

    // Path C: Plain textarea fallback (clean readable structure without Wiki tokens)
    const textarea =
      root.querySelector("textarea#description") ||
      root.querySelector('textarea[name="description"]');
    if (textarea) {
      const cleanPlain = wikiText
        .replace(/^\{panel:title=([^|}]+)[^}]*\}$/gim, "▶ [$1]")
        .replace(/^\{panel\}$/gim, "")
        .replace(/^h[1-4]\.\s+/gm, "\n■ ")
        .replace(/^\*\s+/gm, "  • ")
        .replace(/^#\s+/gm, "  - ")
        .replace(/\{code(?::[^}]*)?\}/gi, "────────────────────")
        .replace(/\{\{([^}]+)\}\}/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1");
      textarea.focus();
      setNativeValue(textarea, cleanPlain.trim());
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

    // 3. Apply 100% full-width popup modal layout (eliminating AUI 500px / 60% width cap!)
    if (payload.popupMode !== false) {
      applyPopupModalOnlyStyle();
      log("전용 팝업 100% 풀폭 레이아웃 적용 완료 (가로 잘림 방지)");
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

    // 6. Fill Formatted Description
    const descRes = await fillDescriptionFormatted(payload.description || "", payload.visualFormat !== false);
    log(
      descRes.ok
        ? `이슈 본문(Description) 규격 서식 입력 완료 (방식: ${descRes.mode})`
        : "본문 입력칸을 찾지 못해 제목만 채웠습니다."
    );

    // 7. Fill Labels (optional)
    if (payload.labels && payload.labels.trim()) {
      try {
        await fillLabels(payload.labels);
        log("라벨 입력 완료");
      } catch (_) {}
    }

    // 8. Report custom fields detected
    const customFields = detectCustomFields(findDialogRoot());
    if (customFields.length) {
      log(`감지된 사내 커스텀 필드: ${customFields.join(", ")}`);
    }

    // 9. Watch for user clicking Jira's real [Create] button
    watchCreatedIssueKey(payload.jiraBaseUrl || location.origin, payload.popupMode !== false);

    showJiraBanner("ReqOps 규격 서식 입력 완료 — 확인 후 오른쪽 [만들기]를 누르면 자동 닫힙니다.", "info");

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
