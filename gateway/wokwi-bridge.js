// Wokwi -> gateway bridge (for demos without the real board).
// Runs inside the wokwi.com tab (started with the bookmark from http://127.0.0.1:1880/wokwi).
// It reads new lines from Wokwi's Serial Monitor and hands them to the gateway page that opened this tab;
// that page forwards them to the gateway over WebSocket, exactly like the USB serial port would,
// and sends dashboard commands back, which are typed into the Serial Monitor input.
// Browsers do not let a public site (wokwi.com) connect to localhost directly, but two windows
// can always talk with postMessage, so the gateway page acts as the relay.
(function () {
  const GW = "http://127.0.0.1:1880";
  if (window.__wokwiBridge) { window.__wokwiBridge.stop(); }

  const badge = document.createElement("div");
  badge.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:99999;padding:6px 10px;border-radius:6px;" +
    "font:12px sans-serif;color:#fff;background:#666;box-shadow:0 2px 6px rgba(0,0,0,.4);cursor:pointer";
  badge.title = "Wokwi -> gateway bridge. Click to stop.";
  document.body.appendChild(badge);
  const show = (text, color) => { badge.textContent = "Gateway bridge: " + text; badge.style.background = color; };

  let linked = false, seen = -1, sent = 0;
  const relay = () => window.opener;
  const monitor = () => document.querySelector('[class*="serial-monitor_monitorContainer"] pre');
  const input = () => document.querySelector('[class*="serial-monitor_serialMonitor"] input');

  function onMessage(e) {
    if (e.origin !== GW || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "status") {
      linked = !!e.data.ok;
      if (linked && seen < 0) { const pre = monitor(); seen = pre ? pre.textContent.length : 0; }   // skip old lines
    }
    if (e.data.type === "cmd") typeCommand(String(e.data.cmd));
  }
  window.addEventListener("message", onMessage);

  const timer = setInterval(() => {
    const r = relay();
    if (!r || r.closed) {
      linked = false;
      show("open this project from " + GW + "/wokwi", "#c62828");
      return;
    }
    r.postMessage({ type: "hello" }, GW);
    if (!linked) { show("gateway not running", "#c62828"); return; }
    const pre = monitor();
    if (!pre) { show("open the Serial Monitor", "#b26a00"); return; }
    const text = pre.textContent;
    if (text.length < seen) seen = 0;                // simulation restarted: the monitor was cleared
    const end = text.lastIndexOf("\n") + 1;          // only complete lines
    if (end > seen) {
      for (const line of text.slice(seen, end).split(/\r?\n/)) {
        const l = line.trim();
        if (l.startsWith("{")) { r.postMessage({ type: "line", line: l }, GW); sent++; }
      }
      seen = end;
    }
    show("connected, " + sent + " lines sent", "#2e7d32");
  }, 250);

  // gateway -> Serial Monitor input (a command such as "OPEN")
  function typeCommand(cmd) {
    const el = input();
    if (!el) { show("open the Serial Monitor to receive commands", "#c62828"); return; }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, cmd);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    // Wokwi sends the line on "keypress" Enter (checked on wokwi.com, Dec 2026)
    el.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", code: "Enter", keyCode: 13, which: 13, charCode: 13, bubbles: true }));
  }

  window.__wokwiBridge = {
    stop() { clearInterval(timer); window.removeEventListener("message", onMessage); badge.remove(); delete window.__wokwiBridge; }
  };
  badge.onclick = () => window.__wokwiBridge.stop();
})();
