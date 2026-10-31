#pragma once

#include <Arduino.h>
#include "structs.h"

// ESP1 decides the fan / mist state, ESP2 switches the relays.
//
//   ECO   -> fan ON,  mist OFF
//   POWER -> fan ON,  mist ON
//   SMART -> follows forecast/fan and forecast/mist in Firebase
//            (read every 5 s, only while in SMART)
//
// Commands go to ESP2 only when the mode changes or the forecast
// values change, so a manual toggle on the ESP2 screen stays in
// place until the next change.

// Work out fan/mist for the current mode and send it to ESP2
void applyModeOutputs();

// Called with the latest forecast/fan and forecast/mist values
void updateForecastOutputs(bool fan, bool mist);
