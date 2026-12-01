// FACADE drawer / door sensor -> WebSerial channels.
//
// Streams one line per reading at ~60 Hz:   drawer:0.4213,door:0.0000
// FACADE (Sense tab → Connect serial…) maps names onto channels whose source
// is "serial". Values are 0..1.
//
// Sensors (pick what fits the piece):
//   A0  linear Hall-effect sensor (e.g. Allegro A1324/A1326, DRV5053) facing a
//       neodymium magnet glued to the drawer side. Field falls off with
//       distance, so calibrate CLOSED and OPEN once (see below) and the sketch
//       linearises between them. Contactless, invisible, wear-free.
//   A1  slide potentiometer or a string potentiometer for long travel.
//   D2  reed switch on a door (binary, debounced).
//
// Calibrate: open the Serial Monitor (115200), send "c" with the drawer
// closed, then "o" with it fully open. Stored in EEPROM.

#include <EEPROM.h>

const int HALL_PIN = A0;
const int POT_PIN = A1;
const int REED_PIN = 2;
const float SMOOTH = 0.25f;        // exponential smoothing per sample
const unsigned long PERIOD_MS = 16;

struct Cal { int closed; int open; uint16_t magic; } cal;
float drawer = 0, pot = 0;
int reedStable = HIGH, reedLast = HIGH;
unsigned long reedChanged = 0, lastSend = 0;

int readAvg(int pin) { long s = 0; for (int i = 0; i < 8; i++) s += analogRead(pin); return s / 8; }

void setup() {
  Serial.begin(115200);
  pinMode(REED_PIN, INPUT_PULLUP);
  EEPROM.get(0, cal);
  if (cal.magic != 0xFACE) { cal.closed = 512; cal.open = 900; cal.magic = 0xFACE; }
}

void loop() {
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'c') { cal.closed = readAvg(HALL_PIN); EEPROM.put(0, cal); Serial.println("# closed stored"); }
    if (c == 'o') { cal.open = readAvg(HALL_PIN); EEPROM.put(0, cal); Serial.println("# open stored"); }
  }
  unsigned long now = millis();
  if (now - lastSend < PERIOD_MS) return;
  lastSend = now;

  // Hall: magnetic field ~ 1/d^3; map the raw reading onto travel with a cube-root
  // so equal drawer movement gives roughly equal steps.
  float raw = readAvg(HALL_PIN);
  float span = (float)(cal.open - cal.closed);
  float t = span != 0 ? (raw - cal.closed) / span : 0;
  t = constrain(t, 0.0f, 1.0f);
  t = 1.0f - pow(1.0f - t, 1.0f / 3.0f);
  drawer += (t - drawer) * SMOOTH;

  pot += (readAvg(POT_PIN) / 1023.0f - pot) * SMOOTH;

  int r = digitalRead(REED_PIN);
  if (r != reedLast) { reedLast = r; reedChanged = now; }
  if (now - reedChanged > 25) reedStable = r;

  Serial.print("drawer:"); Serial.print(drawer, 4);
  Serial.print(",fader:"); Serial.print(pot, 4);
  Serial.print(",door:"); Serial.println(reedStable == LOW ? "1" : "0");
}
