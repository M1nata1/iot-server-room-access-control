// ===================================================================
//  Server Room Access Control: RFID + PIN (two-factor), event log
//  Edge node: Arduino Uno
//  Uplink: one JSON line per event over Serial -> gateway (Node-RED)
//          -> MQTT broker -> log DB / dashboard / Telegram
//  Downlink: text commands over Serial: OPEN, LOCK, STATUS,
//            BLOCK xx:xx:xx:xx, UNBLOCK xx:xx:xx:xx
// ===================================================================
#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Servo.h>

// ---------------- Pins ----------------
// RC522 on hardware SPI: D11 MOSI, D12 MISO, D13 SCK, D10 SS.
// RC522 RST is tied to 3.3V (soft reset is used) to free one pin.
const byte PIN_RFID_SS = 10;
const byte PIN_PIR     = 9;    // HC-SR501 digital output
const byte PIN_SERVO   = A1;   // SG90 latch
const byte PIN_BUZZER  = A2;   // passive buzzer
const byte PIN_DOOR    = A3;   // door contact to GND, INPUT_PULLUP: LOW = closed
// LCD 1602 I2C: A4 SDA, A5 SCL (address 0x27)

// PIN entry with 3 tactile buttons on the breadboard (each button: pin -> GND,
// INPUT_PULLUP, pressed = LOW):
//   "+"   cycles the current digit 0 -> 1 -> ... -> 9 -> 0 (shown on the LCD)
//   "OK"  accepts the digit and moves to the next one; after the 4th digit the PIN is checked
//   "CLR" clears the input; on an empty input it cancels the attempt
const byte PIN_BTN_PLUS = 2;
const byte PIN_BTN_OK   = 3;
const byte PIN_BTN_CLR  = 4;
// Free pins left for extensions: D5, D6, D7, D8, A0.

// ---------------- Rules / thresholds ----------------
const unsigned long PIN_TIMEOUT_MS   = 15000; // no button pressed this long -> PIN entry aborted
const unsigned long UNLOCK_MS        = 5000;  // latch open time if door not opened
const unsigned long DOOR_HELD_MS     = 20000; // door open longer -> alarm
const unsigned long LOCKOUT_MS       = 30000; // block after too many failures
const unsigned long SESSION_MS       = 60000; // motion expected after valid entry
const unsigned long STATUS_PERIOD_MS = 15000; // heartbeat to gateway
const unsigned long DEBOUNCE_MS      = 50;
const byte MAX_FAILS = 3;
const byte PIN_LEN = 4;                         // every PIN has exactly 4 digits

const int SERVO_LOCKED   = 0;
const int SERVO_UNLOCKED = 90;

// ---------------- Authorized users (edge cache) ----------------
struct User {
  const char* uid;
  const char* name;
  const char* pin;
  bool enabled;
};
User users[] = {
  {"01:02:03:04", "Admin",    "1234", true},   // Wokwi Blue card
  {"11:22:33:44", "Engineer", "5678", true},   // Wokwi Green card
  {"AA:BB:CC:DD", "ExStaff",  "0000", false},  // Wokwi Red card (revoked)
  {"C0:FF:EE:99", "Tech",     "2468", true},   // Wokwi Key Fob (lab kit has a fob)
  // On the real build: replace these UIDs with the UIDs of the lab card and fob
  // (they are printed in the "access_denied / unknown_card" event).
};
const byte N_USERS = sizeof(users) / sizeof(users[0]);

// ---------------- Objects ----------------
MFRC522 rfid(PIN_RFID_SS, MFRC522::UNUSED_PIN);
LiquidCrystal_I2C lcd(0x27, 16, 2);
Servo latch;

// ---------------- State ----------------
enum State { ST_IDLE, ST_WAIT_PIN, ST_UNLOCKED, ST_LOCKOUT };
State state = ST_IDLE;
unsigned long stateSince = 0;

int  currentUser = -1;
char pinBuf[PIN_LEN + 1];
byte pinLen = 0;          // digits already accepted with OK
byte curDigit = 0;        // digit being chosen with "+"

// buttons: "+", "OK", "CLR"
const byte btnPins[3] = {PIN_BTN_PLUS, PIN_BTN_OK, PIN_BTN_CLR};
bool btnDown[3] = {false, false, false};
unsigned long btnLastT[3] = {0, 0, 0};
byte fails = 0;

bool doorOpen = false;
bool doorRaw = false;
unsigned long doorRawSince = 0;
unsigned long doorOpenedAt = 0;
bool doorHeldAlarmSent = false;

bool pirPrev = false;
unsigned long lastGrantAt = 0;
bool everGranted = false;
unsigned long lastStatusAt = 0;
int lastLockoutSecShown = -1;

char cmdBuf[32];
byte cmdLen = 0;

// ===================================================================
//  Helpers
// ===================================================================
const char* stateName() {
  switch (state) {
    case ST_IDLE:     return "idle";
    case ST_WAIT_PIN: return "wait_pin";
    case ST_UNLOCKED: return "unlocked";
    case ST_LOCKOUT:  return "lockout";
  }
  return "?";
}

// One JSON object per line. The gateway adds the real timestamp;
// "t" is device uptime in ms (on the real build: DS1302 RTC time).
void sendEvent(const char* ev, const char* uid, const char* user, const char* reason) {
  Serial.print(F("{\"dev\":\"door1\",\"ev\":\""));
  Serial.print(ev);
  Serial.print('"');
  if (uid)    { Serial.print(F(",\"uid\":\""));    Serial.print(uid);    Serial.print('"'); }
  if (user)   { Serial.print(F(",\"user\":\""));   Serial.print(user);   Serial.print('"'); }
  if (reason) { Serial.print(F(",\"reason\":\"")); Serial.print(reason); Serial.print('"'); }
  Serial.print(F(",\"fails\":"));
  Serial.print(fails);
  Serial.print(F(",\"t\":"));
  Serial.print(millis());
  Serial.println('}');
}

void sendStatus() {
  Serial.print(F("{\"dev\":\"door1\",\"ev\":\"status\",\"state\":\""));
  Serial.print(stateName());
  Serial.print(F("\",\"lock\":\""));
  Serial.print(state == ST_UNLOCKED ? "unlocked" : "locked");
  Serial.print(F("\",\"door\":\""));
  Serial.print(doorOpen ? "open" : "closed");
  Serial.print(F("\",\"fails\":"));
  Serial.print(fails);
  Serial.print(F(",\"t\":"));
  Serial.print(millis());
  Serial.println('}');
  lastStatusAt = millis();
}

void lcdShow(const char* l1, const char* l2) {
  lcd.clear();
  lcd.setCursor(0, 0); lcd.print(l1);
  lcd.setCursor(0, 1); lcd.print(l2);
}

void beepOk()    { tone(PIN_BUZZER, 1500, 150); }
void beepKey()   { tone(PIN_BUZZER, 2000, 30); }
void beepError() { tone(PIN_BUZZER, 300, 600); }
void beepAlarm() { tone(PIN_BUZZER, 2500, 1500); }

// LCD line 2 while entering the PIN, e.g. "PIN: **3_   " :
// accepted digits are hidden as '*', the digit being chosen is shown.
void showPinLine() {
  char l2[17];
  byte n = 0;
  const char* label = "PIN: ";
  while (*label) l2[n++] = *label++;
  for (byte i = 0; i < PIN_LEN; i++) {
    if (i < pinLen)       l2[n++] = '*';
    else if (i == pinLen) l2[n++] = '0' + curDigit;
    else                  l2[n++] = '_';
  }
  while (n < 16) l2[n++] = ' ';
  l2[16] = '\0';
  lcd.setCursor(0, 1);
  lcd.print(l2);
}

void setLatch(bool open) { latch.write(open ? SERVO_UNLOCKED : SERVO_LOCKED); }

void uidToStr(char* out) {
  out[0] = '\0';
  for (byte i = 0; i < rfid.uid.size && i < 7; i++) {
    char b[4];
    sprintf(b, i ? ":%02X" : "%02X", rfid.uid.uidByte[i]);
    strcat(out, b);
  }
}

int findUser(const char* uid) {
  for (byte i = 0; i < N_USERS; i++) {
    if (strcasecmp(users[i].uid, uid) == 0) return i;
  }
  return -1;
}

// ===================================================================
//  State transitions
// ===================================================================
void enterIdle() {
  state = ST_IDLE;
  stateSince = millis();
  currentUser = -1;
  pinLen = 0;
  pinBuf[0] = '\0';
  setLatch(false);
  lcdShow("SERVER ROOM", "Scan your card");
}

void enterWaitPin(int idx) {
  state = ST_WAIT_PIN;
  stateSince = millis();
  currentUser = idx;
  pinLen = 0;
  curDigit = 0;
  pinBuf[0] = '\0';
  beepKey();
  lcd.clear();
  lcd.setCursor(0, 0); lcd.print("Hi "); lcd.print(users[idx].name);
  showPinLine();
  sendEvent("card_ok", users[idx].uid, users[idx].name, NULL);
}

void enterLockout() {
  state = ST_LOCKOUT;
  stateSince = millis();
  lastLockoutSecShown = -1;
  setLatch(false);
  beepAlarm();
  sendEvent("alarm", NULL, NULL, "too_many_failures");
}

void grant(int idx, const char* method) {
  fails = 0;
  state = ST_UNLOCKED;
  stateSince = millis();
  lastGrantAt = millis();
  everGranted = true;
  setLatch(true);
  beepOk();
  if (idx >= 0) {
    lcdShow("ACCESS GRANTED", users[idx].name);
    sendEvent("access_granted", users[idx].uid, users[idx].name, method);
  } else {
    lcdShow("ACCESS GRANTED", "Remote open");
    sendEvent("access_granted", NULL, "remote", method);
  }
}

void deny(const char* reason, const char* uid, const char* user, bool countFail) {
  if (countFail) fails++;
  beepError();
  lcdShow("ACCESS DENIED", reason);
  sendEvent("access_denied", uid, user, reason);
  delay(1200);  // let the user read the message
  if (fails >= MAX_FAILS) enterLockout();
  else enterIdle();
}

// ===================================================================
//  Inputs
// ===================================================================
void handleCard() {
  if (!rfid.PICC_IsNewCardPresent()) return;
  if (!rfid.PICC_ReadCardSerial()) return;

  char uid[24];
  uidToStr(uid);
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  if (state == ST_LOCKOUT) {
    sendEvent("attempt_during_lockout", uid, NULL, NULL);
    beepError();
    return;
  }
  if (state != ST_IDLE) return;  // ignore cards while waiting for PIN / unlocked

  int idx = findUser(uid);
  if (idx < 0) {
    deny("unknown_card", uid, NULL, true);
  } else if (!users[idx].enabled) {
    deny("card_blocked", uid, users[idx].name, true);
  } else {
    enterWaitPin(idx);
  }
}

// true once, at the moment button i is pressed (debounced edge detection)
bool buttonPressed(byte i) {
  bool down = digitalRead(btnPins[i]) == LOW;
  unsigned long now = millis();
  if (down != btnDown[i] && now - btnLastT[i] > DEBOUNCE_MS) {
    btnDown[i] = down;
    btnLastT[i] = now;
    return down;
  }
  return false;
}

void handleButtons() {
  bool plus = buttonPressed(0);
  bool ok   = buttonPressed(1);
  bool clr  = buttonPressed(2);
  if (state != ST_WAIT_PIN || !(plus || ok || clr)) return;
  stateSince = millis();                   // any press restarts the PIN timeout
  beepKey();

  if (clr) {
    if (pinLen == 0 && curDigit == 0) {    // nothing entered: cancel the attempt
      sendEvent("cancelled", users[currentUser].uid, users[currentUser].name, NULL);
      enterIdle();
      return;
    }
    pinLen = 0;                            // otherwise: start the PIN again
    curDigit = 0;
    pinBuf[0] = '\0';
  } else if (plus) {
    curDigit = (curDigit + 1) % 10;
  } else if (ok) {
    pinBuf[pinLen++] = '0' + curDigit;
    pinBuf[pinLen] = '\0';
    curDigit = 0;
    if (pinLen == PIN_LEN) {               // 4th digit accepted: check the PIN
      if (strcmp(pinBuf, users[currentUser].pin) == 0) {
        grant(currentUser, "rfid+pin");
      } else {
        deny("wrong_pin", users[currentUser].uid, users[currentUser].name, true);
      }
      return;
    }
  }
  showPinLine();
}

void handleDoor() {
  bool raw = digitalRead(PIN_DOOR) == HIGH;   // HIGH = contact open = door open
  unsigned long now = millis();
  if (raw != doorRaw) { doorRaw = raw; doorRawSince = now; }
  if (raw == doorOpen || now - doorRawSince < DEBOUNCE_MS) {
    // no stable change: only check the "door held open" rule
    if (doorOpen && !doorHeldAlarmSent && now - doorOpenedAt > DOOR_HELD_MS) {
      doorHeldAlarmSent = true;
      beepAlarm();
      sendEvent("alarm", NULL, NULL, "door_held_open");
      lcdShow("CLOSE THE DOOR!", "Alarm sent");
    }
    return;
  }

  doorOpen = raw;
  if (doorOpen) {
    doorOpenedAt = now;
    doorHeldAlarmSent = false;
    if (state == ST_UNLOCKED) {
      sendEvent("door_opened", NULL, NULL, NULL);
    } else {
      beepAlarm();
      sendEvent("alarm", NULL, NULL, "forced_entry");
      lcdShow("ALARM!", "Forced entry");
    }
  } else {
    sendEvent("door_closed", NULL, NULL, NULL);
    if (state == ST_UNLOCKED) {           // relock as soon as the door is closed
      sendEvent("locked", NULL, NULL, "door_closed");
      enterIdle();
    } else if (state == ST_IDLE) {
      lcdShow("SERVER ROOM", "Scan your card");
    }
  }
}

void handlePir() {
  bool pir = digitalRead(PIN_PIR) == HIGH;
  if (pir && !pirPrev) {
    bool sessionActive = everGranted && (millis() - lastGrantAt < SESSION_MS);
    if (sessionActive) {
      sendEvent("motion", NULL, NULL, "authorized_session");
    } else {
      beepAlarm();
      sendEvent("alarm", NULL, NULL, "motion_without_access");
    }
  }
  pirPrev = pir;
}

// Downlink commands from the gateway (or Serial Monitor)
void runCommand(char* cmd) {
  if (strcasecmp(cmd, "OPEN") == 0) {
    if (state == ST_LOCKOUT) { sendEvent("cmd_rejected", NULL, NULL, "lockout"); return; }
    grant(-1, "remote_cmd");
  } else if (strcasecmp(cmd, "LOCK") == 0) {
    sendEvent("locked", NULL, NULL, "remote_cmd");
    enterIdle();
  } else if (strcasecmp(cmd, "STATUS") == 0) {
    sendStatus();
  } else if (strncasecmp(cmd, "BLOCK ", 6) == 0 || strncasecmp(cmd, "UNBLOCK ", 8) == 0) {
    bool block = (cmd[0] == 'B' || cmd[0] == 'b');
    const char* uid = cmd + (block ? 6 : 8);
    int idx = findUser(uid);
    if (idx < 0) { sendEvent("cmd_rejected", uid, NULL, "unknown_uid"); return; }
    users[idx].enabled = !block;
    sendEvent(block ? "card_blocked" : "card_unblocked", users[idx].uid, users[idx].name, "remote_cmd");
  } else {
    sendEvent("cmd_rejected", NULL, NULL, "unknown_command");
  }
}

void handleSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (cmdLen > 0) {
        cmdBuf[cmdLen] = '\0';
        runCommand(cmdBuf);
        cmdLen = 0;
      }
    } else if (cmdLen < sizeof(cmdBuf) - 1) {
      cmdBuf[cmdLen++] = c;
    }
  }
}

// ===================================================================
//  Timers
// ===================================================================
void handleTimers() {
  unsigned long now = millis();

  if (state == ST_WAIT_PIN && now - stateSince > PIN_TIMEOUT_MS) {
    deny("pin_timeout", users[currentUser].uid, users[currentUser].name, false);
  }

  if (state == ST_UNLOCKED && !doorOpen && now - stateSince > UNLOCK_MS) {
    sendEvent("locked", NULL, NULL, "timeout_not_opened");
    enterIdle();
  }

  if (state == ST_LOCKOUT) {
    unsigned long elapsed = now - stateSince;
    if (elapsed >= LOCKOUT_MS) {
      fails = 0;
      sendEvent("lockout_end", NULL, NULL, NULL);
      enterIdle();
    } else {
      int sec = (LOCKOUT_MS - elapsed) / 1000 + 1;
      if (sec != lastLockoutSecShown) {
        lastLockoutSecShown = sec;
        char l2[17];
        sprintf(l2, "Wait %2d s", sec);
        lcdShow("LOCKED OUT", l2);
      }
    }
  }

  if (now - lastStatusAt > STATUS_PERIOD_MS) sendStatus();
}

// ===================================================================
void setup() {
  Serial.begin(9600);
  pinMode(PIN_DOOR, INPUT_PULLUP);
  pinMode(PIN_PIR, INPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  for (byte i = 0; i < 3; i++) pinMode(btnPins[i], INPUT_PULLUP);

  SPI.begin();
  rfid.PCD_Init();

  lcd.init();
  lcd.backlight();

  latch.attach(PIN_SERVO);

  doorOpen = doorRaw = (digitalRead(PIN_DOOR) == HIGH);
  doorOpenedAt = millis();

  enterIdle();
  sendEvent("boot", NULL, NULL, NULL);
  sendStatus();
}

void loop() {
  handleSerial();
  handleDoor();
  handlePir();
  handleCard();
  handleButtons();
  handleTimers();
}
