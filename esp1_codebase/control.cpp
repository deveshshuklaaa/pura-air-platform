#include "control.h"

#include "uart_manager.h"

// Last forecast values sent while in SMART mode
static bool forecastKnown = false;
static bool forecastFan = false;
static bool forecastMist = false;

static void setOutputs(bool fan, bool mist)
{
    sendRelayCommand(fan, mist);

    deviceState.fanOn = fan;
    deviceState.mistOn = mist;
}

void applyModeOutputs()
{
    switch (deviceState.mode)
    {
    case MODE_ECO:
        setOutputs(true, false);
        break;

    case MODE_POWER:
        setOutputs(true, true);
        break;

    case MODE_SMART:
        // Forget old values so the next forecast read (within 5 s)
        // is always sent to ESP2.
        forecastKnown = false;
        Serial.println("SMART: waiting for forecast fan/mist");
        break;
    }
}

void updateForecastOutputs(bool fan, bool mist)
{
    if (deviceState.mode != MODE_SMART)
        return;

    bool changed = !forecastKnown || fan != forecastFan || mist != forecastMist;

    forecastKnown = true;
    forecastFan = fan;
    forecastMist = mist;

    if (changed)
    {
        Serial.print("Forecast: fan=");
        Serial.print(fan);
        Serial.print(" mist=");
        Serial.println(mist);

        setOutputs(fan, mist);
    }
}
