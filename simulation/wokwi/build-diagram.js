// Rebuilds simulation/wokwi/diagram.json: the membrane keypad is replaced by a
// 4x4 matrix of 16 tactile 6 mm buttons labelled S1..S16 (like the lab module),
// and power for all modules goes through an 830-point breadboard.
const fs = require("fs");
const file = process.argv[2];
const d = JSON.parse(fs.readFileSync(file, "utf8"));

d.parts = d.parts.filter((p) => p.type !== "wokwi-membrane-keypad");
d.connections = d.connections.filter((c) => !String(c[0]).startsWith("keypad1:") && !String(c[1]).startsWith("keypad1:"));
d.parts = d.parts.filter((p) => !/^s\d+$/.test(p.id));
d.connections = d.connections.filter((c) => !/^s\d+:/.test(c[0]) && !/^s\d+:/.test(c[1]));

const rowPins = ["8", "7", "6", "5"];        // R1..R4
const colPins = ["4", "3", "2", "A0"];       // C1..C4
// keyboard shortcut for each button (meaning in the firmware in comments)
const keys = [
  ["1", "2", "3", "A"],
  ["4", "5", "6", "B"],
  ["7", "8", "9", "C"],
  ["Backspace", "0", "Enter", "D"]           // S13 = '*' (clear), S15 = '#' (confirm)
];
const left0 = 420, top0 = -150, dx = 62, dy = 72;
const rowColor = ["#ff8c00", "#ffa500", "#ff7f50", "#ff6347"];
const colColor = ["#8a2be2", "#9932cc", "#ba55d3", "#9370db"];

for (let r = 0; r < 4; r++) {
  for (let c = 0; c < 4; c++) {
    const n = r * 4 + c + 1;
    d.parts.push({
      type: "wokwi-pushbutton-6mm", id: "s" + n, top: top0 + r * dy, left: left0 + c * dx,
      attrs: { color: "black", label: "S" + n, key: keys[r][c], bounce: "0" }
    });
  }
}
for (let r = 0; r < 4; r++) {
  // row line: contact 1 of every button in the row
  d.connections.push(["s" + (r * 4 + 1) + ":1.l", "uno:" + rowPins[r], rowColor[r], []]);
  for (let c = 0; c < 3; c++) {
    d.connections.push(["s" + (r * 4 + c + 1) + ":1.r", "s" + (r * 4 + c + 2) + ":1.l", rowColor[r], []]);
  }
}
for (let c = 0; c < 4; c++) {
  // column line: contact 2 of every button in the column
  d.connections.push(["s" + (c + 1) + ":2.r", "uno:" + colPins[c], colColor[c], []]);
  for (let r = 0; r < 3; r++) {
    d.connections.push(["s" + (r * 4 + c + 1) + ":2.l", "s" + ((r + 1) * 4 + c + 1) + ":2.l", colColor[c], []]);
  }
}
// 830-point breadboard: modules take 5V / 3.3V / GND from its rails, as on the lab bench.
// tp/tn = top +/- rails (5V, GND), bp/bn = bottom +/- rails (3.3V for the RC522, GND).
d.parts = d.parts.filter((p) => p.id !== "bb1");
d.parts.push({ type: "wokwi-breadboard", id: "bb1", top: 420, left: -330, attrs: {} });
const power = {
  "lcd1:VCC": "bb1:tp.20", "lcd1:GND": "bb1:tn.20",
  "servo1:V+": "bb1:tp.40", "servo1:GND": "bb1:tn.40",
  "pir1:VCC": "bb1:tp.10", "pir1:GND": "bb1:tn.10",
  "bz1:1": "bb1:tn.30", "door:1": "bb1:tn.25",
  "rfid1:3.3V": "bb1:bp.5", "rfid1:GND": "bb1:bn.5", "rfid1:RST": "bb1:bp.7"
};
d.connections = d.connections.filter((c) => !(c[0] in power) && !String(c[0]).startsWith("bb1:") && !String(c[1]).startsWith("bb1:"));
for (const [pin, rail] of Object.entries(power)) {
  d.connections.push([pin, rail, rail.includes(":bp") ? "orange" : rail.includes("p.") ? "red" : "black", []]);
}
d.connections.push(["uno:5V", "bb1:tp.1", "red", []]);
d.connections.push(["uno:GND.2", "bb1:tn.1", "black", []]);
d.connections.push(["uno:3.3V", "bb1:bp.1", "orange", []]);
d.connections.push(["uno:GND.3", "bb1:bn.1", "black", []]);

fs.writeFileSync(file, JSON.stringify(d, null, 2) + "\n");
console.log("parts:", d.parts.length, "connections:", d.connections.length);
