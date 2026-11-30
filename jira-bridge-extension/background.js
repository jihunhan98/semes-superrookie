const VERSION = "0.4.0";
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
    text: `ReqOps 전용 미니 팝업 창(${bounds.width}×${bounds.height})으로 Jira 만들기 창을 엽니다.`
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
  notifyReqops(reqopsTabId, "LOG", { text: "Jira 로드 완료 — 만들기 창 표시 및 서식 입력 진행 중..." });

  await chrome.scripting.executeScript({
    target: { tabId: jiraTabId },
    files: ["jira-injector.js"]
  });
}

/**
 * Executed inside Jira's MAIN JS world so we can directly call Jira's native
 * TinyMCE editor API (window.tinymce) and jQuery (window.AJS.$) to inject real
 * formatted headings, bordered tables, panels, and lists — or fall back to
 * clean zero-markup plain text when the Jira field has no rich-text editor.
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

  const findTab = (mode) => {
    const byAttr =
      root.querySelector(`#description-wiki-edit li[data-mode="${mode}"] a`) ||
      root.querySelector(`#description-wiki-edit button[data-mode="${mode}"]`) ||
      root.querySelector(`.wiki-edit-operation-tabs li[data-mode="${mode}"] a`) ||
      root.querySelector(`.wiki-edit-operation-tabs button[data-mode="${mode}"]`) ||
      root.querySelector(`[data-mode="${mode}"] a, button[data-mode="${mode}"]`);
    if (byAttr) return byAttr;
    const words = mode === "source" ? ["텍스트", "text"] : ["비주얼", "visual"];
    return Array.from(root.querySelectorAll("a, button")).find((el) =>
      words.includes((el.textContent || "").trim().toLowerCase())
    );
  };

  const findTinyMceEditor = () => {
    const tm = window.tinymce || window.tinyMCE;
    if (!tm) return null;
    const direct = typeof tm.get === "function" ? tm.get("description") : null;
    if (direct && !direct.isHidden?.()) return direct;
    const list = Array.isArray(tm.editors) ? tm.editors : [];
    const byName = list.find(
      (ed) =>
        ed &&
        (String(ed.id || "").toLowerCase().includes("description") ||
          ed.targetElm?.id === "description" ||
          ed.targetElm?.name === "description")
    );
    if (byName) return byName;
    if (tm.activeEditor) return tm.activeEditor;
    return list[0] || null;
  };

  const setTextareaValue = (ta, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(ta, value);
    else ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    if (window.AJS?.$) {
      try {
        window.AJS.$(ta).val(value).trigger("input").trigger("change");
      } catch (_) {}
    }
  };

  const hasTinymce = Boolean(window.tinymce || window.tinyMCE);
  const visualTab = findTab("wysiwyg");
  const textTab = findTab("source");
  const textarea =
    root.querySelector("textarea#description") ||
    root.querySelector('textarea[name="description"]');

  const diag = `tinymce=${hasTinymce}, visualTab=${Boolean(visualTab)}, textTab=${Boolean(textTab)}, textarea=${Boolean(textarea)}`;

  // 1. Ensure Visual tab is active if Jira has Visual/Text tabs and preferVisual is ON
  if (preferVisual && visualTab) {
    try {
      visualTab.click();
      if (window.AJS?.$) window.AJS.$(visualTab).trigger("click");
    } catch (_) {}
    await sleep(450);
  }

  // 2. Priority 1: Direct TinyMCE API injection in MAIN world (best for Jira Data Center 8/9/10!)
  if (preferVisual) {
    let editor = findTinyMceEditor();
    if (!editor && (hasTinymce || visualTab)) {
      for (let i = 0; i < 10 && !editor; i++) {
        await sleep(150);
        editor = findTinyMceEditor();
      }
    }
    if (editor && typeof editor.setContent === "function") {
      try {
        editor.focus?.();
        editor.setContent(html, { format: "html" });
        editor.fire?.("input");
        editor.fire?.("change");
        editor.nodeChanged?.();
        editor.save?.();
        return { ok: true, mode: "main-tinymce-api", diag };
      } catch (e) {
        // continue to fallback
      }
    }
  }

  // 3. Priority 2: TinyMCE iframe or contenteditable Rich Editor (Jira Cloud / CKEditor / ProseMirror)
  if (preferVisual) {
    const iframe =
      root.querySelector("#description-wiki-edit iframe") ||
      root.querySelector(".tox-edit-area iframe") ||
      root.querySelector('iframe[id*="mce"]');
    if (iframe && iframe.contentDocument && iframe.contentDocument.body) {
      const body = iframe.contentDocument.body;
      body.focus();
      body.innerHTML = html;
      body.dispatchEvent(new Event("input", { bubbles: true }));
      body.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, mode: "main-iframe-html", diag };
    }

    const editable =
      root.querySelector('[data-testid*="description"] [contenteditable="true"]') ||
      root.querySelector('.ak-editor-content-area [contenteditable="true"]') ||
      root.querySelector('[contenteditable="true"]');
    if (editable) {
      editable.focus();
      try {
        const dt = new DataTransfer();
        dt.setData("text/html", html);
        dt.setData("text/plain", plainText);
        const evt = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        editable.innerHTML = "";
        editable.dispatchEvent(evt);
      } catch (_) {}
      if (!editable.textContent || !editable.textContent.trim()) {
        editable.innerHTML = html;
      }
      editable.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, mode: "main-contenteditable-html", diag };
    }
  }

  // 4. Priority 3: Plain textarea (NO Visual editor available -> inject clean zero-markup plain text!)
  // NOTE: If user specifically disabled visualFormat and textTab exists, use raw wikiText;
  // otherwise use clean plainText so zero ugly "||" or "h3." or "{panel}" symbols appear!
  if (textarea) {
    const useWiki = !preferVisual && Boolean(textTab);
    textarea.focus();
    setTextareaValue(textarea, useWiki ? wikiText : plainText);
    return { ok: true, mode: useWiki ? "wiki-raw" : "plain-structured-clean", diag };
  }

  return { ok: false, mode: "not-found", diag };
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
