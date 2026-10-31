#pragma once
#include <Arduino.h>
#include "structs.h"

// Initialization
void initFirebase();
// Upload Functions
bool pushSensorData();
bool uploadState();
bool uploadStatus();
bool updateModeInFirebase(DeviceMode mode);
void uploadHeartbeat();
// SMART mode: read forecast/fan and forecast/mist and pass them on
bool readForecastOutputs();
// Firebase Stream Handler
void firebaseLoop();