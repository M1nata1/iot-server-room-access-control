// ===================================================================
//  Server Room Access Control: RFID + PIN (two-factor), event log
//  Edge node: Arduino Uno
//  Uplink: one JSON line per event over Serial -> gateway (Node-RED)
//          -> MQTT broker -> log DB / dashboard / Telegram
//  Downlink: text commands over Serial (see runCommand):
//    OPEN | LOCK | STATUS | LIST
//    BLOCK <uid> | UNBLOCK <uid> | DEL <uid>
//    ADD <uid> <name> <pin>      register a card with a known UID
//    ENROLL <name> <pin>         register the next card tapped on the reader
//  The card list lives in EEPROM, so it survives a reboot.
// ===================================================================
#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Servo.h>
#include <EEPROM.h>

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
const unsigned long ENROLL_MS        = 30000; // time to tap the new card after ENROLL
const unsigned long DEBOUNCE_MS      = 50;
const byte MAX_FAILS = 3;
const byte PIN_LEN = 4;                         // every PIN has exactly 4 digits

const int SERVO_LOCKED   = 0;
const int SERVO_UNLOCKED = 90;

// ---------------- Card list in EEPROM ----------------
// EEPROM layout: [0..1] magic, [4..] MAX_USERS records of REC_SIZE bytes.
const byte  MAX_USERS = 20;
const byte  NAME_LEN  = 10;
const byte  UID_LEN   = 20;                     // "XX:XX:XX:XX:XX:XX:XX" (up to 7 bytes)
const int   EE_MAGIC_ADDR = 0;
const word  EE_MAGIC  = 0xAC02;                 // change to wipe the list on next boot
const int   EE_BASE   = 4;
const int   REC_SIZE  = 40;
const byte  REC_EMPTY = 0, REC_ACTIVE = 1, REC_BLOCKED = 2;

struct UserRec {
  byte status;                 // REC_EMPTY / REC_ACTIVE / REC_BLOCKED
  char uid[UID_LEN + 1];
  char name[NAME_LEN + 1];
  char pin[PIN_LEN + 1];
};

// Written to EEPROM only on the very first boot (or after EE_MAGIC changes).
// They match the cards of the Wokwi simulator; on the real build add the lab
// card / fob with ENROLL from the dashboard.
const char SEED[][3][UID_LEN + 1] PROGMEM = {
  {"01:02:03:04", "Admin",    "1234"},   // Wokwi Blue card
  {"11:22:33:44", "Engineer", "5678"},   // Wokwi Green card
  {"AA:BB:CC:DD", "ExStaff",  "0000"},   // Wokwi Red card (revoked below)
  {"C0:FF:EE:99", "Tech",     "2468"},   // Wokwi Key Fob
};

// ---------------- Objects ----------------
MFRC522 rfid(PIN_RFID_SS, MFRC522::UNUSED_PIN);
LiquidCrystal_I2C lcd(0x27, 16, 2);
Servo latch;

// ---------------- State ----------------
enum State { ST_IDLE, ST_WAIT_PIN, ST_UNLOCKED, ST_LOCKOUT, ST_ENROLL };
State state = ST_IDLE;
unsigned long stateSince = 0;

UserRec cur;              // user of the current attempt (copy of the EEPROM record)
char pinBuf[PIN_LEN + 1];
byte pinLen = 0;          // digits already accepted with OK
byte curDigit = 0;        // digit being chosen with "+"
byte fails = 0;

char enrollName[NAME_LEN + 1];
char enrollPin[PIN_LEN + 1];

// buttons: "+", "OK", "CLR"
const byte btnPins[3] = {PIN_BTN_PLUS, PIN_BTN_OK, PIN_BTN_CLR};
bool btnDown[3] = {false, false, false};
unsigned long btnLastT[3] = {0, 0, 0};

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

char cmdBuf[48];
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
    case ST_ENROLL:   return "enroll";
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

// ---------------- Card list (EEPROM) ----------------
void loadUser(byte i, UserRec& r) { EEPROM.get(EE_BASE + i * REC_SIZE, r); }
void saveUser(byte i, const UserRec& r) { EEPROM.put(EE_BASE + i * REC_SIZE, r); }  // put() writes only changed bytes

int findUser(const char* uid, UserRec& r) {
  for (byte i = 0; i < MAX_USERS; i++) {
    loadUser(i, r);
    if (r.status != REC_EMPTY && strcasecmp(r.uid, uid) == 0) return i;
  }
  return -1;
}

int freeSlot() {
  UserRec r;
  for (byte i = 0; i < MAX_USERS; i++) {
    loadUser(i, r);
    if (r.status == REC_EMPTY) return i;
  }
  return -1;
}

void initUsers() {
  word magic;
  EEPROM.get(EE_MAGIC_ADDR, magic);
  if (magic == EE_MAGIC) return;               // list already stored
  UserRec r;
  memset(&r, 0, sizeof(r));
  for (byte i = 0; i < MAX_USERS; i++) saveUser(i, r);   // wipe
  for (byte i = 0; i < sizeof(SEED) / sizeof(SEED[0]); i++) {
    strcpy_P(r.uid,  SEED[i][0]);
    strcpy_P(r.name, SEED[i][1]);
    strcpy_P(r.pin,  SEED[i][2]);
    r.status = (strcmp(r.name, "ExStaff") == 0) ? REC_BLOCKED : REC_ACTIVE;
    saveUser(i, r);
  }
  EEPROM.put(EE_MAGIC_ADDR, EE_MAGIC);
}

// Sends the card list: card_list_begin, one card_info per card, card_list_end.
// PINs are never sent.
void listCards() {
  sendEvent("card_list_begin", NULL, NULL, NULL);
  UserRec r;
  byte n = 0;
  for (byte i = 0; i < MAX_USERS; i++) {
    loadUser(i, r);
    if (r.status == REC_EMPTY) continue;
    sendEvent("card_info", r.uid, r.name, r.status == REC_ACTIVE ? "active" : "blocked");
    n++;
  }
  char cnt[12];
  sprintf(cnt, "%d/%d", n, MAX_USERS);
  sendEvent("card_list_end", NULL, NULL, cnt);
}

// ---------------- Input validation for commands ----------------
bool validUid(const char* s) {                  // "XX:XX:XX:XX" .. 7 bytes, hex
  byte len = strlen(s);
  if (len < 11 || len > UID_LEN || (len + 1) % 3 != 0) return false;
  for (byte i = 0; i < len; i++) {
    if (i % 3 == 2) { if (s[i] != ':') return false; }
    else if (!isxdigit(s[i])) return false;
  }
  return true;
}
bool validName(const char* s) {                 // 1..10 chars: letters, digits, _ -
  byte len = strlen(s);
  if (len < 1 || len > NAME_LEN) return false;
  for (byte i = 0; i < len; i++) if (!isalnum(s[i]) && s[i] != '_' && s[i] != '-') return false;
  return true;
}
bool validPin(const char* s) {                  // exactly 4 digits
  if (strlen(s) != PIN_LEN) return false;
  for (byte i = 0; i < PIN_LEN; i++) if (!isdigit(s[i])) return false;
  return true;
}

// Adds a card; returns NULL on success or the rejection reason
const char* addCard(const char* uid, const char* name, const char* pin) {
  UserRec r;
  if (findUser(uid, r) >= 0) return "card_exists";
  int slot = freeSlot();
  if (slot < 0) return "memory_full";
  memset(&r, 0, sizeof(r));
  r.status = REC_ACTIVE;
  strncpy(r.uid, uid, UID_LEN);
  for (char* p = r.uid; *p; p++) *p = toupper(*p);
  strncpy(r.name, name, NAME_LEN);
  strncpy(r.pin, pin, PIN_LEN);
  saveUser(slot, r);
  return NULL;
}

// ===================================================================
//  State transitions
// ===================================================================
void enterIdle() {
  state = ST_IDLE;
  stateSince = millis();
  memset(&cur, 0, sizeof(cur));
  pinLen = 0;
  pinBuf[0] = '\0';
  setLatch(false);
  lcdShow("SERVER ROOM", "Scan your card");
}

void enterWaitPin() {
  state = ST_WAIT_PIN;
  stateSince = millis();
  pinLen = 0;
  curDigit = 0;
  pinBuf[0] = '\0';
  beepKey();
  lcd.clear();
  lcd.setCursor(0, 0); lcd.print("Hi "); lcd.print(cur.name);
  showPinLine();
  sendEvent("card_ok", cur.uid, cur.name, NULL);
}

void enterLockout() {
  state = ST_LOCKOUT;
  stateSince = millis();
  lastLockoutSecShown = -1;
  setLatch(false);
  beepAlarm();
  sendEvent("alarm", NULL, NULL, "too_many_failures");
}

void enterEnroll(const char* name, const char* pin) {
  strncpy(enrollName, name, NAME_LEN); enrollName[NAME_LEN] = '\0';
  strncpy(enrollPin, pin, PIN_LEN);    enrollPin[PIN_LEN] = '\0';
  state = ST_ENROLL;
  stateSince = millis();
  beepKey();
  char l1[17];
  snprintf(l1, sizeof(l1), "NEW: %s", enrollName);
  lcdShow(l1, "Tap the new card");
  sendEvent("enroll_started", NULL, enrollName, NULL);
}

void grant(bool remote, const char* method) {
  fails = 0;
  state = ST_UNLOCKED;
  stateSince = millis();
  lastGrantAt = millis();
  everGranted = true;
  setLatch(true);
  beepOk();
  if (!remote) {
    lcdShow("ACCESS GRANTED", cur.name);
    sendEvent("access_granted", cur.uid, cur.name, method);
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

  char uid[UID_LEN + 4];
  uidToStr(uid);
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  if (state == ST_ENROLL) {                    // registering a new card
    const char* err = addCard(uid, enrollName, enrollPin);
    if (err) {
      beepError();
      lcdShow("NOT ADDED", err);
      sendEvent("cmd_rejected", uid, enrollName, err);
    } else {
      beepOk();
      lcdShow("CARD ADDED", enrollName);
      sendEvent("card_added", uid, enrollName, "enroll");
      listCards();
    }
    delay(1500);
    enterIdle();
    return;
  }
  if (state == ST_LOCKOUT) {
    sendEvent("attempt_during_lockout", uid, NULL, NULL);
    beepError();
    return;
  }
  if (state != ST_IDLE) return;  // ignore cards while waiting for PIN / unlocked

  if (findUser(uid, cur) < 0) {
    deny("unknown_card", uid, NULL, true);
  } else if (cur.status != REC_ACTIVE) {
    deny("card_blocked", uid, cur.name, true);
  } else {
    enterWaitPin();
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
  if (!(plus || ok || clr)) return;

  if (state == ST_ENROLL && clr) {             // CLR cancels card registration
    sendEvent("enroll_cancelled", NULL, enrollName, "button");
    enterIdle();
    return;
  }
  if (state != ST_WAIT_PIN) return;
  stateSince = millis();                   // any press restarts the PIN timeout
  beepKey();

  if (clr) {
    if (pinLen == 0 && curDigit == 0) {    // nothing entered: cancel the attempt
      sendEvent("cancelled", cur.uid, cur.name, NULL);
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
      if (strcmp(pinBuf, cur.pin) == 0) {
        grant(false, "rfid+pin");
      } else {
        deny("wrong_pin", cur.uid, cur.name, true);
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
void runCommand(char* line) {
  char* verb = strtok(line, " ");
  char* a1 = strtok(NULL, " ");
  char* a2 = strtok(NULL, " ");
  char* a3 = strtok(NULL, " ");
  if (!verb) return;
  UserRec r;

  if (strcasecmp(verb, "OPEN") == 0) {
    if (state == ST_LOCKOUT) { sendEvent("cmd_rejected", NULL, NULL, "lockout"); return; }
    grant(true, "remote_cmd");
  } else if (strcasecmp(verb, "LOCK") == 0) {
    sendEvent("locked", NULL, NULL, "remote_cmd");
    enterIdle();
  } else if (strcasecmp(verb, "STATUS") == 0) {
    sendStatus();
  } else if (strcasecmp(verb, "LIST") == 0) {
    listCards();
  } else if (strcasecmp(verb, "BLOCK") == 0 || strcasecmp(verb, "UNBLOCK") == 0 || strcasecmp(verb, "DEL") == 0) {
    if (!a1 || !validUid(a1)) { sendEvent("cmd_rejected", NULL, NULL, "bad_uid"); return; }
    int idx = findUser(a1, r);
    if (idx < 0) { sendEvent("cmd_rejected", a1, NULL, "unknown_uid"); return; }
    const char* ev;
    if (strcasecmp(verb, "DEL") == 0)        { r.status = REC_EMPTY;   ev = "card_removed"; }
    else if (strcasecmp(verb, "BLOCK") == 0) { r.status = REC_BLOCKED; ev = "card_blocked"; }
    else                                     { r.status = REC_ACTIVE;  ev = "card_unblocked"; }
    saveUser(idx, r);
    sendEvent(ev, r.uid, r.name, "remote_cmd");
    listCards();
  } else if (strcasecmp(verb, "ADD") == 0) {
    if (!a1 || !validUid(a1))  { sendEvent("cmd_rejected", NULL, NULL, "bad_uid");  return; }
    if (!a2 || !validName(a2)) { sendEvent("cmd_rejected", a1, NULL, "bad_name");   return; }
    if (!a3 || !validPin(a3))  { sendEvent("cmd_rejected", a1, a2, "bad_pin");      return; }
    const char* err = addCard(a1, a2, a3);
    if (err) { sendEvent("cmd_rejected", a1, a2, err); return; }
    findUser(a1, r);
    sendEvent("card_added", r.uid, r.name, "remote_cmd");
    listCards();
  } else if (strcasecmp(verb, "ENROLL") == 0) {
    if (state != ST_IDLE)      { sendEvent("cmd_rejected", NULL, NULL, "busy");     return; }
    if (!a1 || !validName(a1)) { sendEvent("cmd_rejected", NULL, NULL, "bad_name"); return; }
    if (!a2 || !validPin(a2))  { sendEvent("cmd_rejected", NULL, a1, "bad_pin");    return; }
    enterEnroll(a1, a2);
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
    deny("pin_timeout", cur.uid, cur.name, false);
  }

  if (state == ST_ENROLL && now - stateSince > ENROLL_MS) {
    sendEvent("enroll_cancelled", NULL, enrollName, "timeout");
    enterIdle();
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

  initUsers();

  doorOpen = doorRaw = (digitalRead(PIN_DOOR) == HIGH);
  doorOpenedAt = millis();

  enterIdle();
  sendEvent("boot", NULL, NULL, NULL);
  sendStatus();
  listCards();
}

void loop() {
  handleSerial();
  handleDoor();
  handlePir();
  handleCard();
  handleButtons();
  handleTimers();
}
