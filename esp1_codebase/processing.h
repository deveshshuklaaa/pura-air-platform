#pragma once

#include <Arduino.h>

// Turns raw sensor readings into the values used everywhere else
// (display, Firebase, SMART decisions):
//
//   1. PM2.5 correction for the PMS7003 (it reads high, more so in
//      humid air). US EPA correction for Plantower sensors,
//      Barkjohn et al. 2021:
//          PM2.5 = 0.524 * PM2.5_cf1 - 0.0862 * RH + 5.75
//   2. Smoothing: every value is averaged over ~SMOOTHING_SECONDS
//      (exponential moving average), so single spikes barely move it.
//      Only fresh, valid readings are fed in, so start-up zeros
//      don't drag the averages down.
//   3. AQI (Indian NAQI) from the smoothed PM2.5 and PM10.
//
// Results go into sensorData (structs.h).

void processReadings(unsigned long now);

// Drop the CO2 average so the next reading is used as-is
// (after a calibration, so the display doesn't drift for minutes)
void resetCO2Smoothing();
