/**
 * pip-trigger.js - Content Script for MiniWeb
 * Handles Document PiP launch from current page context.
 * Requires user activation to work (inherent browser security).
 *
 * Simplified mode: the PiP document inherits the page CSP, so injecting
 * chrome-extension assets (fetch / script src) is blocked on strict sites.
 * Everything is built with DOM APIs from this content script instead.
 */

const ENABLE_PIP_DEBUG_LOG = false;

function pipDebug(...args) {
  if (ENABLE_PIP_DEBUG_LOG) {
    console.log(...args);
  }
}

pipDebug("[MiniWeb][CS] pip-trigger.js loaded", { href: window.location.href });

let activePipWindow = null;
const SIMPLE_PIP_FRAME_ID = "miniweb-pip-frame";
const SIMPLE_PIP_STATUS_ID = "miniweb-pip-status";

function isPinableUrl(url) {
  if (!url) {
    return false;
  }
  return /^https?:\/\//.test(String(url));
}

window.addEventListener("miniweb-open-pip-request", (event) => {
  const targetUrl = String(event?.detail?.targetUrl || "");
  const placement = event?.detail?.placement;
  if (!isPinableUrl(targetUrl)) {
    return;
  }

  void openPipLauncher(targetUrl, placement).catch((error) => {
    console.error("[MiniWeb][PiP] open from page event failed", error);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  pipDebug("[MiniWeb][CS] onMessage received", { type: message?.type, targetUrl: message?.targetUrl });
  if (message?.type === "miniweb-open-pip") {
    void openPipLauncher(message.targetUrl, message.placement).then(() => {
      sendResponse({ ok: true });
    }).catch((error) => {
      console.error("[MiniWeb][PiP] openPipLauncher failed", error);
      sendResponse({ ok: false, error: String(error?.message || error) });
    });
    return true;
  }
  return false;
});

async function openPipLauncher(targetUrl, placement) {
  return openSimplePipLauncher(targetUrl);
}

async function openSimplePipLauncher(targetUrl) {
  const safeUrl = String(targetUrl || "");
  if (!/^https?:\/\//.test(safeUrl)) {
    throw new Error("Invalid target URL");
  }

  if (!("documentPictureInPicture" in window)) {
    throw new Error("Document PiP not supported");
  }

  if (activePipWindow && !activePipWindow.closed) {
    try {
      const existingFrame = activePipWindow.document.getElementById(SIMPLE_PIP_FRAME_ID);
      if (existingFrame) {
        activePipWindow.focus();
        if (existingFrame.getAttribute("src") !== safeUrl) {
          await loadSimplePipFrame(activePipWindow, existingFrame, safeUrl);
        }
        return;
      }
    } catch {
      // Fall through and recreate the PiP window.
    }
  }

  const pipWidth = (Number.isFinite(window.innerWidth) && window.innerWidth > 0)
    ? Math.round(window.innerWidth)
    : 420;
  const pipHeight = (Number.isFinite(window.innerHeight) && window.innerHeight > 0)
    ? Math.round(window.innerHeight)
    : 900;

  const pipWindow = await documentPictureInPicture.requestWindow({
    width: pipWidth,
    height: pipHeight
  });
  activePipWindow = pipWindow;

  const pipDoc = pipWindow.document;
  pipDoc.title = "MiniWeb";
  pipDoc.documentElement.style.cssText = "margin:0;padding:0;height:100%;background:#0b1220;";
  pipDoc.body.style.cssText = "margin:0;padding:0;height:100%;overflow:hidden;background:#0b1220;position:relative;";

  const status = pipDoc.createElement("div");
  status.id = SIMPLE_PIP_STATUS_ID;
  status.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;color:#94a3b8;font:14px/1.6 system-ui,sans-serif;background:#0b1220;z-index:2;white-space:pre-wrap;";
  status.textContent = "正在打开…";
  pipDoc.body.appendChild(status);

  const frame = pipDoc.createElement("iframe");
  frame.id = SIMPLE_PIP_FRAME_ID;
  frame.setAttribute("allow", "clipboard-read; clipboard-write; fullscreen");
  frame.style.cssText = "border:0;width:100%;height:100%;display:block;background:#fff;";
  pipDoc.body.appendChild(frame);

  // Escape hatch: iframe cannot show pages with an untrusted certificate
  // (browsers silently block cert errors inside frames), so offer a low-key icon
  // that switches to a normal popup window where the warning can be accepted.
  const fallbackBtn = pipDoc.createElement("button");
  fallbackBtn.type = "button";
  fallbackBtn.title = "页面空白？换普通小窗";
  fallbackBtn.setAttribute("aria-label", "换普通小窗");
  fallbackBtn.style.cssText = "position:absolute;right:6px;bottom:6px;z-index:3;display:grid;place-items:center;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:transparent;color:#94a3b8;opacity:0.22;cursor:pointer;transition:opacity 120ms ease;";
  fallbackBtn.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true" focusable="false"><path d="M14,3V5H17.59L7.76,14.83L9.17,16.24L19,6.41V10H21V3M19,19H5V5H12V3H5C3.89,3 3,3.9 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V12H19V19Z"/></svg>';
  fallbackBtn.addEventListener("mouseenter", () => {
    fallbackBtn.style.opacity = "0.9";
  });
  fallbackBtn.addEventListener("mouseleave", () => {
    fallbackBtn.style.opacity = "0.22";
  });
  fallbackBtn.addEventListener("click", () => {
    void chrome.runtime.sendMessage({
      type: "miniweb-action-open-popup-target",
      url: safeUrl
    }).catch(() => null);
    try {
      pipWindow.close();
    } catch {
      // ignore
    }
  });
  pipDoc.body.appendChild(fallbackBtn);

  pipWindow.addEventListener("pagehide", () => {
    activePipWindow = null;
    void chrome.runtime.sendMessage({ type: "miniweb-pip-window-closed" }).catch(() => {});
  });

  await loadSimplePipFrame(pipWindow, frame, safeUrl);
}

async function loadSimplePipFrame(pipWindow, frame, safeUrl) {
  const pipDoc = pipWindow.document;
  const status = pipDoc.getElementById(SIMPLE_PIP_STATUS_ID);
  const showStatus = (text) => {
    if (!status) {
      return;
    }
    status.textContent = text;
    status.style.display = "flex";
  };
  const clearStatus = () => {
    try {
      status?.remove();
    } catch {
      // ignore
    }
  };

  showStatus("正在打开…");
  frame.removeAttribute("src");

  const reachable = await probeTargetUrl(safeUrl);
  if (reachable === false) {
    showStatus("打不开这个网址：无法连接，或 HTTPS 证书不受信任。\n请先用普通小窗（直接点图标）打开一次并信任证书，再试置顶小窗。");
    return;
  }

  showStatus("正在加载…");
  await ensureEmbedRulesForPipWindow(safeUrl);

  frame.addEventListener("load", clearStatus, { once: true });
  frame.src = safeUrl;

  // Fallback: hide the overlay if the load event never fires.
  setTimeout(clearStatus, 6000);
}

async function probeTargetUrl(url) {
  try {
    const result = await chrome.runtime.sendMessage({ type: "miniweb-probe-url", url }).catch(() => null);
    if (result && typeof result.reachable === "boolean") {
      return result.reachable;
    }
    return null;
  } catch {
    return null;
  }
}

function ensureEmbedRulesForPipWindow(url) {
  try {
    return chrome.runtime.sendMessage({ type: "miniweb-ensure-embed-rules", url }).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}
