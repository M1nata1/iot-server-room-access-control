// Rebuilds simulation/wokwi/diagram.json:
//  - an 830-point breadboard (bb1) whose rails give 5V / 3.3V / GND to all modules, as on the lab bench;
//  - 3 tactile buttons for PIN entry ("+", "OK", "CLR") plugged into the breadboard across the centre gap.
// Removes any older keypad (membrane keypad or the 16-button S1..S16 matrix).
// Usage: node build-diagram.js diagram.json
const fs = require("fs");
const file = process.argv[2];
const d = JSON.parse(fs.readFileSync(file, "utf8"));

const isOldKey = (id) => id === "keypad1" || /^s\d+$/.test(id) || /^btn_/.test(id);
const partOf = (pin) => String(pin).split(":")[0];
d.parts = d.parts.filter((p) => !isOldKey(p.id) && p.id !== "bb1");
d.connections = d.connections.filter((c) =>
  !isOldKey(partOf(c[0])) && !isOldKey(partOf(c[1])) &&
  partOf(c[0]) !== "bb1" && partOf(c[1]) !== "bb1");

// ---------- breadboard and power rails ----------
const bb = { type: "wokwi-breadboard", id: "bb1", top: 420, left: -330, attrs: {} };
d.parts.push(bb);
// tp/tn = top +/- rails (5V, GND), bp/bn = bottom +/- rails (3.3V for the RC522, GND)
const power = {
  "lcd1:VCC": "bb1:tp.20", "lcd1:GND": "bb1:tn.20",
  "servo1:V+": "bb1:tp.40", "servo1:GND": "bb1:tn.40",
  "pir1:VCC": "bb1:tp.10", "pir1:GND": "bb1:tn.10",
  "bz1:1": "bb1:tn.30", "door:1": "bb1:tn.25",
  "rfid1:3.3V": "bb1:bp.5", "rfid1:GND": "bb1:bn.5", "rfid1:RST": "bb1:bp.7"
};
d.connections = d.connections.filter((c) => !(c[0] in power));
for (const [pin, rail] of Object.entries(power)) {
  d.connections.push([pin, rail, rail.includes(":bp") ? "orange" : rail.includes("p.") ? "red" : "black", []]);
}
d.connections.push(["uno:5V", "bb1:tp.1", "red", []]);
d.connections.push(["uno:GND.2", "bb1:tn.1", "black", []]);
d.connections.push(["uno:3.3V", "bb1:bp.1", "orange", []]);
d.connections.push(["uno:GND.3", "bb1:bn.1", "black", []]);

// ---------- PIN buttons ----------
// Each 6 mm button is rotated 90 deg and straddles the centre gap:
// contact 2 (2.l / 2.r) in breadboard column c2, contact 1 (1.l / 1.r) in column c2 + 2,
// top pins in hole row "e", bottom pins in hole row "f".
// Contact 1 -> Arduino pin (INPUT_PULLUP), contact 2 -> GND (bottom "-" rail).
const PITCH = 9.6;                           // breadboard hole pitch in diagram units
const buttons = [
  { id: "btn_plus", label: "+",   color: "blue",  pin: "2", col: 24, wire: "blue" },
  { id: "btn_ok",   label: "OK",  color: "green", pin: "3", col: 30, wire: "green" },
  { id: "btn_clr",  label: "CLR", color: "red",   pin: "4", col: 36, wire: "#ff4040" }
];
for (const b of buttons) {
  const c2 = b.col, c1 = b.col + 2;
  d.parts.push({
    type: "wokwi-pushbutton-6mm", id: b.id,
    top: bb.top + 84.8, left: Math.round((bb.left + 14 + PITCH * (c2 - 1)) * 100) / 100, rotate: 90,
    attrs: { color: b.color, label: b.label, bounce: "0" }
  });
  d.connections.push([b.id + ":2.l", "bb1:" + c2 + "t.e", "", ["$bb"]]);
  d.connections.push([b.id + ":2.r", "bb1:" + c2 + "b.f", "", ["$bb"]]);
  d.connections.push([b.id + ":1.l", "bb1:" + c1 + "t.e", "", ["$bb"]]);
  d.connections.push([b.id + ":1.r", "bb1:" + c1 + "b.f", "", ["$bb"]]);
  d.connections.push(["uno:" + b.pin, "bb1:" + c1 + "t.a", b.wire, []]);
  d.connections.push(["bb1:" + c2 + "b.j", "bb1:bn." + Math.round(c2 * 50 / 63), "black", []]);
}

fs.writeFileSync(file, JSON.stringify(d, null, 2) + "\n");
console.log("parts:", d.parts.length, "connections:", d.connections.length);
