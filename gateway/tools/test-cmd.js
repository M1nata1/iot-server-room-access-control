// Sends a command to the door through MQTT, like any other MQTT client would.
// Usage (from the gateway folder): node tools/test-cmd.js OPEN | LOCK | STATUS | "BLOCK 11:22:33:44"
const mqtt = require("mqtt");
const cfg = require("../config.json");
const cmd = process.argv.slice(2).join(" ") || "STATUS";
const c = mqtt.connect("mqtt://127.0.0.1:" + (cfg.MQTT_PORT || 1883), { username: cfg.MQTT_USER, password: cfg.MQTT_PASS });
c.on("connect", () => {
  c.publish("access/serverroom/door1/cmd", JSON.stringify({ cmd, src: "cli", ts: new Date().toISOString() }), { qos: 1 }, () => {
    console.log("sent:", cmd);
    c.end();
  });
});
c.on("error", (e) => { console.log("error:", e.message); c.end(true); });
