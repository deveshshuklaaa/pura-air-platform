#include <Arduino.h>

#include "relays.h"
#include "data.h"

// When a relay changes, the fan/mist pump inrush can glitch the TFT (it turns white).
// loop() re-initialises the screen shortly after (see recoverDisplay).
unsigned long relaySwitchedAt = 0;

static void noteSwitch(bool was, bool now)
{
    if (was != now)
        relaySwitchedAt = millis() | 1;   // never 0
}

// ====================================
// Relay Initialization
// ====================================

void initRelays()
{
    pinMode(FAN_RELAY, OUTPUT);
    pinMode(MIST_RELAY, OUTPUT);

    // OFF at startup
    digitalWrite(FAN_RELAY, LOW);
    digitalWrite(MIST_RELAY, LOW);

    FanState = false;
    MistState = false;
}

// ====================================
// Fan
// ====================================

void fanOn()
{
    noteSwitch(FanState, true);
    digitalWrite(FAN_RELAY, HIGH);
    FanState = true;
}

void fanOff()
{
    noteSwitch(FanState, false);
    digitalWrite(FAN_RELAY, LOW);
    FanState = false;
}

void toggleFan()
{
    if (FanState)
        fanOff();
    else
        fanOn();
}

// ====================================
// Mist
// ====================================

void mistOn()
{
    noteSwitch(MistState, true);
    digitalWrite(MIST_RELAY, HIGH);
    MistState = true;
}

void mistOff()
{
    noteSwitch(MistState, false);
    digitalWrite(MIST_RELAY, LOW);
    MistState = false;
}

void toggleMist()
{
    if (MistState)
        mistOff();
    else
        mistOn();
}