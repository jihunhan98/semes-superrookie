(() => {
  const VERSION = "0.4.0";
  const SOURCE_BRIDGE = "REQOPS_JIRA_BRIDGE";
  const SOURCE_APP = "REQOPS_APP";

  document.documentElement.dataset.reqopsJiraBridge = VERSION;

  function postToPage(type, data = {}) {
    window.postMessage({ source: SOURCE_BRIDGE, type, version: VERSION, ...data }, "*");
  }

  postToPage("READY");

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== SOURCE_APP) return;

    if (msg.type === "PING") {
      chrome.runtime.sendMessage({ type: "PING" }, (res) => {
        if (chrome.runtime.lastError) {
          postToPage("ERROR", { message: chrome.runtime.lastError.message });
          return;
        }
        postToPage("READY", { workerOk: Boolean(res?.ok), version: res?.version || VERSION });
      });
      return;
    }

    if (msg.type === "OPEN_AND_PREFILL") {
      chrome.runtime.sendMessage(
        { type: "OPEN_AND_PREFILL", payload: msg.payload },
        (res) => {
          if (chrome.runtime.lastError) {
            postToPage("ERROR", { message: chrome.runtime.lastError.message });
            return;
          }
          if (res && !res.ok) {
            postToPage("ERROR", { message: res.error || "확장프로그램 실행 실패" });
          }
        }
      );
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !message.bridgeEvent) return;
    postToPage(message.bridgeEvent, message.data || {});
  });
})();
