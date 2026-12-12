// Rebuilds simulation/wokwi/diagram.json: the membrane keypad is replaced by a
// 4x4 matrix of 16 tactile 6 mm buttons labelled S1..S16 (like the lab module).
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
fs.writeFileSync(file, JSON.stringify(d, null, 2) + "\n");
console.log("parts:", d.parts.length, "connections:", d.connections.length);
