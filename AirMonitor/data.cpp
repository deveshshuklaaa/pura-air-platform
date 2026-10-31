#include "data.h"

// ===============================
// Air Quality
// ===============================

int AQI = -1;
String AQI_Status = "Waiting";

// ===============================
// Environment
// ===============================

float Temperature = 0.0;
float Humidity = 0.0;

// ===============================
// Raw sensor readings
// ===============================

float CO2 = 0.0;
int PM1 = 0;
int PM25 = 0;
int PM10 = 0;
int MQ135 = 0;

// ===============================
// Tank
// ===============================

int TankLevel = 100;

// ===============================
// Battery
// ===============================

int BatteryPercent = 100;

// ===============================
// Relays
// ===============================

bool FanState = false;
bool MistState = false;

// ===============================
// Device
// ===============================

String DeviceMode = "SMART";
bool ConnectedToESP1 = false;
bool DataChanged = false;

// ===============================
// Helpers
// ===============================

// Indian NAQI (CPCB) categories, same scale ESP1 calculates.
void updateAQIStatus()
{
    if (AQI < 0)         AQI_Status = "Waiting";
    else if (AQI <= 50)  AQI_Status = "Good";
    else if (AQI <= 100) AQI_Status = "Satisfactory";
    else if (AQI <= 200) AQI_Status = "Moderate";
    else if (AQI <= 300) AQI_Status = "Poor";
    else if (AQI <= 400) AQI_Status = "Very Poor";
    else                 AQI_Status = "Severe";
}

// CPCB colour scheme
uint16_t aqiStatusColor()
{
    if (AQI < 0)         return 0x8410; // grey
    else if (AQI <= 50)  return 0x0400; // dark green
    else if (AQI <= 100) return 0x9FE6; // light green
    else if (AQI <= 200) return 0xFFE0; // yellow
    else if (AQI <= 300) return 0xFD20; // orange
    else if (AQI <= 400) return 0xF800; // red
    else                 return 0xA000; // dark red
}
