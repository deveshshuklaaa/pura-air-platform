#ifndef DATA_H
#define DATA_H

#include <Arduino.h>

// ===============================
// Air Quality
// ===============================

extern int AQI;              // -1 until the first packet from ESP1
extern String AQI_Status;

// ===============================
// Environment
// ===============================

extern float Temperature;
extern float Humidity;

// ===============================
// Raw sensor readings (from ESP1)
// ===============================

extern float CO2;
extern int PM1;
extern int PM25;
extern int PM10;
extern int MQ135;

// ===============================
// Tank
// ===============================

extern int TankLevel;

// ===============================
// Battery
// ===============================

extern int BatteryPercent;

// ===============================
// Relays
// ===============================

extern bool FanState;
extern bool MistState;

// ===============================
// Device
// ===============================

extern String DeviceMode;    // ECO / POWER / SMART
extern bool ConnectedToESP1;
extern bool DataChanged;     // set when new data arrives, cleared by the display

// ===============================
// Helpers
// ===============================

void updateAQIStatus();      // sets AQI_Status from AQI
uint16_t aqiStatusColor();   // RGB565 colour for the current AQI_Status

#endif
