// Checks that the MQTT broker accepts only the password from config.json
const mqtt = require("mqtt");
const cfg = require("../config.json");
function tryConnect(name, username, password) {
  return new Promise((resolve) => {
    const c = mqtt.connect("mqtt://127.0.0.1:" + (cfg.MQTT_PORT || 1883), { username, password, reconnectPeriod: 0, connectTimeout: 3000 });
    let finished = false;
    const done = (r) => { if (finished) return; finished = true; console.log(name.padEnd(22), r); c.end(true); resolve(); };
    c.on("connect", () => done("CONNECTED"));
    c.on("error", (e) => done("REJECTED (" + e.message + ")"));
    setTimeout(() => done("TIMEOUT"), 3500);
  });
}
(async () => {
  await tryConnect("password from config:", cfg.MQTT_USER, cfg.MQTT_PASS);
  await tryConnect("wrong password:", cfg.MQTT_USER, "wrong");
  await tryConnect("literal ${MQTT_PASS}:", cfg.MQTT_USER, "${MQTT_PASS}");
  await tryConnect("no credentials:", undefined, undefined);
})();
