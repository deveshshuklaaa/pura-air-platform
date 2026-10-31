#pragma once
#include <Arduino.h>

enum DeviceMode
{
    MODE_ECO,
    MODE_POWER,
    MODE_SMART
};

struct SensorData
{
    float co2 = 0;
    float temperature = 0;
    float humidity = 0;
    uint16_t pm1 = 0;
    uint16_t pm25 = 0;
    uint16_t pm10 = 0;
    int mq135_raw = 0;
    int aqi = 0;              // Indian NAQI
    uint16_t pm25_raw = 0;    // sensor value before correction/smoothing
};

struct DeviceState
{
    DeviceMode mode = MODE_SMART;
    bool wifiConnected = false;
    bool firebaseConnected = false;
    bool fanOn = false;     // reported by ESP2 ("FAN:0/1")
    bool mistOn = false;    // reported by ESP2 ("MIST:0/1")
    unsigned long lastSensorRead = 0;
    unsigned long lastFirebaseUpload = 0;
    unsigned long lastUARTSend = 0;
};
extern SensorData sensorData;
extern DeviceState deviceState;