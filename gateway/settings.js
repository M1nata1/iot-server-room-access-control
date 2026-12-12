// Node-RED settings for the server-room access-control gateway.
// Local values (COM port, Telegram, MQTT password) are read from config.json
// in this folder, so the same project can be copied to another PC and only
// config.json has to be edited.
const fs = require("fs");
const path = require("path");

try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
    for (const [k, v] of Object.entries(cfg)) {
        if (process.env[k] === undefined && v !== "" && v !== null) process.env[k] = String(v);
    }
} catch (e) {
    console.warn("[gateway] config.json not found or invalid - using defaults (copy config.example.json to config.json)");
}

// Defaults so the flow always starts
const defaults = {
    SERIAL_PORT: "COM3",
    SERIAL_BAUD: "9600",
    MQTT_PORT: "1883",
    MQTT_USER: "door1",
    MQTT_PASS: "change-me",
    TELEGRAM_TOKEN: "",
    TELEGRAM_CHAT_ID: "",
    DEVICE_TIMEOUT_S: "45"
};
for (const [k, v] of Object.entries(defaults)) {
    if (process.env[k] === undefined) process.env[k] = v;
}

module.exports = {
    uiPort: process.env.PORT || 1880,
    flowFile: "flows.json",
    flowFilePretty: true,
    credentialSecret: process.env.NODE_RED_CREDENTIAL_SECRET || "iot-css4009-door-gateway",
    userDir: __dirname,
    functionExternalModules: false,
    functionGlobalContext: {},
    exportGlobalContextKeys: false,
    logging: { console: { level: "info", metrics: false, audit: false } },
    editorTheme: { projects: { enabled: false } }
};
