#ifndef RELAYS_H
#define RELAYS_H

// =============================
// Relay Pins
// =============================

#define FAN_RELAY   27
#define MIST_RELAY  14

// =============================
// Initialization
// =============================

void initRelays();

// =============================
// Fan
// =============================

void fanOn();
void fanOff();
void toggleFan();

// =============================
// Mist
// =============================

void mistOn();
void mistOff();
void toggleMist();

#endif