// Generates flows.json for the door gateway. Run: node build-flow.js <outFile>
const fs = require("fs");
const out = process.argv[2] || "flows.json";

const T = "tab_gw";       // main tab
const nodes = [];
const add = (n) => { nodes.push(n); return n.id; };

// ---------------- Tab ----------------
add({ id: T, type: "tab", label: "Door gateway", disabled: false,
  info: "Server room access control gateway.\nSerial (Arduino) -> MQTT (Aedes broker) -> SQLite log -> Dashboard 2.0 -> Telegram.\nDownlink: dashboard -> MQTT cmd topic -> Serial." });

// ---------------- Config nodes ----------------
add({ id: "broker", type: "aedes broker", z: T, name: "MQTT broker (Aedes)", mqtt_port: 1883,
  mqtt_ws_bind: "port", mqtt_ws_port: null, mqtt_ws_path: "", cert: "", key: "", ca: "", certname: "", keyname: "", caname: "",
  persistence_bind: "memory", dburl: "", persist_to_file: false, usetls: false,
  x: 160, y: 40, wires: [[], []],
  credentials: { username: "${MQTT_USER}", password: "${MQTT_PASS}" } });

add({ id: "mqttcfg", type: "mqtt-broker", name: "local broker", broker: "127.0.0.1", port: 1883, clientid: "",
  autoConnect: true, usetls: false, verifyservercert: false, compatmode: false, protocolVersion: 4, keepalive: 60,
  cleansession: true, autoUnsubscribe: true,
  birthTopic: "", birthQos: "0", birthRetain: "false", birthPayload: "", birthMsg: {},
  closeTopic: "", closeQos: "0", closeRetain: "false", closePayload: "", closeMsg: {},
  willTopic: "", willQos: "0", willRetain: "false", willPayload: "", willMsg: {}, userProps: "", sessionExpiry: 0,
  credentials: { user: "${MQTT_USER}", password: "${MQTT_PASS}" } });

add({ id: "serialcfg", type: "serial-port", name: "Arduino", serialport: "${SERIAL_PORT}", serialbaud: "${SERIAL_BAUD}",
  databits: 8, parity: "none", stopbits: 1, waitfor: "", dtr: "none", rts: "none", cts: "none", dsr: "none",
  newline: "\\n", bin: "false", out: "char", addchar: "\\n", responsetimeout: 10000 });

add({ id: "dbcfg", type: "sqlitedb", db: "access_log.db", mode: "RWC" });

// Dashboard 2.0
add({ id: "ui_base", type: "ui-base", name: "Access Control", path: "/dashboard", appIcon: "", includeClientData: true,
  acceptsClientConfig: ["ui-notification", "ui-control"], showPathInSidebar: false, headerContent: "page",
  navigationStyle: "default", titleBarStyle: "default", showReconnectNotification: true, notificationDisplayTime: 1,
  showDisconnectNotification: true, allowInstall: false });
add({ id: "ui_theme", type: "ui-theme", name: "Default",
  colors: { surface: "#1f2937", primary: "#0d74ce", bgPage: "#f3f4f6", groupBg: "#ffffff", groupOutline: "#d9d9e0" },
  sizes: { density: "default", pagePadding: "12px", groupGap: "12px", groupBorderRadius: "6px", widgetGap: "12px" } });
add({ id: "ui_page", type: "ui-page", name: "Server room", ui: "ui_base", path: "/", icon: "shield-lock", layout: "grid",
  theme: "ui_theme",
  breakpoints: [{ name: "Default", px: 0, cols: 3 }, { name: "Tablet", px: 576, cols: 6 }, { name: "Small Desktop", px: 768, cols: 9 }, { name: "Desktop", px: 1024, cols: 12 }],
  tabs: [], untabbedGroups: "tabs", order: 1, className: "", visible: "true", disabled: "false" });
const group = (id, name, width, order) => add({ id, type: "ui-group", name, page: "ui_page", width, height: 1, order,
  showTitle: true, className: "", visible: "true", disabled: "false", groupType: "default", keepLoaded: false, tab: "" });
group("g_status", "Door status", 4, 1);
group("g_ctrl", "Remote control", 4, 2);
group("g_today", "Today", 4, 3);
group("g_cards", "Cards: add / block / delete", 4, 4);
group("g_cardlist", "Registered cards (stored on the controller)", 8, 5);
group("g_log", "Access log (last 50)", 12, 6);

// ---------------- Helpers ----------------
const fn = (id, name, code, x, y, wires, outputs = 1, extra = {}) => add(Object.assign({
  id, type: "function", z: T, name, func: code, outputs, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
  x, y, wires }, extra));
const comment = (id, name, x, y, info = "") => add({ id, type: "comment", z: T, name, info, x, y, wires: [] });
const uiText = (id, group, label, order, x, y) => add({ id, type: "ui-text", z: T, group, order, width: 0, height: 0,
  name: "", label, format: "{{msg.payload}}", layout: "row-spread", style: false, font: "Helvetica", fontSize: 16,
  color: "#717171", wrapText: false, className: "", value: "payload", valueType: "msg", x, y, wires: [] });
const uiButton = (id, group, label, payload, order, x, y, wires, color = "") => add({ id, type: "ui-button", z: T, group,
  name: "", label, order, width: 0, height: 0, emulateClick: false, tooltip: "", color: "", bgcolor: color, className: "",
  icon: "", iconPosition: "left", payload, payloadType: "str", topic: "topic", topicType: "msg", buttonColor: color,
  textColor: "", iconColor: "", enableClick: true, enablePointerdown: false, pointerdownPayload: "",
  pointerdownPayloadType: "str", enablePointerup: false, pointerupPayload: "", pointerupPayloadType: "str", x, y, wires });

// =====================================================================
// 1. UPLINK: device -> gateway -> MQTT
// =====================================================================
comment("c1", "1. Uplink: Arduino (Serial) -> parse -> MQTT publish", 230, 100,
  "Each line from the Arduino is one JSON object. The gateway validates it, adds a real timestamp and publishes it to MQTT:\n- access/serverroom/<dev>/event  (QoS 1)\n- access/serverroom/<dev>/alarm  (QoS 1)\n- access/serverroom/<dev>/status (QoS 1, retained)");

add({ id: "serialIn", type: "serial in", z: T, name: "Arduino USB / HC-06", serial: "serialcfg", x: 160, y: 140, wires: [["parse"]] });

// Wokwi simulator instead of the board: the page /wokwi relays the Serial Monitor lines of the wokwi.com tab
// here over WebSocket, and commands go back the same way.
add({ id: "wsWokwi", type: "websocket-listener", path: "/ws/wokwi", wholemsg: "false" });
add({ id: "wsIn", type: "websocket in", z: T, name: "Wokwi simulator (bridge)", server: "wsWokwi", client: "",
  x: 160, y: 180, wires: [["wokwiSrc"]] });
fn("wokwiSrc", "mark source", "msg.src = 'wokwi';\nreturn msg;", 340, 180, [["parse"]]);
{
  const path = require("path");
  const bridge = fs.readFileSync(path.join(__dirname, "..", "wokwi-bridge.js"), "utf8");
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // This page is the relay: it opens the Wokwi project, receives Serial lines from that tab with postMessage
  // and forwards them to the gateway over WebSocket; commands from the gateway go back the same way.
  const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Wokwi bridge</title>
<style>body{font:15px/1.5 sans-serif;max-width:780px;margin:24px auto;padding:0 16px;color:#222}
a.bm{display:inline-block;padding:6px 12px;background:#2e7d32;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold}
button{padding:6px 12px;font-size:14px}input{width:430px;padding:5px;font-size:14px}
.box{background:#f3f4f6;border-radius:6px;padding:10px 14px;margin:12px 0}.ok{color:#2e7d32}.bad{color:#c62828}
textarea{width:100%;height:120px;font:12px monospace}code{background:#eee;padding:1px 4px}</style></head><body>
<h2>Wokwi &rarr; gateway bridge</h2>
<p>Sends the Wokwi simulation's Serial output to this gateway, as if the board were on USB: events and alarms appear on the
<a href="/dashboard" target="_blank">dashboard</a> and in Telegram, and dashboard commands reach the simulated board.
<b>Keep this page open</b> while the bridge is in use.</p>
<div class="box">Gateway: <b id="gw">connecting...</b> &nbsp; Wokwi tab: <b id="tab" class="bad">not connected</b>
&nbsp; Lines: <b id="n">0</b> &nbsp; Commands: <b id="c">0</b></div>
<ol>
<li>Once: drag this button to the bookmarks bar (Ctrl+Shift+B shows the bar): <a class="bm" href="javascript:${encodeURIComponent(bridge)}">Wokwi &rarr; gateway</a></li>
<li>Wokwi project link: <input id="url" placeholder="https://wokwi.com/projects/..."> <button id="open">Open Wokwi</button><br>
The project has to be opened with this button, so that the Wokwi tab can talk to this page.</li>
<li>In the Wokwi tab start the simulation, then click the bookmark. The badge <b>Gateway bridge: connected</b> appears in the bottom-right corner.
After reloading the Wokwi tab click the bookmark again.</li>
</ol>
<p>Without a bookmark: in the Wokwi tab press F12 &rarr; Console, paste the script below and press Enter
(Chrome asks to type <code>allow pasting</code> the first time).</p>
<textarea readonly>${esc(bridge)}</textarea>
<script>
const WOKWI = 'https://wokwi.com';
let ws = null, tab = null, lines = 0, cmds = 0, lastHello = 0;
const $ = (id) => document.getElementById(id);
const tell = (m) => { if (tab && !tab.closed) tab.postMessage(m, WOKWI); };
const gwOk = () => !!ws && ws.readyState === 1;
$('url').value = localStorage.getItem('wokwiUrl') || '';
$('open').onclick = () => {
  const u = $('url').value.trim();
  if (u.indexOf(WOKWI + '/projects/') !== 0) { alert('Paste the link of your Wokwi project, e.g. https://wokwi.com/projects/123456'); return; }
  localStorage.setItem('wokwiUrl', u);
  tab = window.open(u, 'wokwi-sim');
};
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/wokwi');
  ws.onopen = () => { $('gw').textContent = 'connected'; $('gw').className = 'ok'; tell({ type: 'status', ok: true }); };
  ws.onclose = () => { $('gw').textContent = 'not running, retrying'; $('gw').className = 'bad'; tell({ type: 'status', ok: false }); setTimeout(connect, 3000); };
  ws.onmessage = (e) => { cmds++; $('c').textContent = cmds; tell({ type: 'cmd', cmd: String(e.data) }); };
}
window.addEventListener('message', (e) => {
  if (e.origin !== WOKWI || !e.data || typeof e.data !== 'object') return;   // only the Wokwi tab
  tab = e.source;
  if (e.data.type === 'hello') { lastHello = Date.now(); tell({ type: 'status', ok: gwOk() }); }
  if (e.data.type === 'line' && gwOk() && typeof e.data.line === 'string' && e.data.line.length < 512) {
    ws.send(e.data.line); lines++; $('n').textContent = lines;
  }
});
setInterval(() => {
  const on = Date.now() - lastHello < 2000;
  $('tab').textContent = on ? 'connected' : 'not connected'; $('tab').className = on ? 'ok' : 'bad';
}, 500);
connect();
</script>
<p>The gateway, this page and Wokwi must be in one browser on the same PC. A real board on the COM port keeps working at the same time.</p>
</body></html>`;
  add({ id: "httpWokwi", type: "http in", z: T, name: "", url: "/wokwi", method: "get", upload: false, swaggerDoc: "",
    x: 140, y: 220, wires: [["pageWokwi"]] });
  add({ id: "pageWokwi", type: "template", z: T, name: "bridge page (relay)", field: "payload", fieldType: "msg", format: "html",
    syntax: "plain", template: page, output: "str", x: 330, y: 220, wires: [["respWokwi"]] });
  add({ id: "respWokwi", type: "http response", z: T, name: "", statusCode: "", headers: { "content-type": "text/html; charset=utf-8" },
    x: 520, y: 220, wires: [] });
}

const tests = [
  ["boot", '{"dev":"door1","ev":"boot","fails":0,"t":1169}'],
  ["status idle", '{"dev":"door1","ev":"status","state":"idle","lock":"locked","door":"closed","fails":0,"t":1247}'],
  ["card + PIN ok", '{"dev":"door1","ev":"access_granted","uid":"01:02:03:04","user":"Admin","reason":"rfid+pin","fails":0,"t":57307}'],
  ["door opened", '{"dev":"door1","ev":"door_opened","fails":0,"t":58100}'],
  ["door closed", '{"dev":"door1","ev":"door_closed","fails":0,"t":61200}'],
  ["unknown card", '{"dev":"door1","ev":"access_denied","uid":"55:66:77:88","reason":"unknown_card","fails":1,"t":68284}'],
  ["wrong PIN", '{"dev":"door1","ev":"access_denied","uid":"11:22:33:44","user":"Engineer","reason":"wrong_pin","fails":2,"t":71207}'],
  ["ALARM forced entry", '{"dev":"door1","ev":"alarm","reason":"forced_entry","fails":0,"t":102033}'],
  ["ALARM 3 failures", '{"dev":"door1","ev":"alarm","reason":"too_many_failures","fails":3,"t":75364}'],
];
comment("c_test", "Test events (no hardware needed)", 170, 320);
tests.forEach(([name, payload], i) => add({ id: "test" + i, type: "inject", z: T, name: "TEST: " + name,
  props: [{ p: "payload" }, { p: "src", v: "test", vt: "str" }], repeat: "", crontab: "", once: false, onceDelay: 0.1,
  topic: "", payload, payloadType: "str", x: 180, y: 360 + i * 40, wires: [["parse"]] }));
// the card list arrives as several lines, so this test goes through a small function
add({ id: "test9", type: "inject", z: T, name: "TEST: card list", props: [{ p: "payload" }], repeat: "", crontab: "",
  once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x: 170, y: 360 + tests.length * 40,
  wires: [["testCards"]] });
fn("testCards", "fake card list", `
const cards = [['01:02:03:04','Admin','active'], ['11:22:33:44','Engineer','active'],
               ['AA:BB:CC:DD','ExStaff','blocked'], ['C0:FF:EE:99','Tech','active']];
const line = (o) => ({ src: 'test', payload: JSON.stringify(Object.assign({ dev: 'door1', fails: 0, t: 0 }, o)) });
return [[ line({ ev: 'card_list_begin' }),
          ...cards.map(c => line({ ev: 'card_info', uid: c[0], user: c[1], reason: c[2] })),
          line({ ev: 'card_list_end', reason: cards.length + '/20' }) ]];`, 360, 360 + tests.length * 40, [["parse"]]);

fn("parse", "Parse + validate + timestamp", `
// One line = one JSON object from the edge device
let line = msg.payload;
if (Buffer.isBuffer(line)) line = line.toString();
if (typeof line === 'string') {
    line = line.trim();
    if (!line) return null;
    try { line = JSON.parse(line); }
    catch (e) { node.warn('Not JSON, ignored: ' + line); return null; }
}
const ev = line;
if (!ev || typeof ev !== 'object' || !ev.dev || !ev.ev) {
    node.warn('Missing "dev" or "ev" field, ignored');
    return null;
}
// sanitize the device id (used in the MQTT topic)
ev.dev = String(ev.dev).replace(/[^A-Za-z0-9_-]/g, '');
ev.ts = new Date().toISOString();         // real time added at the gateway (fog)
ev.src = msg.src || 'serial';

flow.set('lastSeen', Date.now());

const kind = ev.ev === 'status' ? 'status' : (ev.ev === 'alarm' ? 'alarm' : 'event');
msg.topic = 'access/serverroom/' + ev.dev + '/' + kind;
msg.payload = ev;
msg.qos = 1;
msg.retain = (kind === 'status');
node.status({ fill: kind === 'alarm' ? 'red' : 'green', shape: 'dot', text: ev.ev + ' @ ' + new Date().toLocaleTimeString() });
return msg;`, 480, 140, [["mqttOutUp"]]);

add({ id: "mqttOutUp", type: "mqtt out", z: T, name: "publish event", topic: "", qos: "", retain: "", respTopic: "",
  contentType: "", userProps: "", correl: "", expiry: "", broker: "mqttcfg", x: 720, y: 140, wires: [] });

// Watchdog: device offline detection
comment("c_wd", "Watchdog: no data from device -> device_offline alarm", 570, 220);
add({ id: "wdTick", type: "inject", z: T, name: "every 10 s", props: [{ p: "payload" }], repeat: "10", crontab: "",
  once: true, onceDelay: "1", topic: "", payload: "", payloadType: "date", x: 450, y: 260, wires: [["wd"]] });
fn("wd", "Check last seen", `
const timeoutMs = Number(env.get('DEVICE_TIMEOUT_S') || 45) * 1000;
let last = flow.get('lastSeen');
if (!last) { flow.set('lastSeen', Date.now()); return null; }
const offline = (Date.now() - last) > timeoutMs;
const was = flow.get('offline') || false;
node.status({ fill: offline ? 'red' : 'green', shape: 'ring', text: offline ? 'device offline' : 'device online' });
if (offline === was) return null;
flow.set('offline', offline);
msg.topic = 'access/serverroom/door1/' + (offline ? 'alarm' : 'event');
msg.payload = { dev: 'door1', ev: offline ? 'alarm' : 'device_online',
                reason: offline ? 'device_offline' : 'link_restored',
                ts: new Date().toISOString(), src: 'gateway' };
msg.qos = 1; msg.retain = false;
return msg;`, 630, 260, [["mqttOutUp"]]);

// =====================================================================
// 2. APPLICATION: MQTT subscribe -> log / dashboard / alerts
// =====================================================================
comment("c2", "2. Application: MQTT subscribe -> SQLite log, dashboard, alerts", 280, 640);
add({ id: "mqttInAll", type: "mqtt in", z: T, name: "access/serverroom/+/+", topic: "access/serverroom/+/+", qos: "1",
  datatype: "json", broker: "mqttcfg", nl: false, rap: true, rh: 0, inputs: 0, x: 170, y: 700, wires: [["route"]] });

fn("route", "Route by topic", `
const kind = msg.topic.split('/').pop();
const ev = (msg.payload && msg.payload.ev) || '';
if (kind === 'status') return [null, null, msg, null];
if (kind === 'alarm')  return [msg, msg, null, null];
// the card list is shown in its own table, not written to the access log
if (/^card_(list_begin|info|list_end)$/.test(ev)) return [null, null, null, msg];
if (kind === 'event' || kind === 'cmdlog') {
    const cardEv = /^(card_added|card_removed|card_blocked|card_unblocked|enroll_started|enroll_cancelled|cmd_rejected)$/.test(ev);
    return [msg, null, null, cardEv ? msg : null];
}
return null;`, 400, 700, [["toSql"], ["alarmText"], ["statusUi"], ["cardsUi"]], 4,
  { outputLabels: ["log (events + alarms)", "alarm", "status", "card list / card events"] });

// --- Card list table + short info messages for card operations ---
fn("cardsUi", "Card list -> table", `
const e = msg.payload || {};
if (e.ev === 'card_list_begin') { context.set('rows', []); return null; }
if (e.ev === 'card_info') {
    const rows = context.get('rows') || [];
    rows.push({ UID: e.uid, Name: e.user, State: e.reason });
    context.set('rows', rows);
    return null;
}
if (e.ev === 'card_list_end') {
    const rows = context.get('rows') || [];
    node.status({ fill: 'green', shape: 'dot', text: rows.length + ' cards (' + e.reason + ')' });
    return [{ payload: rows }, null];
}
const texts = {
    card_added:       'Card added: ' + e.user + ' (' + e.uid + ')',
    card_removed:     'Card deleted: ' + e.user + ' (' + e.uid + ')',
    card_blocked:     'Card blocked: ' + e.user + ' (' + e.uid + ')',
    card_unblocked:   'Card unblocked: ' + e.user + ' (' + e.uid + ')',
    enroll_started:   'Tap the new card for ' + e.user + ' on the reader (30 s)',
    enroll_cancelled: 'Card registration cancelled (' + e.reason + ')',
    cmd_rejected:     'Controller rejected the command: ' + e.reason + (e.uid ? ' (' + e.uid + ')' : '')
};
return [null, { payload: texts[e.ev] || e.ev }];`, 640, 740, [["uiCards"], ["uiInfo"]], 2);
add({ id: "uiCards", type: "ui-table", z: T, group: "g_cardlist", name: "", label: "", order: 1, width: 0, height: 0, maxrows: 0,
  passthru: false, autocols: true, showSearch: false, deselect: true, selectionType: "none", columns: [],
  mobileBreakpoint: "sm", mobileBreakpointType: "defaults", action: "replace", className: "", x: 870, y: 730, wires: [] });
add({ id: "uiInfo", type: "ui-notification", z: T, ui: "ui_base", position: "top right", colorDefault: false, color: "#0d74ce",
  displayTime: "6", showCountdown: true, outputs: 1, allowDismiss: true, dismissText: "Close", allowConfirm: false,
  confirmText: "Confirm", showInput: false, inputType: "text", inputLabel: "", raw: false, className: "", name: "info popup",
  x: 870, y: 770, wires: [[]] });

// --- SQLite log ---
add({ id: "dbInitInject", type: "inject", z: T, name: "create table on start", props: [{ p: "topic", vt: "str" }],
  repeat: "", crontab: "", once: true, onceDelay: "0.5",
  topic: "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, dev TEXT, ev TEXT NOT NULL, uid TEXT, user TEXT, reason TEXT, fails INTEGER, uptime_ms INTEGER, src TEXT, raw TEXT)",
  payload: "", payloadType: "str", x: 190, y: 800, wires: [["dbInit"]] });
add({ id: "dbInit", type: "sqlite", z: T, mydb: "dbcfg", sqlquery: "msg.topic", sql: "", name: "init DB", x: 400, y: 800, wires: [["refresh"]] });

fn("toSql", "Event -> SQL params", `
const e = msg.payload || {};
msg.params = {
    $ts: e.ts || new Date().toISOString(),
    $dev: e.dev || null,
    $ev: e.ev,
    $uid: e.uid || null,
    $user: e.user || null,
    $reason: e.reason || null,
    $fails: (e.fails !== undefined) ? e.fails : null,
    $uptime: (e.t !== undefined) ? e.t : null,
    $src: e.src || null,
    $raw: JSON.stringify(e)
};
return msg;`, 640, 700, [["dbInsert"]]);
add({ id: "dbInsert", type: "sqlite", z: T, mydb: "dbcfg", sqlquery: "prepared",
  sql: "INSERT INTO events (ts, dev, ev, uid, user, reason, fails, uptime_ms, src, raw) VALUES ($ts, $dev, $ev, $uid, $user, $reason, $fails, $uptime, $src, $raw)",
  name: "insert event", x: 850, y: 700, wires: [["refresh"]] });

add({ id: "refresh", type: "link out", z: T, name: "refresh views", mode: "link", links: ["refreshIn"], x: 985, y: 700, wires: [] });
add({ id: "refreshIn", type: "link in", z: T, name: "refresh views", links: ["refresh"], x: 165, y: 880, wires: [["qLog", "qToday"]] });

add({ id: "qLog", type: "sqlite", z: T, mydb: "dbcfg", sqlquery: "fixed",
  sql: "SELECT ts, ev, user, uid, reason, src FROM events ORDER BY id DESC LIMIT 50", name: "last 50", x: 330, y: 880, wires: [["fmtLog"]] });
fn("fmtLog", "Format table", `
msg.payload = (msg.payload || []).map(r => ({
    Time: new Date(r.ts).toLocaleString('en-GB'),
    Event: r.ev,
    User: r.user || '',
    UID: r.uid || '',
    Details: r.reason || '',
    Source: r.src || ''
}));
return msg;`, 520, 880, [["uiTable"]]);
add({ id: "uiTable", type: "ui-table", z: T, group: "g_log", name: "", label: "", order: 1, width: 0, height: 0, maxrows: 0,
  passthru: false, autocols: true, showSearch: true, deselect: true, selectionType: "none", columns: [],
  mobileBreakpoint: "sm", mobileBreakpointType: "defaults", action: "replace", className: "", x: 700, y: 880, wires: [] });

add({ id: "qToday", type: "sqlite", z: T, mydb: "dbcfg", sqlquery: "fixed",
  sql: "SELECT SUM(ev='access_granted') AS granted, SUM(ev='access_denied') AS denied, SUM(ev='alarm') AS alarms, COUNT(*) AS total FROM events WHERE date(ts,'localtime') = date('now','localtime')",
  name: "today stats", x: 340, y: 940, wires: [["fmtToday"]] });
fn("fmtToday", "Stats -> widgets", `
const r = (msg.payload && msg.payload[0]) || {};
return [
    { payload: r.granted || 0 },
    { payload: r.denied || 0 },
    { payload: r.alarms || 0 }
];`, 530, 940, [["tGranted"], ["tDenied"], ["tAlarms"]], 3);
uiText("tGranted", "g_today", "Access granted", 1, 740, 920);
uiText("tDenied", "g_today", "Access denied", 2, 740, 960);
uiText("tAlarms", "g_today", "Alarms", 3, 730, 1000);

// --- Status widgets ---
fn("statusUi", "Status -> widgets", `
const s = msg.payload || {};
return [
    { payload: s.door === 'open' ? 'OPEN' : 'closed' },
    { payload: s.lock === 'unlocked' ? 'UNLOCKED' : 'locked' },
    { payload: s.state || '?' },
    { payload: new Date(s.ts || Date.now()).toLocaleTimeString('en-GB') }
];`, 640, 780, [["tDoor"], ["tLock"], ["tState"], ["tSeen"]], 4);
uiText("tDoor", "g_status", "Door", 1, 850, 760);
uiText("tLock", "g_status", "Lock", 2, 850, 800);
uiText("tState", "g_status", "Controller state", 3, 870, 840);
uiText("tSeen", "g_status", "Last status", 4, 860, 880);

// --- Alarms: dashboard notification + Telegram ---
fn("alarmText", "Alarm text", `
const e = msg.payload || {};
const reasons = {
    forced_entry: 'Door opened without authorization (forced entry)',
    too_many_failures: 'Too many failed attempts - reader locked',
    door_held_open: 'Door held open too long',
    motion_without_access: 'Motion in the room without valid access',
    device_offline: 'Door controller is offline (no data)'
};
const text = 'ALARM [' + (e.dev || '?') + ']: ' + (reasons[e.reason] || e.reason || 'unknown') +
             (e.uid ? ' (card ' + e.uid + ')' : '') + ' at ' + new Date(e.ts || Date.now()).toLocaleString('en-GB');
return [{ payload: text }, { payload: text }];`, 640, 640, [["uiNotify"], ["tgBuild"]], 2);
add({ id: "uiNotify", type: "ui-notification", z: T, ui: "ui_base", position: "top right", colorDefault: false, color: "#d32f2f",
  displayTime: "10", showCountdown: true, outputs: 1, allowDismiss: true, dismissText: "Close", allowConfirm: false,
  confirmText: "Confirm", showInput: false, inputType: "text", inputLabel: "", raw: false, className: "", name: "alarm popup",
  x: 870, y: 620, wires: [[]] });
fn("tgBuild", "Telegram request", `
const token = env.get('TELEGRAM_TOKEN');
const chat = env.get('TELEGRAM_CHAT_ID');
if (!token || !chat) { node.status({ fill: 'grey', shape: 'ring', text: 'Telegram not configured' }); return null; }
msg.method = 'POST';
msg.url = 'https://api.telegram.org/bot' + token + '/sendMessage';
msg.headers = { 'content-type': 'application/json' };
msg.payload = { chat_id: chat, text: msg.payload };
node.status({ fill: 'blue', shape: 'dot', text: 'sent ' + new Date().toLocaleTimeString() });
return msg;`, 860, 660, [["tgSend"]]);
add({ id: "tgSend", type: "http request", z: T, name: "Telegram Bot API (HTTPS)", method: "use", ret: "obj", paytoqs: "ignore",
  url: "", tls: "", persist: false, proxy: "", insecureHTTPParser: false, authType: "", senderr: false, headers: [],
  x: 1080, y: 660, wires: [["tgResult"]] });
add({ id: "tgResult", type: "debug", z: T, name: "Telegram result", active: true, tosidebar: true, console: false,
  tostatus: false, complete: "payload.ok", targetType: "msg", statusVal: "", statusType: "auto", x: 1290, y: 660, wires: [] });

// =====================================================================
// 3. DOWNLINK: dashboard -> MQTT cmd -> Serial
// =====================================================================
comment("c3", "3. Downlink: dashboard buttons -> MQTT cmd topic -> Arduino", 270, 1080);
uiButton("bOpen", "g_ctrl", "Open door", "OPEN", 1, 150, 1120, [["cmdBuild"]], "#2e7d32");
uiButton("bLock", "g_ctrl", "Lock now", "LOCK", 2, 150, 1160, [["cmdBuild"]], "#c62828");
uiButton("bStatus", "g_ctrl", "Request status", "STATUS", 3, 160, 1200, [["cmdBuild"]]);
const textInput = (id, group, label, order, topic, mode, icon, y) => add({ id, type: "ui-text-input", z: T, group, name: "",
  label, order, width: 0, height: 0, topic, topicType: "str", mode, tooltip: "", delay: 300, passthru: true,
  sendOnDelay: true, sendOnBlur: true, sendOnEnter: true, className: "", clearable: true, sendOnClear: true,
  icon, iconPosition: "left", iconInnerPosition: "inside", x: 180, y, wires: [["cmdBuild"]] });
// Cards group: the fields are remembered by "Build command" and used by the buttons below
textInput("nameInput", "g_cards", "Name (latin, up to 10 chars)", 1, "name", "text", "account", 1240);
textInput("pinInput", "g_cards", "PIN (4 digits)", 2, "pin", "password", "lock", 1280);
uiButton("bEnroll", "g_cards", "Register next tapped card", "ENROLL", 3, 170, 1320, [["cmdBuild"]], "#2e7d32");
textInput("uidInput", "g_cards", "Card UID (e.g. 01:02:03:04)", 4, "uid", "text", "card-account-details", 1360);
uiButton("bAdd", "g_cards", "Add card by UID", "ADD", 5, 150, 1400, [["cmdBuild"]]);
uiButton("bBlock", "g_cards", "Block card", "BLOCK", 6, 150, 1440, [["cmdBuild"]], "#ef6c00");
uiButton("bUnblock", "g_cards", "Unblock card", "UNBLOCK", 7, 160, 1480, [["cmdBuild"]]);
uiButton("bDel", "g_cards", "Delete card", "DEL", 8, 150, 1520, [["cmdBuild"]], "#c62828");
uiButton("bList", "g_cards", "Refresh card list", "LIST", 9, 160, 1560, [["cmdBuild"]]);

fn("cmdBuild", "Build command", `
// text fields only remember their value
if (msg.topic === 'uid')  { flow.set('uid',  String(msg.payload || '').trim().toUpperCase()); return null; }
if (msg.topic === 'name') { flow.set('name', String(msg.payload || '').trim()); return null; }
if (msg.topic === 'pin')  { flow.set('pin',  String(msg.payload || '').trim()); return null; }

const cmd = String(msg.payload || '').toUpperCase();
const uid = flow.get('uid') || '', name = flow.get('name') || '', pin = flow.get('pin') || '';
const uidOk  = /^([0-9A-F]{2}:){3,6}[0-9A-F]{2}$/.test(uid);
const nameOk = /^[A-Za-z0-9_-]{1,10}$/.test(name);
const pinOk  = /^[0-9]{4}$/.test(pin);
const fail = (t) => { node.warn(t); return [null, { payload: t }]; };

let text = cmd;
if (['BLOCK', 'UNBLOCK', 'DEL', 'ADD'].includes(cmd) && !uidOk) return fail('Enter a valid card UID first (e.g. 01:02:03:04)');
if (['ADD', 'ENROLL'].includes(cmd) && !nameOk) return fail('Enter a name: latin letters / digits, up to 10 characters');
if (['ADD', 'ENROLL'].includes(cmd) && !pinOk)  return fail('Enter a PIN of exactly 4 digits');
if (['BLOCK', 'UNBLOCK', 'DEL'].includes(cmd)) text = cmd + ' ' + uid;
if (cmd === 'ADD')    text = 'ADD ' + uid + ' ' + name + ' ' + pin;
if (cmd === 'ENROLL') text = 'ENROLL ' + name + ' ' + pin;

// the PIN never goes to the log
const logText = text.replace(/ [0-9]{4}$/, (cmd === 'ADD' || cmd === 'ENROLL') ? ' ****' : '$&');
const out = { topic: 'access/serverroom/door1/cmd', qos: 1, retain: false,
              payload: { cmd: text, src: 'dashboard', ts: new Date().toISOString() } };
const log = { topic: 'access/serverroom/door1/cmdlog', qos: 1, retain: false,
              payload: { dev: 'door1', ev: 'command_sent', reason: logText, src: 'dashboard', ts: new Date().toISOString() } };
return [[out, log], null];`, 400, 1200, [["mqttOutCmd"], ["uiNotify"]], 2);
add({ id: "mqttOutCmd", type: "mqtt out", z: T, name: "publish cmd", topic: "", qos: "", retain: "", respTopic: "",
  contentType: "", userProps: "", correl: "", expiry: "", broker: "mqttcfg", x: 620, y: 1200, wires: [] });

add({ id: "mqttInCmd", type: "mqtt in", z: T, name: "access/serverroom/door1/cmd", topic: "access/serverroom/door1/cmd",
  qos: "1", datatype: "json", broker: "mqttcfg", nl: false, rap: true, rh: 0, inputs: 0, x: 190, y: 1640, wires: [["cmdCheck"]] });
fn("cmdCheck", "Whitelist command", `
// MQTT payload: {"cmd":"OPEN"} -> plain text line for the Arduino
const p = msg.payload;
const raw = String((p && typeof p === 'object') ? p.cmd : p || '').trim();
const parts = raw.split(' ');
parts[0] = parts[0].toUpperCase();              // command word: any case
if (/^(BLOCK|UNBLOCK|DEL|ADD)$/.test(parts[0]) && parts[1]) parts[1] = parts[1].toUpperCase();   // UID
const c = parts.join(' ');
const UID = '([0-9A-F]{2}:){3,6}[0-9A-F]{2}', NAME = '[A-Za-z0-9_-]{1,10}', PIN = '[0-9]{4}';
const allowed = [
    '^(OPEN|LOCK|STATUS|LIST)$',
    '^(BLOCK|UNBLOCK|DEL) ' + UID + '$',
    '^ADD ' + UID + ' ' + NAME + ' ' + PIN + '$',
    '^ENROLL ' + NAME + ' ' + PIN + '$'
];
if (!allowed.some(r => new RegExp(r).test(c))) { node.warn('Rejected command: ' + c.replace(/ [0-9]{4}$/, ' ****')); return null; }
msg.payload = c;                                // serial node appends "\\n"
node.status({ fill: 'blue', shape: 'dot', text: c.replace(/ [0-9]{4}$/, ' ****') });
return msg;`, 430, 1640, [["serialOut", "wsOut"]]);
add({ id: "serialOut", type: "serial out", z: T, name: "to Arduino", serial: "serialcfg", x: 640, y: 1640, wires: [] });
add({ id: "wsOut", type: "websocket out", z: T, name: "to Wokwi (bridge)", server: "wsWokwi", client: "", x: 660, y: 1680, wires: [] });

fs.writeFileSync(out, JSON.stringify(nodes, null, 2) + "\n");
console.log("wrote " + nodes.length + " nodes to " + out);
