let lastReqopsTabId = null;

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

async function openAndPrefill(payload, reqopsTabId) {
  lastReqopsTabId = reqopsTabId;
  const rawUrl = String(payload?.jiraBaseUrl || "").trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    throw new Error("올바른 Jira 주소(http:// 또는 https://)를 입력해 주세요.");
  }

  const parsed = new URL(rawUrl);
  const originPrefix = parsed.origin;

  notifyReqops(reqopsTabId, "LOG", { text: `Jira 주소 확인: ${rawUrl}` });

  await chrome.storage.local.set({
    reqops_latest_payload: {
      ...payload,
      jiraBaseUrl: rawUrl.replace(/\/+$/, ""),
      reqopsTabId,
      timestamp: Date.now()
    }
  });

  // Reuse an already-open tab on the same Jira origin so the user's SSO session is preserved.
  const allTabs = await chrome.tabs.query({});
  let jiraTab = allTabs.find(
    (t) => typeof t.url === "string" && t.url.startsWith(originPrefix) && !t.url.includes("login")
  );

  if (jiraTab && jiraTab.id) {
    notifyReqops(reqopsTabId, "LOG", {
      text: `열려 있는 기존 Jira 탭(#${jiraTab.id})으로 전환합니다.`
    });
    await chrome.tabs.update(jiraTab.id, { active: true });
    if (jiraTab.windowId) {
      await chrome.windows.update(jiraTab.windowId, { focused: true }).catch(() => {});
    }
  } else {
    notifyReqops(reqopsTabId, "LOG", { text: `새 탭에서 Jira를 엽니다: ${rawUrl}` });
    jiraTab = await chrome.tabs.create({ url: rawUrl, active: true });
  }

  await waitForTabComplete(jiraTab.id);
  notifyReqops(reqopsTabId, "LOG", { text: "Jira 페이지 로드 완료 — 만들기 창 열기 및 값 채우기 시작" });

  await chrome.scripting.executeScript({
    target: { tabId: jiraTab.id },
    files: ["jira-injector.js"]
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "PING") {
    sendResponse({ ok: true, version: "0.1.0" });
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
    return false;
  }

  return false;
});
