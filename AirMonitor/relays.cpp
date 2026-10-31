#include <Arduino.h>

#include "relays.h"
#include "data.h"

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
    digitalWrite(FAN_RELAY, HIGH);
    FanState = true;
}

void fanOff()
{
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
    digitalWrite(MIST_RELAY, HIGH);
    MistState = true;
}

void mistOff()
{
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