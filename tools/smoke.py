"""Smoke test for a packaged MiniWeb release zip.

Extracts MiniWeb-edge-release-<version>.zip (version read from manifest.json)
into an isolated profile and verifies:
  1. extension loads, service worker starts, zero console errors
  2. content script injects and the icon bar renders
  3. popup window is reused on the second activation (no duplicate window)
  4. drag reorder changes DOM order and persists to storage
  5. pip message is accepted by the content script without throwing

Usage:
    python tools/smoke.py
"""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import zipfile

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = os.path.join(ROOT, "tmp")
with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8-sig") as _f:
    MANIFEST_VERSION = json.load(_f)["version"]
PKG = os.path.join(TMP, "_pkg_smoke")
ZIP = os.path.join(ROOT, "MiniWeb-edge-release-%s.zip" % MANIFEST_VERSION)
PROFILE = os.path.join(TMP, "_profile_smoke")
SITE = os.path.join(TMP, "_site_smoke")
HTTP_PORT = 19995
CDP_PORT = 9360
OUT = os.path.join(TMP, "_smoke_out.json")

result = {"steps": []}
procs = []


def log(msg):
    print("[SMOKE] " + str(msg), flush=True)


def step(name, ok, detail=""):
    result["steps"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
    log(("PASS " if ok else "FAIL ") + name + (" -- " + str(detail) if detail else ""))
    return ok


class Cdp:
    def __init__(self, ws_url, label):
        self.ws_url = ws_url
        self.label = label
        self.ws = None
        self.seq = 0
        self.events = []

    async def open(self):
        import websockets
        self.ws = await websockets.connect(self.ws_url, max_size=40 * 1024 * 1024)
        return self

    async def close(self):
        if self.ws:
            await self.ws.close()

    async def send(self, method, params=None, timeout=60):
        self.seq += 1
        req_id = self.seq
        await self.ws.send(json.dumps({"id": req_id, "method": method, "params": params or {}}))
        end = time.time() + timeout
        while time.time() < end:
            raw = await asyncio.wait_for(self.ws.recv(), timeout)
            msg = json.loads(raw)
            if msg.get("id") == req_id:
                return msg
            if "method" in msg:
                self.events.append(msg)
        raise RuntimeError("timeout for " + method)

    async def evaluate(self, expr, await_promise=True, timeout=60):
        msg = await self.send("Runtime.evaluate", {
            "expression": expr, "awaitPromise": await_promise,
            "returnByValue": True, "userGesture": True,
        }, timeout)
        payload = msg.get("result", {})
        if payload.get("exceptionDetails"):
            raise RuntimeError("JS: " + json.dumps(payload["exceptionDetails"].get("text", "")) + " " +
                               json.dumps(payload["exceptionDetails"].get("exception", {}).get("description", ""))[:300])
        return payload.get("result", {}).get("value")

    def errors(self):
        out = []
        for ev in self.events:
            method = ev.get("method")
            if method == "Runtime.exceptionThrown":
                d = ev.get("params", {}).get("exceptionDetails", {})
                out.append("exception: " + str(d.get("text")) + " " + str(d.get("exception", {}).get("description", ""))[:200])
            elif method == "Runtime.consoleAPICalled":
                p = ev.get("params", {})
                if p.get("type") in ("error", "assert"):
                    args = " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", []))
                    out.append("console.error: " + args[:300])
            elif method == "Log.entryAdded":
                entry = ev.get("params", {}).get("entry", {})
                if entry.get("level") == "error":
                    out.append("log: " + str(entry.get("text"))[:300])
        return out


def targets():
    with urllib.request.urlopen("http://127.0.0.1:%d/json/list" % CDP_PORT, timeout=2) as r:
        return json.load(r)


def find_sw():
    for t in targets():
        url = t.get("url") or ""
        if t.get("type") == "service_worker" and "/background/service-worker.js" in url:
            return t["webSocketDebuggerUrl"], url.split("/")[2]
    return None, None


def wait_sw(timeout=40):
    end = time.time() + timeout
    while time.time() < end:
        ws, ext_id = find_sw()
        if ws:
            return ws, ext_id
        time.sleep(0.5)
    raise RuntimeError("service worker did not start")


def find_page(match):
    for t in targets():
        if t.get("type") == "page" and match in (t.get("url") or ""):
            return t["webSocketDebuggerUrl"]
    return None


async def main():
    if not os.path.isfile(ZIP):
        step("release zip present", False, "missing " + os.path.basename(ZIP) + " (run tools/pack.py first)")
        return
    step("release zip present", True, os.path.basename(ZIP))
    if os.path.exists(PKG):
        shutil.rmtree(PKG, ignore_errors=True)
    os.makedirs(PKG, exist_ok=True)
    with zipfile.ZipFile(ZIP) as z:
        z.extractall(PKG)
    step("package extracted", os.path.isfile(os.path.join(PKG, "manifest.json")),
         "%d files" % sum(len(f) for _, _, f in os.walk(PKG)))

    if os.path.isdir(SITE):
        shutil.rmtree(SITE, ignore_errors=True)
    os.makedirs(SITE, exist_ok=True)
    for i in range(1, 5):
        with open(os.path.join(SITE, "page%d.html" % i), "w", encoding="utf-8") as f:
            f.write("<!doctype html><meta charset=utf-8><title>P%d</title><h1>page %d</h1>" % (i, i))

    procs.append(subprocess.Popen([sys.executable, "-m", "http.server", str(HTTP_PORT), "--bind", "127.0.0.1"],
                                  cwd=SITE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    if os.path.isdir(PROFILE):
        shutil.rmtree(PROFILE, ignore_errors=True)
    procs.append(subprocess.Popen([
        EDGE, "--user-data-dir=" + PROFILE, "--load-extension=" + PKG, "--disable-extensions-except=" + PKG,
        "--remote-debugging-port=" + str(CDP_PORT), "--headless=new", "--no-first-run",
        "--no-default-browser-check", "--disable-gpu", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))

    sw_ws, ext_id = wait_sw()
    step("extension loaded", bool(ext_id), "id=" + str(ext_id))
    if not ext_id:
        return

    sw = await Cdp(sw_ws, "sw").open()
    await sw.send("Runtime.enable")
    await sw.send("Log.enable")
    time.sleep(1.5)

    version = await sw.evaluate("chrome.runtime.getManifest().version")
    step("packaged version", version == MANIFEST_VERSION, "%s (expected %s)" % (version, MANIFEST_VERSION))

    perms = await sw.evaluate("JSON.stringify(chrome.runtime.getManifest().permissions)")
    step("permissions intact", "cookies" in perms and "declarativeNetRequestWithHostAccess" in perms, perms)

    # Extension pages can send runtime messages to the service worker; the worker
    # itself cannot (Chrome does not deliver a message back to its own context).
    await sw.evaluate(
        "(async () => { const w = await chrome.windows.create({url:'chrome-extension://%s/options/index.html',"
        " type:'normal', focused:true}); return JSON.stringify({id:w.id}); })()" % ext_id)
    time.sleep(4)
    host_ws = find_page("chrome-extension://%s/options/index.html" % ext_id)
    if not host_ws:
        step("extension page reachable", False, "options page not found")
        await sw.close()
        return
    step("extension page reachable", True, "options/index.html")
    host = await Cdp(host_ws, "options").open()
    await host.send("Runtime.enable")
    time.sleep(0.8)

    await host.evaluate("""
(async () => {
  const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (resp) => r(resp)));
  for (let i = 1; i <= 4; i++) {
    await send({ type: 'miniweb-overlay-pin-current',
                 url: 'http://127.0.0.1:%d/page' + i + '.html', title: 'P' + i });
  }
  return 'ok';
})()
""" % HTTP_PORT, timeout=90)
    links = await sw.evaluate(
        "(async () => { const r = await chrome.storage.local.get(['pinnedLinksLocalBackupV1']);"
        " return JSON.stringify((r.pinnedLinksLocalBackupV1||[]).map(x=>x.title)); })()")
    step("pinned links stored", json.loads(links or "[]")[:4] == ["P1", "P2", "P3", "P4"], links)

    # --- window reuse: trigger activation twice, expect a single popup window ---
    activate = ("(async () => { return await new Promise((r) => chrome.runtime.sendMessage("
                "{ type: 'miniweb-action-open-popup-target', url: 'http://127.0.0.1:%d/page1.html' },"
                " (resp) => r(JSON.stringify(resp || {})))); })()" % HTTP_PORT)

    await host.evaluate(activate, timeout=90)
    time.sleep(3.5)
    first = await sw.evaluate(
        "(async () => { const ws = await chrome.windows.getAll({populate:true});"
        " return JSON.stringify(ws.filter(w=>w.type==='popup').map(w=>({id:w.id,"
        "tabs:(w.tabs||[]).map(t=>t.url)}))); })()")
    first_popups = json.loads(first)
    step("first activation creates one popup", len(first_popups) == 1, first)

    await host.evaluate(activate, timeout=90)
    time.sleep(3.5)
    second = await sw.evaluate(
        "(async () => { const ws = await chrome.windows.getAll({populate:true});"
        " return JSON.stringify(ws.filter(w=>w.type==='popup').map(w=>({id:w.id,"
        "tabs:(w.tabs||[]).map(t=>t.url)}))); })()")
    second_popups = json.loads(second)
    reused = (len(second_popups) == 1 and len(first_popups) == 1
              and second_popups[0]["id"] == first_popups[0]["id"])
    step("second activation reuses the popup", reused, second)

    # --- content script + drag reorder inside the packaged popup ---
    popup_url_frag = "127.0.0.1:%d/index.html" % HTTP_PORT
    popup_ws = find_page(popup_url_frag) or find_page("127.0.0.1:%d/" % HTTP_PORT)
    if not popup_ws:
        step("popup page reachable", False, "no popup target")
        await sw.close()
        return
    step("popup page reachable", True, popup_url_frag)

    popup = await Cdp(popup_ws, "popup").open()
    await popup.send("Runtime.enable")
    await popup.send("Log.enable")
    time.sleep(1.5)

    icons = await popup.evaluate(
        "JSON.stringify(Array.from(document.querySelectorAll('[data-miniweb-link-btn]'))"
        ".map(b => b.title))")
    step("icon bar rendered in package", json.loads(icons or "[]")[:4] == ["P1", "P2", "P3", "P4"], icons)

    drag = await popup.evaluate("""
(() => {
  const btns = Array.from(document.querySelectorAll('[data-miniweb-link-btn]'));
  if (btns.length < 2) { return JSON.stringify({ok:false, why:'too few icons'}); }
  const src = btns[0], dst = btns[1];
  const dt = new DataTransfer();
  dt.setData('text/plain', 'http://127.0.0.1:%d/page1.html');
  src.dispatchEvent(new DragEvent('dragstart', {bubbles:true, cancelable:true, dataTransfer:dt}));
  const r = dst.getBoundingClientRect();
  const opts = {bubbles:true, cancelable:true, dataTransfer:dt,
                clientX:r.x + r.width - 3, clientY:r.y + r.height/2};
  dst.dispatchEvent(new DragEvent('dragenter', opts));
  dst.dispatchEvent(new DragEvent('dragover', opts));
  dst.dispatchEvent(new DragEvent('drop', opts));
  src.dispatchEvent(new DragEvent('dragend', {bubbles:true, cancelable:true, dataTransfer:dt}));
  return JSON.stringify({ok:true});
})()
""" % HTTP_PORT)
    time.sleep(2.0)
    after = await popup.evaluate(
        "JSON.stringify(Array.from(document.querySelectorAll('[data-miniweb-link-btn]')).map(b => b.title))")
    after_order = json.loads(after or "[]")
    step("drag reorder in package", drag and json.loads(drag).get("ok") and after_order[:2] == ["P2", "P1"], after)

    stored = await sw.evaluate(
        "(async () => { const r = await chrome.storage.local.get(['pinnedLinksLocalBackupV1']);"
        " return JSON.stringify((r.pinnedLinksLocalBackupV1||[]).map(x=>x.title)); })()")
    stored_list = json.loads(stored or "[]")
    step("reorder persisted", len(stored_list) >= 4 and stored_list[:4] == after_order[:4], stored)

    # --- pip message accepted by the packaged content script ---
    owner_tab = await sw.evaluate("""
(async () => {
  const ws = await chrome.windows.getAll({populate:true});
  const popup = ws.find(w => w.type === 'popup');
  const tab = popup && (popup.tabs || [])[0];
  if (!tab) { return ''; }
  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'miniweb-open-pip',
      targetUrl: 'http://127.0.0.1:%d/page1.html' });
    return JSON.stringify(resp || {});
  } catch (e) { return JSON.stringify({threw: String(e && e.message || e)}); }
})()
""" % HTTP_PORT, timeout=60)
    pip_ok = bool(owner_tab) and "threw" not in owner_tab
    step("pip message handled without throwing", pip_ok, owner_tab)

    errors = sw.errors()
    step("service worker no errors", not errors, "; ".join(errors[:4]))
    popup_errors = [e for e in popup.errors() if "duplicate id" in e.lower() or "exception" in e.lower()]
    step("popup no exceptions", not popup_errors, "; ".join(popup_errors[:3]))

    await popup.close()
    await sw.close()


def wrap():
    try:
        asyncio.run(main())
    except Exception as exc:  # noqa: BLE001
        step("smoke crashed", False, repr(exc))
    finally:
        for p in reversed(procs):
            try:
                p.terminate()
            except Exception:
                pass
        time.sleep(1)
        result["passed"] = sum(1 for s in result["steps"] if s["ok"])
        result["failed"] = sum(1 for s in result["steps"] if not s["ok"])
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
        log("SUMMARY passed=%d failed=%d -> %s" % (result["passed"], result["failed"], OUT))


if __name__ == "__main__":
    wrap()
