const VERSION = "0.5.0";
let lastReqopsTabId = null;
let activePopupWindowId = null;
let activePopupTabId = null;

function notifyReqops(tabId, bridgeEvent, data = {}) {
  const target = tabId ?? lastReqopsTabId;
  if (!target) return;
  chrome.tabs.sendMessage(target, { bridgeEvent, data }).catch(() => {});
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, timeoutMs);

    function onUpdated(updatedId, info) {
      if (updatedId !== tabId || info.status !== "complete") return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        clearTimeout(timer);
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (tab && tab.status === "complete") {
        settled = true;
        clearTimeout(timer);
        resolve();
        return;
      }
      chrome.tabs.onUpdated.addListener(onUpdated);
    });
  });
}

async function getCenteredPopupBounds(reqopsTabId, width = 980, height = 880) {
  try {
    const tab = reqopsTabId ? await chrome.tabs.get(reqopsTabId) : null;
    const win = tab?.windowId ? await chrome.windows.get(tab.windowId) : await chrome.windows.getLastFocused();
    if (win && typeof win.left === "number" && typeof win.top === "number") {
      const left = Math.max(0, Math.round(win.left + ((win.width || 1360) - width) / 2));
      const top = Math.max(0, Math.round(win.top + ((win.height || 920) - height) / 2));
      return { left, top, width, height };
    }
  } catch (_) {}
  return { width, height };
}

async function openInDedicatedPopup(rawUrl, reqopsTabId) {
  if (activePopupWindowId && activePopupTabId) {
    try {
      const existingWin = await chrome.windows.get(activePopupWindowId, { populate: true });
      const existingTab = existingWin?.tabs?.find((t) => t.id === activePopupTabId);
      if (existingTab && existingTab.id) {
        await chrome.windows.update(activePopupWindowId, { focused: true, width: 980, height: 880 });
        notifyReqops(reqopsTabId, "LOG", { text: "열려 있는 Jira 전용 팝업 창을 재사용합니다." });
        return existingTab.id;
      }
    } catch (_) {
      activePopupWindowId = null;
      activePopupTabId = null;
    }
  }

  const bounds = await getCenteredPopupBounds(reqopsTabId, 980, 880);
  notifyReqops(reqopsTabId, "LOG", {
    text: `ReqOps 전용 팝업 창(${bounds.width}×${bounds.height})으로 Jira 만들기 창을 엽니다.`
  });

  const win = await chrome.windows.create({
    url: rawUrl,
    type: "popup",
    focused: true,
    ...bounds
  });

  const tabId = win?.tabs?.[0]?.id;
  if (!tabId) throw new Error("Jira 전용 팝업 창을 생성하지 못했습니다.");

  activePopupWindowId = win.id ?? null;
  activePopupTabId = tabId;
  return tabId;
}

async function openInRegularTab(rawUrl, reqopsTabId) {
  const parsed = new URL(rawUrl);
  const originPrefix = parsed.origin;
  const allTabs = await chrome.tabs.query({});
  let jiraTab = allTabs.find(
    (t) => typeof t.url === "string" && t.url.startsWith(originPrefix) && !t.url.includes("login")
  );

  if (jiraTab && jiraTab.id) {
    notifyReqops(reqopsTabId, "LOG", { text: `기존 Jira 탭(#${jiraTab.id})으로 전환합니다.` });
    await chrome.tabs.update(jiraTab.id, { active: true });
    if (jiraTab.windowId) {
      await chrome.windows.update(jiraTab.windowId, { focused: true }).catch(() => {});
    }
    return jiraTab.id;
  }

  notifyReqops(reqopsTabId, "LOG", { text: `새 탭에서 Jira를 엽니다: ${rawUrl}` });
  jiraTab = await chrome.tabs.create({ url: rawUrl, active: true });
  return jiraTab.id;
}

async function openAndPrefill(payload, reqopsTabId) {
  lastReqopsTabId = reqopsTabId;
  const rawUrl = String(payload?.jiraBaseUrl || "").trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    throw new Error("올바른 Jira 주소(http:// 또는 https://)를 입력해 주세요.");
  }

  const popupMode = payload?.popupMode !== false;

  await chrome.storage.local.set({
    reqops_latest_payload: {
      ...payload,
      popupMode,
      jiraBaseUrl: rawUrl.replace(/\/+$/, ""),
      reqopsTabId,
      timestamp: Date.now()
    }
  });

  const jiraTabId = popupMode
    ? await openInDedicatedPopup(rawUrl, reqopsTabId)
    : await openInRegularTab(rawUrl, reqopsTabId);

  await waitForTabComplete(jiraTabId);
  notifyReqops(reqopsTabId, "LOG", { text: "Jira 로드 완료 — 사내 템플릿 확인 후 내용 채우기 시작" });

  await chrome.scripting.executeScript({
    target: { tabId: jiraTabId },
    files: ["jira-injector.js"]
  });
}

/**
 * Executed inside Jira's MAIN world.
 * Finds the ACTUAL active editor for the Description field (whether Visual TinyMCE iframe,
 * contenteditable, or Text textarea) and writes the SEMES-formatted content reliably without
 * breaking or leaving it empty.
 */
async function injectDescriptionInMainWorld(args) {
  const { html, wikiText, plainText, preferVisual } = args;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const root =
    document.querySelector("#create-issue-dialog") ||
    document.querySelector('[data-testid="issue-create.ui.modal.modal-body"]') ||
    document.querySelector(".jira-dialog-open") ||
    document.querySelector('[role="dialog"]') ||
    document;

  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = window.getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden";
  };

  // Find ANY editable iframe inside the description area (works on Jira DC 8/9/10 regardless of class names!)
  const findEditableIframe = () => {
    const scope = root.querySelector("#description-wiki-edit, .jira-wikifield, [data-field-id='description']") || root;
    const iframes = Array.from(scope.querySelectorAll("iframe"));
    for (const f of iframes) {
      try {
        const doc = f.contentDocument;
        const body = doc?.body;
        if (!body) continue;
        if (body.isContentEditable || body.getAttribute("contenteditable") === "true" || doc.designMode === "on") {
          return { iframe: f, doc, body, visible: isVisible(f) };
        }
      } catch (_) {}
    }
    return null;
  };

  const findTinyMceEditor = () => {
    const candidates = [window.tinymce, window.tinyMCE];
    // Jira DC 9/10 sometimes stores tinymce inside AMD module or iframe window
    if (typeof window.require === "function") {
      try {
        const mod = window.require("jira/editor/tinymce") || window.require("tinymce");
        if (mod) candidates.push(mod);
      } catch (_) {}
    }
    for (const tm of candidates) {
      if (!tm) continue;
      if (typeof tm.get === "function") {
        const ed = tm.get("description");
        if (ed) return ed;
      }
      if (Array.isArray(tm.editors) && tm.editors.length) {
        const match = tm.editors.find(
          (e) => e && (String(e.id || "").includes("description") || e.targetElm?.name === "description")
        );
        if (match) return match;
        return tm.editors[0];
      }
      if (tm.activeEditor) return tm.activeEditor;
    }
    return null;
  };

  const findContentEditable = () => {
    const scope = root.querySelector("#description-wiki-edit, .jira-wikifield, [data-field-id='description']") || root;
    const el =
      scope.querySelector('[contenteditable="true"]') ||
      root.querySelector('[data-testid*="description"] [contenteditable="true"]');
    return el && isVisible(el) ? el : null;
  };

  const findTab = (mode) => {
    const scope = root.querySelector("#description-wiki-edit, .jira-wikifield") || root;
    const byAttr =
      scope.querySelector(`li[data-mode="${mode}"] a`) ||
      scope.querySelector(`button[data-mode="${mode}"]`) ||
      scope.querySelector(`[data-mode="${mode}"]`);
    if (byAttr) return byAttr;
    const words = mode === "source" ? ["텍스트", "text"] : ["비주얼", "visual"];
    return Array.from(scope.querySelectorAll("a, button")).find((el) =>
      words.includes((el.textContent || "").trim().toLowerCase())
    );
  };

  const setTextareaValue = (ta, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(ta, value);
    else ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    ta.dispatchEvent(new Event("blur", { bubbles: true }));
    if (window.AJS?.$) {
      try {
        window.AJS.$(ta).val(value).trigger("input").trigger("change");
      } catch (_) {}
    }
  };

  const writeIntoEditableIframe = (info) => {
    const { doc, body } = info;
    body.focus();
    // Use execCommand('insertHTML') first so TinyMCE/CKEditor treats it as a real user edit and syncs on submit!
    let inserted = false;
    try {
      const sel = doc.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(body);
      sel.removeAllRanges();
      sel.addRange(range);
      inserted = doc.execCommand("insertHTML", false, html);
    } catch (_) {}

    if (!inserted || !(body.textContent || "").includes("요구사항")) {
      body.innerHTML = html;
    }

    body.dispatchEvent(new Event("input", { bubbles: true }));
    body.dispatchEvent(new Event("change", { bubbles: true }));
    body.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
  };

  // Wait briefly for SEMES Jira's default description template (<요구사항 접수>...) to finish initializing
  await sleep(500);

  const textarea =
    root.querySelector("textarea#description") ||
    root.querySelector('textarea[name="description"]');
  let iframeInfo = findEditableIframe();
  let ceEl = findContentEditable();
  const visualTab = findTab("wysiwyg");
  const textTab = findTab("source");
  const tmEditor = findTinyMceEditor();

  const diag = `tm=${Boolean(tmEditor)}, iframe=${Boolean(iframeInfo)}(vis=${Boolean(iframeInfo?.visible)}), ce=${Boolean(
    ceEl
  )}, ta=${Boolean(textarea)}(vis=${isVisible(textarea)}), vTab=${Boolean(visualTab)}, tTab=${Boolean(textTab)}`;

  // Case 1: TinyMCE JS instance found directly
  if (preferVisual && tmEditor && typeof tmEditor.setContent === "function") {
    try {
      tmEditor.focus?.();
      tmEditor.setContent(html, { format: "html" });
      tmEditor.fire?.("input");
      tmEditor.fire?.("change");
      tmEditor.nodeChanged?.();
      tmEditor.save?.();
      if (textarea && !textarea.value.trim()) {
        setTextareaValue(textarea, wikiText);
      }
      return { ok: true, mode: "tinymce-api-html", diag };
    } catch (_) {}
  }

  // Case 2: Editable Visual iframe is ALREADY visible (standard Jira DC Visual editor!)
  if (preferVisual && iframeInfo && iframeInfo.visible) {
    writeIntoEditableIframe(iframeInfo);
    // Keep underlying textarea synchronized as well in case submit reads textarea directly
    if (textarea) setTextareaValue(textarea, wikiText);
    return { ok: true, mode: "visual-iframe-insertHTML", diag };
  }

  // Case 3: ContentEditable rich editor is visible (ProseMirror / AkEditor / CKEditor)
  if (preferVisual && ceEl) {
    ceEl.focus();
    let ok = false;
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(ceEl);
      sel.removeAllRanges();
      sel.addRange(range);
      ok = document.execCommand("insertHTML", false, html);
    } catch (_) {}
    if (!ok || !(ceEl.textContent || "").includes("요구사항")) {
      ceEl.innerHTML = html;
    }
    ceEl.dispatchEvent(new Event("input", { bubbles: true }));
    if (textarea) setTextareaValue(textarea, wikiText);
    return { ok: true, mode: "contenteditable-insertHTML", diag };
  }

  // Case 4: Textarea is currently visible!
  // If Jira has Visual/Text tabs and preferVisual is ON:
  //   1) Fill textarea with Jira Wiki syntax (so even if Visual tab fails, it is 100% filled!)
  //   2) Click Visual tab so Jira's own converter renders real headings & tables!
  //   3) If Visual iframe appears and still shows raw markup, upgrade via insertHTML!
  if (textarea) {
    const hasWikiTabs = Boolean(visualTab && textTab);
    textarea.focus();
    setTextareaValue(textarea, hasWikiTabs ? wikiText : plainText);

    if (preferVisual && visualTab) {
      try {
        visualTab.click();
        if (window.AJS?.$) window.AJS.$(visualTab).trigger("click");
      } catch (_) {}

      // Wait up to 1.5s for Visual iframe to appear after tab switch
      for (let i = 0; i < 10; i++) {
        await sleep(150);
        iframeInfo = findEditableIframe();
        if (iframeInfo && iframeInfo.visible) break;
      }

      if (iframeInfo && iframeInfo.visible) {
        const rendered = (iframeInfo.body.textContent || "").trim();
        if (!rendered || rendered.includes("||") || rendered.includes("h3.")) {
          writeIntoEditableIframe(iframeInfo);
          return { ok: true, mode: "tab-switch-iframe-html", diag };
        }
        return { ok: true, mode: "tab-switch-jira-visual", diag };
      }

      // If Visual tab didn't reveal an iframe and textarea is still visible, ensure clean plain text if no wiki renderer
      if (isVisible(textarea) && !hasWikiTabs) {
        setTextareaValue(textarea, plainText);
      }
      return { ok: true, mode: "textarea-wiki-filled", diag };
    }

    return { ok: true, mode: hasWikiTabs ? "textarea-wiki" : "textarea-clean-plain", diag };
  }

  return { ok: false, mode: "no-editor-found", diag };
}

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === activePopupWindowId) {
    activePopupWindowId = null;
    activePopupTabId = null;
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "PING") {
    sendResponse({ ok: true, version: VERSION });
    return false;
  }

  if (message.type === "OPEN_AND_PREFILL") {
    const reqopsTabId = sender?.tab?.id ?? null;
    openAndPrefill(message.payload, reqopsTabId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        notifyReqops(reqopsTabId, "ERROR", { message: err?.message || String(err) });
        sendResponse({ ok: false, error: err?.message || String(err) });
      });
    return true;
  }

  if (message.type === "INJECT_DESCRIPTION_MAIN") {
    const tabId = sender?.tab?.id;
    if (!tabId) {
      sendResponse({ ok: false, mode: "no-tab", diag: "sender tab missing" });
      return false;
    }
    chrome.scripting
      .executeScript({
        target: { tabId },
        world: "MAIN",
        func: injectDescriptionInMainWorld,
        args: [message.data]
      })
      .then((results) => {
        const res = results?.[0]?.result || { ok: false, mode: "empty-result", diag: "" };
        sendResponse(res);
      })
      .catch((err) => {
        sendResponse({ ok: false, mode: "main-exec-error", diag: err?.message || String(err) });
      });
    return true;
  }

  if (message.type === "JIRA_LOG") {
    notifyReqops(null, "LOG", { text: message.text });
    return false;
  }

  if (message.type === "JIRA_DONE") {
    notifyReqops(null, "DONE", message.data || {});
    return false;
  }

  if (message.type === "JIRA_ERROR") {
    notifyReqops(null, "ERROR", { message: message.message });
    return false;
  }

  if (message.type === "JIRA_ISSUE_CREATED") {
    notifyReqops(null, "ISSUE_CREATED", message.data || {});
    if (message.data?.autoClosePopup && activePopupWindowId) {
      const winToClose = activePopupWindowId;
      activePopupWindowId = null;
      activePopupTabId = null;
      setTimeout(() => {
        chrome.windows.remove(winToClose).catch(() => {});
        if (lastReqopsTabId) {
          chrome.tabs.get(lastReqopsTabId, (tab) => {
            if (!chrome.runtime.lastError && tab) {
              chrome.tabs.update(tab.id, { active: true }).catch(() => {});
              if (tab.windowId) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
            }
          });
        }
      }, 900);
    }
    return false;
  }

  return false;
});
