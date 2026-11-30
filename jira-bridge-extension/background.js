const VERSION = "0.3.0";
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

async function getCenteredPopupBounds(reqopsTabId, width = 960, height = 880) {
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
  // Reuse existing popup window if still open so re-runs don't spawn duplicates.
  if (activePopupWindowId && activePopupTabId) {
    try {
      const existingWin = await chrome.windows.get(activePopupWindowId, { populate: true });
      const existingTab = existingWin?.tabs?.find((t) => t.id === activePopupTabId);
      if (existingTab && existingTab.id) {
        await chrome.windows.update(activePopupWindowId, { focused: true, width: 960, height: 880 });
        notifyReqops(reqopsTabId, "LOG", { text: "열려 있는 Jira 전용 팝업 창을 재사용합니다." });
        return existingTab.id;
      }
    } catch (_) {
      activePopupWindowId = null;
      activePopupTabId = null;
    }
  }

  const bounds = await getCenteredPopupBounds(reqopsTabId, 960, 880);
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
    // Auto-close the dedicated popup window and return focus to ReqOps!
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
